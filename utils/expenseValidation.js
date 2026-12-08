"use strict";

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

const ALLOWED_CATEGORY_SET = new Set(ALLOWED_CATEGORIES);
const MAX_DESCRIPTION_LENGTH = 255;
const MAX_NOTE_LENGTH = 255;
const MAX_AMOUNT = 9999999999.99; // DECIMAL(12,2)

function validateAmount(amount) {
  if (amount === undefined || amount === null || amount === "") {
    return "Amount is required.";
  }

  if (typeof amount !== "string" && typeof amount !== "number") {
    return "Amount must be a positive number with up to two decimal places.";
  }

  const amountStr = String(amount).trim();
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

/**
 * Validates the optional note.
 *
 * A missing note is valid because the field is optional. A note that is
 * present must be text and must not exceed the column length.
 */
function validateNote(note) {
  if (note === undefined || note === null) {
    return "";
  }

  if (typeof note !== "string") {
    return "Note must be text.";
  }

  if (note.trim().length > MAX_NOTE_LENGTH) {
    return `Note must be at most ${MAX_NOTE_LENGTH} characters.`;
  }

  return "";
}

function validateCategory(category) {
  if (typeof category !== "string" || !category) {
    return "Category is required.";
  }

  if (!ALLOWED_CATEGORY_SET.has(category)) {
    return "Invalid category selected.";
  }

  return "";
}

module.exports = {
  ALLOWED_CATEGORIES,
  ALLOWED_CATEGORY_SET,
  MAX_DESCRIPTION_LENGTH,
  MAX_NOTE_LENGTH,
  MAX_AMOUNT,
  validateAmount,
  validateDescription,
  validateNote,
  validateCategory,
};
