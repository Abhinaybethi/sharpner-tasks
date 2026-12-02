"use strict";

const EXPENSE_ADD_ENDPOINT = "/expense/add-expense";
const EXPENSE_GET_ENDPOINT = "/expense/get-expenses";
const EXPENSE_DELETE_ENDPOINT = (id) => `/expense/delete-expense/${id}`;
const CSRF_TOKEN_ENDPOINT = "/api/csrf-token";
const LOGOUT_ENDPOINT = "/user/logout";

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

/** DOM elements */
const form = document.getElementById("expense-form");
const amountInput = document.getElementById("expense-amount");
const descriptionInput = document.getElementById("expense-description");
const categorySelect = document.getElementById("expense-category");
const submitButton = document.getElementById("expense-submit");
const submitLabel = document.getElementById("expense-submit-label");
const status = document.getElementById("expense-status");
const tableBody = document.getElementById("expense-table-body");
const emptyState = document.getElementById("empty-state");
const totalAmountEl = document.getElementById("total-amount");
const transactionCountEl = document.getElementById("transaction-count");
const userNameEl = document.getElementById("user-name");
const logoutButton = document.getElementById("logout-button");

function setFieldError(fieldName, message) {
  const map = {
    amount: { input: amountInput, error: document.getElementById("amount-error") },
    description: {
      input: descriptionInput,
      error: document.getElementById("description-error"),
    },
    category: {
      input: categorySelect,
      error: document.getElementById("category-error"),
    },
  };

  const entry = map[fieldName];
  if (!entry) return;

  entry.error.textContent = message;
  entry.input.setAttribute("aria-invalid", message ? "true" : "false");
}

function clearFieldErrors() {
  ["amount", "description", "category"].forEach(setFieldError);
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

async function fetchCsrfToken() {
  try {
    const response = await fetch(CSRF_TOKEN_ENDPOINT, {
      method: "GET",
      headers: { "Content-Type": "application/json" },
    });

    if (response.ok) {
      const data = await response.json();
      csrfToken = data.csrfToken || null;
    }
  } catch {
    // CSRF token fetch failure is non-fatal; state-changing requests will
    // fail with 403 if the token is missing, which is handled there.
  }
}

function formatCurrency(amount) {
  return `₹${Number(amount).toFixed(2)}`;
}

function formatDate(isoString) {
  return new Date(isoString).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML;
}

function renderExpenseTable(expenses) {
  tableBody.innerHTML = "";

  if (!expenses || expenses.length === 0) {
    emptyState.hidden = false;
    tableBody.hidden = true;
    updateSummary([]);
    return;
  }

  emptyState.hidden = true;
  tableBody.hidden = false;

  for (const expense of expenses) {
    const row = document.createElement("tr");

    const amountCell = document.createElement("td");
    amountCell.className = "amount";
    amountCell.textContent = formatCurrency(expense.amount);

    const descCell = document.createElement("td");
    descCell.textContent = escapeHtml(expense.description);

    const catCell = document.createElement("td");
    catCell.textContent = escapeHtml(expense.category);

    const dateCell = document.createElement("td");
    dateCell.textContent = formatDate(expense.date);

    const deleteCell = document.createElement("td");
    deleteCell.className = "delete-cell";

    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "delete-button";
    deleteButton.textContent = "Delete";
    deleteButton.setAttribute("aria-label", `Delete ${escapeHtml(expense.description)}`);
    deleteButton.addEventListener("click", () => handleDeleteExpense(expense.id));

    deleteCell.appendChild(deleteButton);

    row.appendChild(amountCell);
    row.appendChild(descCell);
    row.appendChild(catCell);
    row.appendChild(dateCell);
    row.appendChild(deleteCell);

    tableBody.appendChild(row);
  }

  updateSummary(expenses);
}

function updateSummary(expenses) {
  let total = 0;
  for (const expense of expenses || []) {
    total += Number(expense.amount);
  }

  totalAmountEl.textContent = formatCurrency(total);
  transactionCountEl.textContent = expenses ? expenses.length : 0;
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

  if (!amount || !/^\d+(\.\d{1,2})?$/.test(amount)) {
    setFieldError(
      "amount",
      "Amount must be a positive number with up to two decimal places."
    );
    hasError = true;
  } else if (Number(amount) <= 0) {
    setFieldError("amount", "Amount must be greater than zero.");
    hasError = true;
  }

  if (!description) {
    setFieldError("description", "Description is required.");
    hasError = true;
  } else if (description.length > 255) {
    setFieldError("description", "Description must be at most 255 characters.");
    hasError = true;
  }

  if (!category || !ALLOWED_CATEGORIES.includes(category)) {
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
    const headers = { "Content-Type": "application/json" };
    if (csrfToken) {
      headers["X-CSRF-Token"] = csrfToken;
    }

    const response = await fetch(EXPENSE_ADD_ENDPOINT, {
      method: "POST",
      headers,
      body: JSON.stringify({ amount, description, category }),
    });

    if (response.status === 401) {
      handleSessionExpired();
      return;
    }

    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      setStatus(data.message || "Unable to add expense. Please try again.", "error");
      return;
    }

    const data = await response.json();

    // Add the new expense to the table
    const newExpense = data.expense;
    const existing = [];
    renderExpenseTable([newExpense, ...existing]);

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
    const headers = { "Content-Type": "application/json" };
    if (csrfToken) {
      headers["X-CSRF-Token"] = csrfToken;
    }

    const response = await fetch(EXPENSE_DELETE_ENDPOINT(expenseId), {
      method: "DELETE",
      headers,
    });

    if (response.status === 401) {
      handleSessionExpired();
      return;
    }

    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      setStatus(data.message || "Unable to delete expense. Please try again.", "error");
      return;
    }

    // Remove the row from the table and reload to keep totals accurate
    await loadExpenses();
    setStatus("Expense deleted successfully.", "success");
  } catch {
    setStatus("Unable to reach the server. Please try again.", "error");
  }
}

async function handleLogout() {
  try {
    await fetch(LOGOUT_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
  } catch {
    // Ignore network errors during logout; clear local state regardless.
  }

  document.cookie = "token=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
  document.cookie = "csrf_token=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
  window.location.href = "/login";
}

function handleSessionExpired() {
  setStatus("Your session has expired. Please log in again.", "error");
  setTimeout(() => {
    window.location.href = "/login";
  }, 1500);
}

function initializeExpensePage() {
  if (!form) {
    return;
  }

  // Fetch CSRF token for state-changing requests
  fetchCsrfToken();

  form.addEventListener("submit", handleAddExpense);

  logoutButton.addEventListener("click", handleLogout);

  loadExpenses();
}

if (typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", initializeExpensePage);
}
