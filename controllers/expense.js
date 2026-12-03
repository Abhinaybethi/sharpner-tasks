"use strict";

const Expense = require("../models/expense");

const ALLOWED_CATEGORIES = new Set([
  "Food",
  "Petrol",
  "Salary",
  "Shopping",
  "Travel",
  "Utilities",
  "Entertainment",
  "Healthcare",
  "Education",
  "Rent",
  "Other",
]);

const MAX_DESCRIPTION_LENGTH = 255;
const MAX_AMOUNT = 9999999999.99; // DECIMAL(12,2)

function toPublicExpense(expense) {
  return {
    id: expense.id,
    amount: Number(expense.amount),
    description: expense.description,
    category: expense.category,
    date: expense.createdAt,
  };
}

function validateAmount(amount) {
  if (amount === undefined || amount === null || amount === "") {
    return "Amount is required.";
  }

  if (typeof amount !== "string" && typeof amount !== "number") {
    return "Amount must be a positive number with up to two decimal places.";
  }

  const amountStr = String(amount).trim();

  // Rejects zero, negatives, scientific notation and >2 decimal places.
  if (!/^\d+(\.\d{1,2})?$/.test(amountStr)) {
    return "Amount must be a positive number with up to two decimal places.";
  }

  const amountNum = Number(amountStr);
  if (!Number.isFinite(amountNum) || amountNum <= 0) {
    return "Amount must be greater than zero.";
  }
  if (amountNum > MAX_AMOUNT) {
    return "Amount is too large.";
  }

  return "";
}

function validateDescription(description) {
  if (typeof description !== "string") {
    return "Description is required.";
  }

  const trimmed = description.trim();
  if (!trimmed) {
    return "Description is required.";
  }
  if (trimmed.length > MAX_DESCRIPTION_LENGTH) {
    return `Description must be at most ${MAX_DESCRIPTION_LENGTH} characters.`;
  }

  return "";
}

function validateCategory(category) {
  if (typeof category !== "string" || !category) {
    return "Category is required.";
  }

  if (!ALLOWED_CATEGORIES.has(category)) {
    return "Invalid category selected.";
  }

  return "";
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
    const expense = await Expense.create({
      amount: String(amount).trim(),
      description: description.trim(),
      category,
      userId,
    });

    return response.status(201).json({
      message: "Expense added successfully.",
      expense: toPublicExpense(expense),
    });
  } catch (error) {
    console.error("Add expense request failed:", error.name);
    return response.status(500).json({ message: "Unexpected server error." });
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
    // Both ID and authenticated user ID are required. Same 404 is returned
    // for a missing expense and for another user's expense (no IDOR/BOLA).
    const deletedCount = await Expense.destroy({
      where: { id: expenseId, userId },
    });

    if (deletedCount === 0) {
      return response.status(404).json({ message: "Expense not found." });
    }

    return response.status(200).json({
      message: "Expense deleted successfully.",
    });
  } catch (error) {
    console.error("Delete expense request failed:", error.name);
    return response.status(500).json({ message: "Unexpected server error." });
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
    // Both expense ID AND authenticated user ID are required.
    // Same 404 is returned for a missing expense and for another user's expense
    // (no IDOR/BOLA vulnerability).
    const [updatedCount] = await Expense.update(
      {
        amount: String(amount).trim(),
        description: description.trim(),
        category,
      },
      { where: { id: expenseId, userId } }
    );

    if (updatedCount === 0) {
      return response.status(404).json({ message: "Expense not found." });
    }

    const [updated] = await Expense.findOne({ where: { id: expenseId, userId } });

    return response.status(200).json({
      message: "Expense updated successfully.",
      expense: toPublicExpense(updated),
    });
  } catch (error) {
    console.error("Update expense request failed:", error.name);
    return response.status(500).json({ message: "Unexpected server error." });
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
    // Both expense ID AND authenticated user ID are required.
    // Same 404 is returned for a missing expense and for another user's expense
    // (no IDOR/BOLA vulnerability).
    const [updatedCount] = await Expense.update(providedFields, {
      where: { id: expenseId, userId },
    });

    if (updatedCount === 0) {
      return response.status(404).json({ message: "Expense not found." });
    }

    const [updated] = await Expense.findOne({ where: { id: expenseId, userId } });

    return response.status(200).json({
      message: "Expense partially updated successfully.",
      expense: toPublicExpense(updated),
    });
  } catch (error) {
    console.error("Patch expense request failed:", error.name);
    return response.status(500).json({ message: "Unexpected server error." });
  }
}

module.exports = { addExpense, getExpenses, deleteExpense, updateExpense, patchExpense };
