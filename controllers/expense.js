"use strict";

const Expense = require("../models/expense");

const ALLOWED_CATEGORIES = [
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
];

const MAX_DESCRIPTION_LENGTH = 255;
const MAX_AMOUNT_DECIMAL_PLACES = 2;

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
  const { amount, description, category } = request.body || {};
  const userId = request.user.id;

  // Validate amount
  if (amount === undefined || amount === null || amount === "") {
    return response.status(400).json({ message: "Amount is required." });
  }

  const amountStr = String(amount).trim();
  const amountNum = Number(amountStr);

  if (!amountStr || !/^\d+(\.\d{1,2})?$/.test(amountStr)) {
    return response.status(400).json({
      message: "Amount must be a positive number with up to two decimal places.",
    });
  }

  if (amountNum <= 0) {
    return response.status(400).json({ message: "Amount must be greater than zero." });
  }

  // Validate description
  if (!description || typeof description !== "string") {
    return response.status(400).json({ message: "Description is required." });
  }

  const trimmedDescription = description.trim();
  if (!trimmedDescription) {
    return response.status(400).json({ message: "Description is required." });
  }
  if (trimmedDescription.length > MAX_DESCRIPTION_LENGTH) {
    return response.status(400).json({
      message: `Description must be at most ${MAX_DESCRIPTION_LENGTH} characters.`,
    });
  }

  // Validate category
  if (!category || typeof category !== "string") {
    return response.status(400).json({ message: "Category is required." });
  }

  if (!ALLOWED_CATEGORIES.includes(category)) {
    return response.status(400).json({ message: "Invalid category selected." });
  }

  try {
    const expense = await Expense.create({
      amount: amountNum,
      description: trimmedDescription,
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
    const expenses = await Expense.findAll({
      where: { userId },
      order: [["createdAt", "DESC"]],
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
  const expenseId = request.params.id;
  const userId = request.user.id;

  if (!expenseId || !/^\d+$/.test(String(expenseId))) {
    return response.status(400).json({ message: "Invalid expense ID." });
  }

  try {
    const expense = await Expense.findOne({
      where: { id: expenseId, userId },
    });

    if (!expense) {
      return response.status(404).json({ message: "Expense not found." });
    }

    await expense.destroy();

    return response.status(200).json({ message: "Expense deleted successfully." });
  } catch (error) {
    console.error("Delete expense request failed:", error.name);
    return response.status(500).json({ message: "Unexpected server error." });
  }
}

module.exports = { addExpense, getExpenses, deleteExpense };
