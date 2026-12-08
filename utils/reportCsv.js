"use strict";

// Spreadsheet applications execute cells that begin with these characters.
// Prefixing them with a single quote keeps the original text visible while
// preventing formula injection (CSV injection).
const FORMULA_PREFIX = /^[=+\-@\t\r]/;

const HEADER = ["Date", "Amount", "Description", "Category", "Note"];

/** Escapes one RFC 4180 field and neutralises spreadsheet formulas. */
function escapeCsvValue(value) {
  let text = value === undefined || value === null ? "" : String(value);

  if (text.length > 0 && FORMULA_PREFIX.test(text)) {
    text = `'${text}`;
  }

  if (/[",\r\n]/.test(text)) {
    text = `"${text.replace(/"/g, '""')}"`;
  }

  return text;
}

function formatDate(value) {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toISOString();
}

/**
 * Builds the complete report as a UTF-8 CSV string using CRLF line endings.
 * DECIMAL amounts arrive from MySQL as strings, so they are written verbatim
 * to preserve the exact stored value.
 */
function buildExpenseCsv(expenses) {
  const rows = [HEADER.join(",")];

  for (const expense of expenses || []) {
    rows.push(
      [
        escapeCsvValue(formatDate(expense.createdAt)),
        escapeCsvValue(expense.amount),
        escapeCsvValue(expense.description),
        escapeCsvValue(expense.category),
        escapeCsvValue(expense.note),
      ].join(",")
    );
  }

  return `${rows.join("\r\n")}\r\n`;
}

module.exports = { buildExpenseCsv, escapeCsvValue, formatDate, HEADER };
