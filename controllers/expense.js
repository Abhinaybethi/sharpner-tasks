"use strict";

const { sequelize } = require("../config/database");
const Expense = require("../models/expense");
const { invalidateInsightsForUser } = require("../services/ai/aiService");
const {
  ALLOWED_CATEGORIES: ALLOWED_CATEGORY_LIST,
  MAX_DESCRIPTION_LENGTH,
  MAX_NOTE_LENGTH,
  MAX_AMOUNT,
  validateAmount,
  validateDescription,
  validateNote,
  validateCategory,
} = require("../utils/expenseValidation");

const ALLOWED_CATEGORIES = new Set(ALLOWED_CATEGORY_LIST);
const TOTAL_EXPENSE_TYPE = "DECIMAL(18,2)";

// Pagination contract. The dashboard never asks for more than one page worth
// of rows, and a client can never widen the window through the query string.
// The page size is chosen from the fixed set the dashboard dropdown offers, so
// the API and the UI can never drift apart.
const DEFAULT_PAGE_SIZE = 10;
const SUPPORTED_PAGE_SIZES = [5, 8, 10, 20, 30, 40, 50];
const MAX_PAGE_SIZE = 50;
const MAX_PAGE_NUMBER = 1000000;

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
    // The note is optional, so it is either a trimmed string or null.
    note: expense.note === null || expense.note === undefined ? null : expense.note,
    date: expense.createdAt,
  };
}

/**
 * Normalizes the optional note for storage.
 *
 * A missing or empty note becomes NULL, so "no note" and "an empty note" are
 * stored the same way and the column can be cleared by sending an empty value.
 */
function normalizeNote(note) {
  if (note === undefined || note === null) return null;
  const trimmed = String(note).trim();
  return trimmed ? trimmed : null;
}

/**
 * Builds a controlled 400 error for an invalid pagination parameter. The
 * status code lets the caller answer with a normal JSON error payload instead
 * of an unhandled exception.
 */
function paginationError(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

/**
 * Parses and validates the pagination query parameters.
 *
 * Only plain base-10 integers are accepted. Negative values, zero, decimals,
 * exponent notation, whitespace, empty values and repeated parameters are all
 * rejected with a controlled error, so a malformed request can never turn into
 * an "unlimited" record request.
 *
 * The page size must be one of the supported sizes (5, 8, 10, 20, 30, 40, 50);
 * the maximum is 50. Any other value is rejected instead of being silently
 * rounded, so the number of rows the client receives is always exactly the
 * number of rows the client asked for.
 */
function parsePaginationQuery(query) {
  const source = query || {};

  let page = 1;
  if (source.page !== undefined) {
    const text = String(source.page);
    if (!/^\d+$/.test(text)) {
      throw paginationError(
        "Invalid page number. Page must be a positive integer."
      );
    }
    page = Number(text);
    if (!Number.isSafeInteger(page) || page < 1) {
      throw paginationError(
        "Invalid page number. Page must be a positive integer."
      );
    }
    if (page > MAX_PAGE_NUMBER) {
      throw paginationError(
        `Invalid page number. Page must be between 1 and ${MAX_PAGE_NUMBER}.`
      );
    }
  }

  let limit = DEFAULT_PAGE_SIZE;
  if (source.limit !== undefined) {
    const text = String(source.limit);
    if (!/^\d+$/.test(text)) {
      throw paginationError(
        `Invalid limit. Limit must be one of: ${SUPPORTED_PAGE_SIZES.join(", ")}.`
      );
    }
    limit = Number(text);
    if (!Number.isSafeInteger(limit) || !SUPPORTED_PAGE_SIZES.includes(limit)) {
      throw paginationError(
        `Invalid limit. Limit must be one of: ${SUPPORTED_PAGE_SIZES.join(", ")}.`
      );
    }
  }

  return { page, limit };
}

/**
 * Builds the dashboard summary from server-side aggregates over **all** of the
 * authenticated user's expenses.
 *
 * The browser only ever receives one page of rows, so the total, the average
 * and the top category can no longer be derived from the page. They are read
 * from the database instead:
 *   - `totalAmount`   -> users.total_expense, the exact value the premium
 *     leaderboard already uses, so both screens always agree. It is read from
 *     the authenticated user row and costs no extra query.
 *   - `expenseTotal`  -> SUM(expenses.amount), an independent cross-check of
 *     the stored total.
 *   - `topCategory`   -> a single GROUP BY aggregate, not a per-row loop.
 *
 * One round trip, exact DECIMAL arithmetic, no N+1 access pattern.
 */
async function getExpenseSummary(userId, storedTotal, expenseCount) {
  const rows = await sequelize.query(
    `SELECT
        CAST(COALESCE(t.total_amount, 0) AS ${TOTAL_EXPENSE_TYPE}) AS expense_total,
        c.category AS top_category,
        CAST(c.category_amount AS ${TOTAL_EXPENSE_TYPE}) AS top_category_amount,
        COALESCE(c.category_count, 0) AS top_category_count
       FROM (
         SELECT CAST(COALESCE(SUM(amount), 0) AS ${TOTAL_EXPENSE_TYPE}) AS total_amount
           FROM expenses
          WHERE user_id = :userId
       ) t
       LEFT JOIN (
         SELECT category,
                SUM(amount) AS category_amount,
                COUNT(*) AS category_count
           FROM expenses
          WHERE user_id = :userId
          GROUP BY category
          ORDER BY category_amount DESC, category ASC
          LIMIT 1
       ) c ON 1 = 1`,
    {
      replacements: { userId },
      type: sequelize.QueryTypes.SELECT,
    }
  );

  const row = rows[0] || {};
  const count = Number(expenseCount) || 0;
  const totalAmount = String(storedTotal || "0.00");
  const expenseTotal = String(row.expense_total || "0.00");

  // The average is derived from the SQL aggregate with the same two-decimal
  // precision used everywhere else, so it is never a JavaScript float sum.
  const averageAmount =
    count > 0 ? (Number(expenseTotal) / count).toFixed(2) : "0.00";

  const topCategory = row.top_category
    ? {
        category: String(row.top_category),
        amount: String(row.top_category_amount || "0.00"),
        count: Number(row.top_category_count || 0),
      }
    : null;

  return {
    totalAmount,
    expenseTotal,
    expenseCount: count,
    averageAmount,
    topCategory,
  };
}

async function addExpense(request, response) {
  // Explicit allowlist. request.body is never spread into Sequelize.
  const { amount, description, category, note } = request.body || {};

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

  const noteError = validateNote(note);
  if (noteError) {
    return response.status(400).json({ message: noteError });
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
          note: normalizeNote(note),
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

  let pagination;
  try {
    pagination = parsePaginationQuery(request.query);
  } catch (error) {
    return response.status(400).json({ message: error.message });
  }

  const requestedPage = pagination.page;
  const pageSize = pagination.limit;
  const offset = (requestedPage - 1) * pageSize;

  try {
    // Ownership is enforced in the database query, not in the frontend, and
    // only one page of rows is ever read from the table.
    const { count, rows } = await Expense.findAndCountAll({
      where: { userId },
      order: [["createdAt", "DESC"], ["id", "DESC"]],
      attributes: ["id", "amount", "description", "category", "note", "createdAt"],
      limit: pageSize,
      offset,
    });

    const totalExpenses = Number(count) || 0;
    // An account without expenses still has one (empty) page so the client
    // always receives a valid, navigable currentPage.
    const totalPages = Math.max(1, Math.ceil(totalExpenses / pageSize));
    // A page beyond the end is clamped to the last valid page instead of
    // failing, so the response contract always describes real data.
    const currentPage = Math.min(requestedPage, totalPages);

    let pageRows = rows;
    if (currentPage !== requestedPage) {
      pageRows = await Expense.findAll({
        where: { userId },
        order: [["createdAt", "DESC"], ["id", "DESC"]],
        attributes: ["id", "amount", "description", "category", "note", "createdAt"],
        limit: pageSize,
        offset: (currentPage - 1) * pageSize,
      });
    }

    const summary = await getExpenseSummary(
      userId,
      request.user.totalExpense,
      totalExpenses
    );

    return response.status(200).json({
      message: "Expenses retrieved successfully.",
      expenses: pageRows.map(toPublicExpense),
      currentPage,
      pageSize,
      totalExpenses,
      totalPages,
      hasNextPage: currentPage < totalPages,
      hasPreviousPage: currentPage > 1,
      summary,
    });
  } catch (error) {
    console.error("Get expenses request failed:", error.name);
    return response.status(500).json({ message: "Unexpected server error." });
  }
}

/**
 * Full-dataset endpoint used by the Premium Reports view.
 *
 * The reports panel shows period totals, a category breakdown and a
 * transaction list, so it needs every row of the period instead of one page.
 * It is a separate, explicitly named endpoint rather than a `limit` override
 * on the paginated endpoint, which keeps the table endpoint strictly bounded.
 * Ownership still comes from the verified JWT only.
 */
async function getReportExpenses(request, response) {
  const userId = request.user.id;

  try {
    const expenses = await Expense.findAll({
      where: { userId },
      order: [["createdAt", "DESC"], ["id", "DESC"]],
      attributes: ["id", "amount", "description", "category", "note", "createdAt"],
    });

    return response.status(200).json({
      message: "Expenses retrieved successfully.",
      expenses: expenses.map(toPublicExpense),
    });
  } catch (error) {
    console.error("Get report expenses request failed:", error.name);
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
  // The note is optional, so an omitted note clears the stored note.
  const { amount, description, category, note } = request.body || {};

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

  const noteError = validateNote(note);
  if (noteError) {
    return response.status(400).json({ message: noteError });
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
          note: normalizeNote(note),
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
  const { amount, description, category, note } = request.body || {};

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
  // The note is different from the other fields: an omitted note keeps the
  // stored note, while an explicitly empty note clears it.
  if (note !== undefined) {
    providedFields.note = normalizeNote(note);
  }

  // Reject if no fields were supplied.
  if (Object.keys(providedFields).length === 0) {
    return response.status(400).json({ message: "At least one field (amount, description, category, note) must be provided for partial update." });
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

  if (note !== undefined) {
    const noteError = validateNote(note);
    if (noteError) {
      return response.status(400).json({ message: noteError });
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
  getReportExpenses,
  deleteExpense,
  updateExpense,
  patchExpense,
  ALLOWED_CATEGORIES: [...ALLOWED_CATEGORIES],
  MAX_DESCRIPTION_LENGTH,
  MAX_NOTE_LENGTH,
  MAX_AMOUNT,
  validateAmount,
  validateDescription,
  validateNote,
  validateCategory,
  parsePaginationQuery,
  DEFAULT_PAGE_SIZE,
  SUPPORTED_PAGE_SIZES,
  MAX_PAGE_SIZE,
};
