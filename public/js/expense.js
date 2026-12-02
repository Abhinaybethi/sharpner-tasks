"use strict";

const EXPENSE_ADD_ENDPOINT = "/expense/add-expense";
const EXPENSE_GET_ENDPOINT = "/expense/get-expenses";
const EXPENSE_DELETE_ENDPOINT = (id) =>
  `/expense/delete-expense/${encodeURIComponent(id)}`;
const CSRF_TOKEN_ENDPOINT = "/api/csrf-token";
const LOGOUT_ENDPOINT = "/user/logout";
const ME_ENDPOINT = "/api/me";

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

let csrfToken = null;
let expenses = [];

/** DOM elements (guarded so pure helpers can be tested in Node). */
const hasDom = typeof document !== "undefined";
const byId = (id) => (hasDom ? document.getElementById(id) : null);

const form = byId("expense-form");
const amountInput = byId("expense-amount");
const descriptionInput = byId("expense-description");
const categorySelect = byId("expense-category");
const submitButton = byId("expense-submit");
const submitLabel = byId("expense-submit-label");
const status = byId("expense-status");
const expenseTable = byId("expense-table");
const tableBody = byId("expense-table-body");
const emptyState = byId("empty-state");
const totalAmountEl = byId("total-amount");
const transactionCountEl = byId("transaction-count");
const userNameEl = byId("user-name");
const logoutButton = byId("logout-button");

function setFieldError(fieldName, message) {
  const map = {
    amount: {
      input: amountInput,
      error: byId("amount-error"),
    },
    description: {
      input: descriptionInput,
      error: byId("description-error"),
    },
    category: {
      input: categorySelect,
      error: byId("category-error"),
    },
  };

  const entry = map[fieldName];
  if (!entry) return;

  entry.error.textContent = message;
  entry.input.setAttribute("aria-invalid", message ? "true" : "false");
}

function clearFieldErrors() {
  ["amount", "description", "category"].forEach((fieldName) =>
    setFieldError(fieldName, "")
  );
}

function setStatus(message, type) {
  if (!message) {
    status.textContent = "";
    status.hidden = true;
    delete status.dataset.type;
    return;
  }

  status.textContent = message;
  status.dataset.type = type || "info";
  status.hidden = false;
}

function setFormBusy(isBusy) {
  amountInput.disabled = isBusy;
  descriptionInput.disabled = isBusy;
  categorySelect.disabled = isBusy;
  submitButton.disabled = isBusy;
  submitButton.classList.toggle("is-loading", isBusy);
  submitLabel.textContent = isBusy ? "Adding…" : "Add Expense";
}

function readCookie(name) {
  const prefix = `${name}=`;
  const found = document.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix));

  return found ? decodeURIComponent(found.slice(prefix.length)) : null;
}

async function fetchCsrfToken() {
  try {
    const response = await fetch(CSRF_TOKEN_ENDPOINT, {
      method: "GET",
      headers: { "Content-Type": "application/json" },
    });

    if (response.ok) {
      const data = await response.json();
      csrfToken = data.csrfToken || readCookie("csrf_token");
    } else {
      csrfToken = readCookie("csrf_token");
    }
  } catch {
    // Fall back to the readable cookie; state-changing requests will still
    // fail with 403 if the token is unavailable.
    csrfToken = readCookie("csrf_token");
  }

  return csrfToken;
}

function authHeaders() {
  const headers = { "Content-Type": "application/json" };
  if (csrfToken) {
    headers["X-CSRF-Token"] = csrfToken;
  }
  return headers;
}

function formatCurrencyFromPaise(totalPaise) {
  const rupees = totalPaise / 100;
  return `₹${rupees.toFixed(2)}`;
}

function toPaise(amount) {
  return Math.round(Number(amount) * 100);
}

function formatDate(isoString) {
  return new Date(isoString).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** Creates a row using safe DOM text nodes only. */
function renderExpense(expense) {
  const row = document.createElement("tr");

  const amountCell = document.createElement("td");
  amountCell.className = "amount";
  amountCell.textContent = formatCurrencyFromPaise(toPaise(expense.amount));

  const descCell = document.createElement("td");
  descCell.textContent = expense.description;

  const catCell = document.createElement("td");
  catCell.textContent = expense.category;

  const dateCell = document.createElement("td");
  dateCell.textContent = formatDate(expense.date);

  const deleteCell = document.createElement("td");
  deleteCell.className = "delete-cell";

  const deleteButton = document.createElement("button");
  deleteButton.type = "button";
  deleteButton.className = "delete-button";
  deleteButton.textContent = "Delete";
  deleteButton.setAttribute("aria-label", `Delete ${expense.description}`);
  deleteButton.addEventListener("click", () => handleDeleteExpense(expense.id));

  deleteCell.appendChild(deleteButton);

  row.append(amountCell, descCell, catCell, dateCell, deleteCell);
  return row;
}

function updateSummary(currentExpenses) {
  // Integer paise prevents floating-point drift in the displayed total.
  const totalPaise = currentExpenses.reduce(
    (sum, expense) => sum + toPaise(expense.amount),
    0
  );

  totalAmountEl.textContent = formatCurrencyFromPaise(totalPaise);
  transactionCountEl.textContent = String(currentExpenses.length);
}

function renderExpenseTable(currentExpenses) {
  expenses = currentExpenses;
  tableBody.replaceChildren();

  if (expenses.length === 0) {
    emptyState.hidden = false;
    tableBody.hidden = true;
  } else {
    emptyState.hidden = true;
    tableBody.hidden = false;
    const rows = expenses.map(renderExpense);
    tableBody.append(...rows);
  }

  if (expenseTable) {
    expenseTable.classList.toggle("is-empty", expenses.length === 0);
  }

  updateSummary(expenses);
}

async function loadExpenses() {
  setStatus("Loading expenses…", "info");

  try {
    const response = await fetch(EXPENSE_GET_ENDPOINT, {
      method: "GET",
      headers: { "Content-Type": "application/json" },
    });

    if (response.status === 401) {
      handleSessionExpired();
      return;
    }

    if (!response.ok) {
      setStatus("Failed to load expenses. Please try again.", "error");
      return;
    }

    const data = await response.json();
    renderExpenseTable(data.expenses || []);
    setStatus("");
  } catch {
    setStatus("Unable to reach the server. Please try again.", "error");
  }
}

async function fetchCurrentUser() {
  try {
    const response = await fetch(ME_ENDPOINT, {
      method: "GET",
      headers: { "Content-Type": "application/json" },
    });

    if (response.ok) {
      const data = await response.json();
      if (userNameEl && data.user && data.user.name) {
        userNameEl.textContent = data.user.name;
      }
    } else if (response.status === 401) {
      handleSessionExpired();
    }
  } catch {
    // The dashboard still works even if the greeting cannot be loaded.
  }
}

async function handleAddExpense(event) {
  event.preventDefault();

  if (submitButton.disabled) {
    return;
  }

  const amount = amountInput.value.trim();
  const description = descriptionInput.value.trim();
  const category = categorySelect.value;

  clearFieldErrors();
  setStatus("");

  let hasError = false;

  if (!/^\d+(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) {
    setFieldError(
      "amount",
      "Amount must be a positive number with up to two decimal places."
    );
    hasError = true;
  }

  if (!description) {
    setFieldError("description", "Description is required.");
    hasError = true;
  } else if (description.length > 255) {
    setFieldError("description", "Description must be at most 255 characters.");
    hasError = true;
  }

  if (!ALLOWED_CATEGORIES.includes(category)) {
    setFieldError("category", "Please select a valid category.");
    hasError = true;
  }

  if (hasError) {
    setStatus("Please fix the highlighted fields.", "error");
    return;
  }

  setFormBusy(true);
  setStatus("Adding expense…", "info");

  try {
    let response = await fetch(EXPENSE_ADD_ENDPOINT, {
      method: "POST",
      headers: authHeaders(),
      // Ownership is derived from the JWT cookie. No userId is sent.
      body: JSON.stringify({ amount, description, category }),
    });

    if (response.status === 403) {
      await fetchCsrfToken();
      response = await fetch(EXPENSE_ADD_ENDPOINT, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ amount, description, category }),
      });
    }

    if (response.status === 401) {
      handleSessionExpired();
      return;
    }

    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      setStatus(
        data.message || "Unable to add expense. Please try again.",
        "error"
      );
      return;
    }

    const data = await response.json();
    // Preserve existing rows; display the confirmed expense immediately.
    renderExpenseTable([data.expense, ...expenses]);
    form.reset();
    setStatus("Expense added successfully.", "success");
  } catch {
    setStatus("Unable to reach the server. Please try again.", "error");
  } finally {
    setFormBusy(false);
  }
}

async function handleDeleteExpense(expenseId) {
  if (!confirm("Are you sure you want to delete this expense?")) {
    return;
  }

  try {
    let response = await fetch(EXPENSE_DELETE_ENDPOINT(expenseId), {
      method: "DELETE",
      headers: authHeaders(),
    });

    if (response.status === 403) {
      await fetchCsrfToken();
      response = await fetch(EXPENSE_DELETE_ENDPOINT(expenseId), {
        method: "DELETE",
        headers: authHeaders(),
      });
    }

    if (response.status === 401) {
      handleSessionExpired();
      return;
    }

    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      setStatus(
        data.message || "Unable to delete expense. Please try again.",
        "error"
      );
      return;
    }

    // Update the table only after the backend confirms deletion.
    renderExpenseTable(expenses.filter((expense) => expense.id !== expenseId));
    setStatus("Expense deleted successfully.", "success");
  } catch {
    setStatus("Unable to reach the server. Please try again.", "error");
  }
}

async function handleLogout() {
  try {
    await fetch(LOGOUT_ENDPOINT, {
      method: "POST",
      headers: authHeaders(),
    });
  } catch {
    // Network failure still navigates to login; the server owns the cookie.
  }

  window.location.href = "/login";
}

function handleSessionExpired() {
  setStatus("Your session has expired. Please log in again.", "error");
  setTimeout(() => {
    window.location.href = "/login";
  }, 1500);
}

async function initializeExpensePage() {
  if (!form) {
    return;
  }

  form.addEventListener("submit", handleAddExpense);
  logoutButton.addEventListener("click", handleLogout);

  await fetchCsrfToken();
  fetchCurrentUser();
  await loadExpenses();
}

if (typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", initializeExpensePage);
}

// Exported for source-based tests without a DOM.
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    ALLOWED_CATEGORIES,
    formatCurrencyFromPaise,
    toPaise,
    renderExpense,
    renderExpenseTable,
    updateSummary,
  };
}
