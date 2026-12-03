"use strict";

const EXPENSE_ADD_ENDPOINT = "/expense/add-expense";
const EXPENSE_GET_ENDPOINT = "/expense/get-expenses";
const EXPENSE_DELETE_ENDPOINT = (id) =>
  `/expense/delete-expense/${encodeURIComponent(id)}`;
const EXPENSE_UPDATE_ENDPOINT = (id) =>
  `/expense/update-expense/${encodeURIComponent(id)}`;
const CSRF_TOKEN_ENDPOINT = "/api/csrf-token";
const LOGOUT_ENDPOINT = "/user/logout";
const ME_ENDPOINT = "/api/me";
const PREMIUM_STATUS_ENDPOINT = "/api/premium/status";
const PREMIUM_ORDERS_ENDPOINT = "/api/premium/orders";
const PREMIUM_VERIFY_ENDPOINT = (orderId) =>
  `/api/premium/orders/${encodeURIComponent(orderId)}/verify`;
const PREMIUM_LEADERBOARD_ENDPOINT = "/api/premium/leaderboard";
const CASHFREE_JS_SDK_URL = "https://sdk.cashfree.com/js/v3/cashfree.js";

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
let premiumConfig = null;

/** DOM elements (guarded so pure helpers can tested in Node). */
const hasDom = typeof document !== "undefined";
const byId = (id) => (hasDom ? document.getElementById(id) : null);

const form = byId("expense-form");
const amountInput = byId("expense-amount");
const descriptionInput = byId("expense-description");
const categorySelect = byId("expense-category");
const submitButton = byId("expense-submit");
const submitLabel = byId("expense-submit-label");
const cancelEditButton = byId("edit-cancel");
const expenseFormTitle = byId("add-expense-title");
const expenseFormSubtitle = byId("expense-form-subtitle");
const status = byId("expense-status");
const expenseTable = byId("expense-table");
const tableBody = byId("expense-table-body");
const emptyState = byId("empty-state");
const totalAmountEl = byId("total-amount");
const transactionCountEl = byId("transaction-count");
const userNameEl = byId("user-name");
const logoutButton = byId("logout-button");
const premiumButton = byId("premium-button");
const premiumPriceEl = byId("premium-price");
const premiumBadge = byId("premium-badge");
const premiumHeadline = byId("premium-headline");
const premiumStatus = byId("premium-status");
const leaderboardButton = byId("leaderboard-button");
const leaderboardPanel = byId("leaderboard-panel");
const leaderboardTable = byId("leaderboard-table");
const leaderboardBody = byId("leaderboard-body");
const leaderboardEmpty = byId("leaderboard-empty");
const leaderboardStatus = byId("leaderboard-status");

// Editing state. `null` means the form is in add mode.
let editingExpenseId = null;
let currentUserId = null;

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
  if (cancelEditButton) cancelEditButton.disabled = isBusy;
  submitButton.classList.toggle("is-loading", isBusy);

  if (editingExpenseId !== null) {
    submitLabel.textContent = isBusy ? "Saving…" : "Save Changes";
  } else {
    submitLabel.textContent = isBusy ? "Adding…" : "Add Expense";
  }
}

function setEditMode(isEditing) {
  editingExpenseId = isEditing ? editingExpenseId : null;
  form.classList.toggle("is-editing", isEditing);

  if (expenseFormTitle) {
    expenseFormTitle.textContent = isEditing ? "Edit expense" : "Add an expense";
  }
  if (expenseFormSubtitle) {
    expenseFormSubtitle.textContent = isEditing
      ? "Update the amount, description or category."
      : "Record a purchase in a few seconds.";
  }
  if (cancelEditButton) {
    cancelEditButton.hidden = !isEditing;
    cancelEditButton.disabled = false;
  }

  submitLabel.textContent = isEditing ? "Save Changes" : "Add Expense";
}

function setPremiumStatus(message, type) {
  if (!premiumStatus) return;

  if (!message) {
    premiumStatus.textContent = "";
    premiumStatus.hidden = true;
    delete premiumStatus.dataset.type;
    return;
  }

  premiumStatus.textContent = message;
  premiumStatus.dataset.type = type || "info";
  premiumStatus.hidden = false;
}

function setLeaderboardStatus(message, type) {
  if (!leaderboardStatus) return;

  if (!message) {
    leaderboardStatus.textContent = "";
    leaderboardStatus.hidden = true;
    delete leaderboardStatus.dataset.type;
    return;
  }

  leaderboardStatus.textContent = message;
  leaderboardStatus.dataset.type = type || "info";
  leaderboardStatus.hidden = false;
}

function setPremiumHeadline(isPremium) {
  if (premiumHeadline) {
    premiumHeadline.hidden = !isPremium;
  }
  if (leaderboardButton) {
    leaderboardButton.hidden = !isPremium;
  }
  if (!isPremium && leaderboardPanel) {
    leaderboardPanel.hidden = true;
  }
}

function formatPremiumPrice(price) {
  if (!price || price.amount === undefined || price.amount === null) {
    return "";
  }

  const amount = Number(price.amount);
  if (!Number.isFinite(amount)) {
    return "";
  }

  const symbol = price.currency === "INR" ? "₹" : `${price.currency || ""} `;
  return `${symbol}${amount.toFixed(2)}`;
}

function setPremiumBusy(isBusy) {
  if (!premiumButton) return;

  premiumButton.disabled = isBusy;
  premiumButton.classList.toggle("is-loading", isBusy);
}

function renderPremiumState(data) {
  premiumConfig = data || null;

  const isPremium = Boolean(data && data.isPremium);
  const priceLabel = formatPremiumPrice(data && data.price);
  const canPurchase = Boolean(
    !isPremium &&
      data &&
      data.paymentsEnabled === true &&
      data.price &&
      priceLabel
  );

  setPremiumHeadline(isPremium);

  if (premiumBadge) {
    premiumBadge.hidden = !isPremium;
  }

  if (premiumButton) {
    premiumButton.hidden = !canPurchase;
    premiumButton.disabled = false;
    premiumButton.classList.remove("is-loading");

    if (canPurchase) {
      premiumPriceEl.textContent = priceLabel;
      premiumButton.setAttribute(
        "aria-label",
        `Buy Premium Membership for ${priceLabel}`
      );
    } else {
      premiumPriceEl.textContent = "";
      premiumButton.removeAttribute("aria-label");
    }
  }

  if (isPremium) {
    fetchLeaderboard();
  }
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

  const actionsCell = document.createElement("td");
  actionsCell.className = "actions-cell";

  const actionButtons = document.createElement("div");
  actionButtons.className = "action-buttons";

  const editButton = document.createElement("button");
  editButton.type = "button";
  editButton.className = "edit-button";
  const editIcon = document.createElement("span");
  editIcon.setAttribute("aria-hidden", "true");
  editIcon.textContent = "✎";
  editButton.append(editIcon, document.createTextNode(" Edit"));
  editButton.setAttribute("aria-label", `Edit ${expense.description}`);
  editButton.addEventListener("click", () => handleEditExpense(expense.id));

  const deleteButton = document.createElement("button");
  deleteButton.type = "button";
  deleteButton.className = "delete-button";
  deleteButton.textContent = "Delete";
  deleteButton.setAttribute("aria-label", `Delete ${expense.description}`);
  deleteButton.addEventListener("click", () => handleDeleteExpense(expense.id));

  actionButtons.append(editButton, deleteButton);
  actionsCell.appendChild(actionButtons);
  row.append(amountCell, descCell, catCell, dateCell, actionsCell);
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
      if (data.user && data.user.id !== undefined) {
        currentUserId = Number(data.user.id);
      }
      if (userNameEl && data.user && data.user.name) {
        userNameEl.textContent = data.user.name;
      }
      if (data.user && data.user.isPremium === true) {
        setPremiumHeadline(true);
      }
      if (premiumBadge && data.user && data.user.isPremium === true) {
        premiumBadge.hidden = false;
      }
    } else if (response.status === 401) {
      handleSessionExpired();
    }
  } catch {
    // The dashboard still works even if the greeting cannot be loaded.
  }
}

async function fetchPremiumStatus() {
  try {
    const response = await fetch(PREMIUM_STATUS_ENDPOINT, {
      method: "GET",
      headers: { "Content-Type": "application/json" },
    });

    if (response.status === 401) {
      handleSessionExpired();
      return;
    }

    if (!response.ok) {
      renderPremiumState({ isPremium: false, paymentsEnabled: false });
      return;
    }

    const data = await response.json();
    renderPremiumState(data);
  } catch {
    // Expenses remain fully usable if premium status cannot be loaded.
    if (premiumButton) {
      premiumButton.hidden = true;
    }
  }
}

function renderLeaderboard(entries) {
  if (!leaderboardBody) return;

  leaderboardBody.replaceChildren();

  const rows = Array.isArray(entries) ? entries : [];
  const hasRows = rows.length > 0;

  if (leaderboardTable) {
    leaderboardTable.hidden = !hasRows;
  }
  if (leaderboardEmpty) {
    leaderboardEmpty.hidden = hasRows;
  }

  if (!hasRows) {
    return;
  }

  rows.forEach((entry) => {
    const row = document.createElement("tr");
    const isCurrentUser =
      currentUserId !== null && Number(entry.userId) === currentUserId;

    if (isCurrentUser) {
      row.classList.add("is-current-user");
    }

    const rankCell = document.createElement("td");
    rankCell.textContent = String(entry.rank);

    const nameCell = document.createElement("td");
    nameCell.textContent = entry.name;

    const totalCell = document.createElement("td");
    totalCell.textContent = formatCurrencyFromPaise(toPaise(entry.totalAmount));

    row.append(rankCell, nameCell, totalCell);
    leaderboardBody.appendChild(row);
  });
}

async function fetchLeaderboard() {
  if (!leaderboardPanel) return;

  leaderboardPanel.hidden = false;
  setLeaderboardStatus("Loading leaderboard…", "info");

  try {
    const response = await fetch(PREMIUM_LEADERBOARD_ENDPOINT, {
      method: "GET",
      headers: authHeaders(),
    });

    if (response.status === 401) {
      handleSessionExpired();
      return;
    }

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      setLeaderboardStatus(
        data.message || "Unable to load the leaderboard. Please try again.",
        "error"
      );
      return;
    }

    renderLeaderboard(data.leaderboard || []);
    leaderboardPanel.hidden = false;
    setLeaderboardStatus("");
  } catch {
    setLeaderboardStatus(
      "Unable to load the leaderboard. Please try again.",
      "error"
    );
  }
}

function loadCashfreeCheckoutSdk() {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return Promise.reject(new Error("Cashfree checkout is browser-only."));
  }

  if (typeof window.Cashfree === "function") {
    return Promise.resolve(window.Cashfree);
  }

  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = CASHFREE_JS_SDK_URL;
    script.async = true;
    script.onload = () => {
      if (typeof window.Cashfree === "function") {
        resolve(window.Cashfree);
      } else {
        reject(new Error("Cashfree checkout did not initialise."));
      }
    };
    script.onerror = () => {
      reject(new Error("Unable to load Cashfree checkout."));
    };
    document.head.appendChild(script);
  });
}

async function postPremiumJson(url, payload) {
  const send = () =>
    fetch(url, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(payload || {}),
    });

  let response = await send();

  if (response.status === 403) {
    await fetchCsrfToken();
    response = await send();
  }

  return response;
}

async function verifyPremiumOrder(orderId) {
  try {
    const response = await postPremiumJson(PREMIUM_VERIFY_ENDPOINT(orderId), {});
    const data = await response.json().catch(() => ({}));

    if (response.status === 401) {
      handleSessionExpired();
      return;
    }

    if (!response.ok) {
      setPremiumStatus(
        data.message || "Unable to confirm the payment. Please try again.",
        "error"
      );
      return;
    }

    if (data.status === "SUCCESSFUL") {
      setPremiumStatus("Transaction successful", "success");
      await fetchPremiumStatus();
      return;
    }

    if (data.status === "FAILED") {
      setPremiumStatus("TRANSACTION FAILED", "error");
      await fetchPremiumStatus();
      return;
    }

    setPremiumStatus(
      data.message || "Payment is still processing. Please refresh shortly.",
      "info"
    );
  } catch {
    setPremiumStatus(
      "Unable to confirm the payment. Please refresh the page and try again.",
      "error"
    );
  }
}

async function handleBuyPremium() {
  if (!premiumButton || premiumButton.disabled) {
    return;
  }

  setPremiumBusy(true);
  setPremiumStatus("Opening secure checkout…", "info");

  try {
    const response = await postPremiumJson(PREMIUM_ORDERS_ENDPOINT, {});

    if (response.status === 401) {
      handleSessionExpired();
      return;
    }

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      if (response.status === 409) {
        await fetchPremiumStatus();
      }
      setPremiumStatus(
        data.message || "Unable to start the payment. Please try again.",
        "error"
      );
      return;
    }

    const order = data.order;
    if (!order || !order.paymentSessionId) {
      setPremiumStatus(
        "Unable to start the payment. Please try again.",
        "error"
      );
      return;
    }

    const Cashfree = await loadCashfreeCheckoutSdk();
    const cashfree = Cashfree({ mode: "sandbox" });
    let result;

    try {
      result = await cashfree.checkout({
        paymentSessionId: order.paymentSessionId,
        redirectTarget: "_modal",
      });
    } catch {
      setPremiumStatus(
        "Unable to open secure checkout. Please try again.",
        "error"
      );
      return;
    }

    if (result && result.redirect) {
      setPremiumStatus(
        "Complete the payment, then refresh this page to confirm membership.",
        "info"
      );
      return;
    }

    // The browser result is never trusted as proof. Re-fetch the payment from
    // Cashfree on the backend before showing success or failure.
    setPremiumStatus("Verifying payment…", "info");
    await verifyPremiumOrder(order.id);
  } catch {
    setPremiumStatus(
      "Unable to reach the server. Please try again.",
      "error"
    );
  } finally {
    setPremiumBusy(false);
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

async function handleEditExpense(expenseId) {
  const expense = expenses.find(
    (candidate) => String(candidate.id) === String(expenseId)
  );
  if (!expense) {
    setStatus("Expense not found.", "error");
    return;
  }

  // Keep track of which expense is being edited before switching the form mode.
  editingExpenseId = expense.id;

  // Prepopulate the form with existing expense data.
  amountInput.value = expense.amount;
  descriptionInput.value = expense.description;
  categorySelect.value = expense.category;

  clearFieldErrors();
  setStatus("");
  setEditMode(true);

  if (typeof form.scrollIntoView === "function") {
    form.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  amountInput.focus();
}

function handleCancelEdit() {
  // No request has been sent, so the original expense is preserved.
  form.reset();
  clearFieldErrors();
  setEditMode(false);
  setStatus("Edit cancelled.", "info");
}

async function handleSaveEdit(event) {
  event.preventDefault();

  if (editingExpenseId === null || submitButton.disabled) {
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
  setStatus("Updating expense…", "info");

  try {
    const payload = JSON.stringify({ amount, description, category });
    let response = await fetch(EXPENSE_UPDATE_ENDPOINT(editingExpenseId), {
      method: "PUT",
      headers: authHeaders(),
      body: payload,
    });

    if (response.status === 403) {
      await fetchCsrfToken();
      response = await fetch(EXPENSE_UPDATE_ENDPOINT(editingExpenseId), {
        method: "PUT",
        headers: authHeaders(),
        body: payload,
      });
    }

    if (response.status === 401) {
      handleSessionExpired();
      return;
    }

    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      setStatus(
        data.message || "Unable to update expense. Please try again.",
        "error"
      );
      return;
    }

    const data = await response.json();
    // Replace the existing item in place; never append a duplicate row.
    const index = expenses.findIndex(
      (candidate) => String(candidate.id) === String(editingExpenseId)
    );
    if (index !== -1) {
      expenses[index] = { ...expenses[index], ...data.expense };
    }
    renderExpenseTable(expenses);

    form.reset();
    clearFieldErrors();
    setEditMode(false);
    setStatus("Expense updated successfully.", "success");
  } catch {
    setStatus("Unable to reach the server. Please try again.", "error");
  } finally {
    setFormBusy(false);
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

  form.addEventListener("submit", (event) => {
    if (editingExpenseId !== null) {
      handleSaveEdit(event);
    } else {
      handleAddExpense(event);
    }
  });

  if (cancelEditButton) {
    cancelEditButton.addEventListener("click", handleCancelEdit);
  }

  logoutButton.addEventListener("click", handleLogout);

  if (premiumButton) {
    premiumButton.addEventListener("click", handleBuyPremium);
  }

  if (leaderboardButton) {
    leaderboardButton.addEventListener("click", fetchLeaderboard);
  }

  await fetchCsrfToken();
  await fetchCurrentUser();
  await fetchPremiumStatus();
  await loadExpenses();
}

if (typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", initializeExpensePage);
}

// Exported for source-based tests without a DOM.
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    ALLOWED_CATEGORIES,
    CASHFREE_JS_SDK_URL,
    formatCurrencyFromPaise,
    formatPremiumPrice,
    toPaise,
    renderExpense,
    renderExpenseTable,
    renderLeaderboard,
    updateSummary,
  };
}