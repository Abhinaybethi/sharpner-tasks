"use strict";

const { sequelize } = require("../config/database");
const Expense = require("../models/expense");
const { invalidateInsightsForUser } = require("../services/ai/aiService");
const {
  ALLOWED_CATEGORIES: ALLOWED_CATEGORY_LIST,
  MAX_DESCRIPTION_LENGTH,
  MAX_AMOUNT,
  validateAmount,
  validateDescription,
  validateCategory,
} = require("../utils/expenseValidation");

const ALLOWED_CATEGORIES = new Set(ALLOWED_CATEGORY_LIST);
const TOTAL_EXPENSE_TYPE = "DECIMAL(18,2)";

/**
 * Locks the owner row before any expense row so every amount-changing request
 * acquires locks in the same order (users -> expenses). This consistent order
 * is what keeps concurrent add/edit/delete requests from deadlocking.
 */
async function lockUserForTotalUpdate(userId, transaction) {
  const rows = await sequelize.query(
    "SELECT id FROM users WHERE id = :userId FOR UPDATE",
    {
      replacements: { userId },
      transaction,
      type: sequelize.QueryTypes.SELECT,
    }
  );

  if (rows.length === 0) {
    const error = new Error("Authenticated user no longer exists.");
    error.statusCode = 404;
    throw error;
  }
}

// All monetary updates are expressed as SQL decimal arithmetic. Amounts are
// never converted to JavaScript numbers, which would reintroduce float error.
async function incrementUserTotal(userId, amount, transaction) {
  await sequelize.query(
    `UPDATE users
        SET total_expense = CAST(total_expense AS ${TOTAL_EXPENSE_TYPE})
                          + CAST(:amount AS ${TOTAL_EXPENSE_TYPE})
      WHERE id = :userId`,
    {
      replacements: { userId, amount: String(amount) },
      transaction,
    }
  );
}

async function decrementUserTotal(userId, amount, transaction) {
  await sequelize.query(
    `UPDATE users
        SET total_expense = CAST(total_expense AS ${TOTAL_EXPENSE_TYPE})
                          - CAST(:amount AS ${TOTAL_EXPENSE_TYPE})
      WHERE id = :userId`,
    {
      replacements: { userId, amount: String(amount) },
      transaction,
    }
  );
}

async function applyUserTotalDifference(
  userId,
  newAmount,
  oldAmount,
  transaction
) {
  await sequelize.query(
    `UPDATE users
        SET total_expense = CAST(total_expense AS ${TOTAL_EXPENSE_TYPE})
                          + CAST(:newAmount AS ${TOTAL_EXPENSE_TYPE})
                          - CAST(:oldAmount AS ${TOTAL_EXPENSE_TYPE})
      WHERE id = :userId`,
    {
      replacements: {
        userId,
        newAmount: String(newAmount),
        oldAmount: String(oldAmount),
      },
      transaction,
    }
  );
}

/**
 * Never clamps a wrong total to zero. If an amount-changing operation would
 * leave the stored total below zero, the data is inconsistent (for example a
 * row was removed outside the application) and the whole transaction is
 * aborted so the discrepancy can be inspected instead of hidden.
 */
async function assertNonNegativeUserTotal(userId, transaction) {
  const rows = await sequelize.query(
    `SELECT (CAST(total_expense AS DECIMAL(18, 2)) < 0) AS isNegative
       FROM users
      WHERE id = :userId`,
    {
      replacements: { userId },
      transaction,
      type: sequelize.QueryTypes.SELECT,
    }
  );

  if (rows.length === 0) {
    const error = new Error("Authenticated user no longer exists.");
    error.statusCode = 404;
    throw error;
  }

  if (Number(rows[0].isNegative) === 1) {
    const error = new Error(
      "Stored expense total is inconsistent and the operation was rolled back."
    );
    error.statusCode = 409;
    throw error;
  }
}

function respondToExpenseError(response, error, label) {
  if (error.statusCode) {
    return response.status(error.statusCode).json({ message: error.message });
  }

  console.error(`${label} request failed:`, error.name);
  return response.status(500).json({ message: "Unexpected server error." });
}

function toPublicExpense(expense) {
  return {
    id: expense.id,
    amount: Number(expense.amount),
    description: expense.description,
    category: expense.category,
    date: expense.createdAt,
  };
}

async function addExpense(request, response) {
  // Explicit allowlist. request.body is never spread into Sequelize.
  const { amount, description, category } = request.body || {};

  // Ownership comes only from the verified JWT, never from the request body.
  const userId = request.user.id;

  const amountError = validateAmount(amount);
  if (amountError) {
    return response.status(400).json({ message: amountError });
  }

  const descriptionError = validateDescription(description);
  if (descriptionError) {
    return response.status(400).json({ message: descriptionError });
  }

  const categoryError = validateCategory(category);
  if (categoryError) {
    return response.status(400).json({ message: categoryError });
  }

  try {
    const normalizedAmount = String(amount).trim();

    const expense = await sequelize.transaction(async (transaction) => {
      // Lock ordering: owner row first, then the new expense insert.
      await lockUserForTotalUpdate(userId, transaction);

      const created = await Expense.create(
        {
          amount: normalizedAmount,
          description: description.trim(),
          category,
          userId,
        },
        { transaction }
      );

      await incrementUserTotal(userId, normalizedAmount, transaction);

      return created;
    });

    invalidateInsightsForUser(userId);

    return response.status(201).json({
      message: "Expense added successfully.",
      expense: toPublicExpense(expense),
    });
  } catch (error) {
    return respondToExpenseError(response, error, "Add expense");
  }
}

async function getExpenses(request, response) {
  const userId = request.user.id;

  try {
    // Ownership is enforced in the database query, not in the frontend.
    const expenses = await Expense.findAll({
      where: { userId },
      order: [["createdAt", "DESC"], ["id", "DESC"]],
      attributes: ["id", "amount", "description", "category", "createdAt"],
    });

    return response.status(200).json({
      message: "Expenses retrieved successfully.",
      expenses: expenses.map(toPublicExpense),
    });
  } catch (error) {
    console.error("Get expenses request failed:", error.name);
    return response.status(500).json({ message: "Unexpected server error." });
  }
}

async function deleteExpense(request, response) {
  const rawId = request.params.id;
  const userId = request.user.id;

  if (!/^\d+$/.test(String(rawId))) {
    return response.status(400).json({ message: "Invalid expense ID." });
  }

  const expenseId = Number(rawId);
  if (!Number.isSafeInteger(expenseId) || expenseId <= 0) {
    return response.status(400).json({ message: "Invalid expense ID." });
  }

  try {
    const deleted = await sequelize.transaction(async (transaction) => {
      // Lock ordering: owner row first, then the expense row.
      await lockUserForTotalUpdate(userId, transaction);

      // Both ID and authenticated user ID are required. Same 404 is returned
      // for a missing expense and for another user's expense (no IDOR/BOLA).
      const expense = await Expense.findOne({
        where: { id: expenseId, userId },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (!expense) {
        return null;
      }

      // The row is removed first. A concurrent or repeated DELETE therefore
      // finds no row and cannot deduct the amount twice.
      await expense.destroy({ transaction });

      // Exact decimal SQL arithmetic: the amount is never converted to a
      // JavaScript float. If this update fails, the destroy above rolls back.
      await decrementUserTotal(userId, expense.amount, transaction);
      await assertNonNegativeUserTotal(userId, transaction);

      return expense;
    });

    if (!deleted) {
      return response.status(404).json({ message: "Expense not found." });
    }

    invalidateInsightsForUser(userId);

    return response.status(200).json({
      message: "Expense deleted successfully.",
    });
  } catch (error) {
    return respondToExpenseError(response, error, "Delete expense");
  }
}

async function updateExpense(request, response) {
  const rawId = request.params.id;
  const userId = request.user.id;

  if (!/^\d+$/.test(String(rawId))) {
    return response.status(400).json({ message: "Invalid expense ID." });
  }

  const expenseId = Number(rawId);
  if (!Number.isSafeInteger(expenseId) || expenseId <= 0) {
    return response.status(400).json({ message: "Invalid expense ID." });
  }

  // For PUT: require all three fields (amount, description, category).
  const { amount, description, category } = request.body || {};

  const amountError = validateAmount(amount);
  if (amountError) {
    return response.status(400).json({ message: amountError });
  }

  const descriptionError = validateDescription(description);
  if (descriptionError) {
    return response.status(400).json({ message: descriptionError });
  }

  const categoryError = validateCategory(category);
  if (categoryError) {
    return response.status(400).json({ message: categoryError });
  }

  try {
    const normalizedAmount = String(amount).trim();

    const updated = await sequelize.transaction(async (transaction) => {
      // Lock ordering: owner row first, then the expense row.
      await lockUserForTotalUpdate(userId, transaction);

      // Both expense ID AND authenticated user ID are required.
      // Same 404 is returned for a missing expense and for another user's
      // expense (no IDOR/BOLA vulnerability).
      const expense = await Expense.findOne({
        where: { id: expenseId, userId },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (!expense) {
        return null;
      }

      const oldAmount = expense.get("amount");

      await expense.update(
        {
          amount: normalizedAmount,
          description: description.trim(),
          category,
        },
        { transaction }
      );

      await applyUserTotalDifference(
        userId,
        normalizedAmount,
        oldAmount,
        transaction
      );
      await assertNonNegativeUserTotal(userId, transaction);

      return expense;
    });

    if (!updated) {
      return response.status(404).json({ message: "Expense not found." });
    }

    invalidateInsightsForUser(userId);

    return response.status(200).json({
      message: "Expense updated successfully.",
      expense: toPublicExpense(updated),
    });
  } catch (error) {
    return respondToExpenseError(response, error, "Update expense");
  }
}

async function patchExpense(request, response) {
  const rawId = request.params.id;
  const userId = request.user.id;

  if (!/^\d+$/.test(String(rawId))) {
    return response.status(400).json({ message: "Invalid expense ID." });
  }

  const expenseId = Number(rawId);
  if (!Number.isSafeInteger(expenseId) || expenseId <= 0) {
    return response.status(400).json({ message: "Invalid expense ID." });
  }

  // For PATCH: only validate and update fields that are supplied.
  // Reject empty update requests where no fields are provided.
  const { amount, description, category } = request.body || {};

  // Track which fields are provided and whether any validation errors exist.
  const providedFields = {};
  if (amount !== undefined && amount !== null && amount !== "") {
    providedFields.amount = String(amount).trim();
  }
  if (description !== undefined && description !== null && description !== "") {
    providedFields.description = description.trim();
  }
  if (category !== undefined && category !== null && category !== "") {
    providedFields.category = category;
  }

  // Reject if no fields were supplied.
  if (Object.keys(providedFields).length === 0) {
    return response.status(400).json({ message: "At least one field (amount, description, category) must be provided for partial update." });
  }

  // Validate only the supplied fields.
  if (providedFields.amount !== undefined) {
    const amountError = validateAmount(providedFields.amount);
    if (amountError) {
      return response.status(400).json({ message: amountError });
    }
  }

  if (providedFields.description !== undefined) {
    const descriptionError = validateDescription(providedFields.description);
    if (descriptionError) {
      return response.status(400).json({ message: descriptionError });
    }
  }

  if (providedFields.category !== undefined) {
    const categoryError = validateCategory(providedFields.category);
    if (categoryError) {
      return response.status(400).json({ message: categoryError });
    }
  }

  try {
    const updated = await sequelize.transaction(async (transaction) => {
      // Lock ordering: owner row first, then the expense row.
      await lockUserForTotalUpdate(userId, transaction);

      // Both expense ID AND authenticated user ID are required.
      // Same 404 is returned for a missing expense and for another user's
      // expense (no IDOR/BOLA vulnerability).
      const expense = await Expense.findOne({
        where: { id: expenseId, userId },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (!expense) {
        return null;
      }

      const oldAmount = expense.get("amount");

      await expense.update(providedFields, { transaction });

      // Description/category-only patches leave the stored total untouched.
      if (providedFields.amount !== undefined) {
        await applyUserTotalDifference(
          userId,
          providedFields.amount,
          oldAmount,
          transaction
        );
        await assertNonNegativeUserTotal(userId, transaction);
      }

      return expense;
    });

    if (!updated) {
      return response.status(404).json({ message: "Expense not found." });
    }

    invalidateInsightsForUser(userId);

    return response.status(200).json({
      message: "Expense partially updated successfully.",
      expense: toPublicExpense(updated),
    });
  } catch (error) {
    return respondToExpenseError(response, error, "Patch expense");
  }
}

module.exports = {
  addExpense,
  getExpenses,
  deleteExpense,
  updateExpense,
  patchExpense,
  ALLOWED_CATEGORIES: [...ALLOWED_CATEGORIES],
  MAX_DESCRIPTION_LENGTH,
  MAX_AMOUNT,
  validateAmount,
  validateDescription,
  validateCategory,
};
