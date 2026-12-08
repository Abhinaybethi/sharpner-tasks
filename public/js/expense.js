"use strict";

const EXPENSE_ADD_ENDPOINT = "/expense/add-expense";
const EXPENSE_GET_ENDPOINT = "/expense/get-expenses";
// The Premium Reports view needs the complete dataset of the selected period,
// so it uses its own endpoint instead of the paginated table endpoint.
const EXPENSE_REPORT_ENDPOINT = "/expense/report-expenses";
// Premium CSV reports stored in the private S3 bucket.
const REPORTS_ENDPOINT = "/expense/reports";
const REPORT_DOWNLOAD_ENDPOINT = (id) =>
  `/expense/reports/${encodeURIComponent(id)}/download`;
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
const AI_CATEGORIZE_ENDPOINT = "/ai/categorize";
const AI_PARSE_ENDPOINT = "/ai/parse-expense";
const AI_CORRECTIONS_ENDPOINT = "/ai/corrections";
const AI_INSIGHTS_ENDPOINT = "/ai/insights";
const AI_STATUS_ENDPOINT = "/ai/status";
const AI_SUGGESTION_DELAY_MS = 600;
const AI_SUGGESTION_CACHE_MAX = 60;
const CASHFREE_JS_SDK_URL = "https://sdk.cashfree.com/js/v3/cashfree.js";
// The dashboard table always asks for exactly one page of rows. The page size
// is user-selectable, but only from this fixed set of supported sizes, so the
// client and the server can never disagree about the window.
const DEFAULT_PAGE_SIZE = 10;
const PAGE_SIZE_OPTIONS = [5, 8, 10, 20, 30, 40, 50];
// The chosen page size is a display preference only. It is stored per account
// so two users on the same browser keep their own choice.
const PAGE_SIZE_STORAGE_KEY = "expenseTracker.expensePageSize";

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
// Only the rows of the currently displayed page live in the browser. The
// complete financial totals come from the server-side summary instead.
let expenses = [];
let premiumConfig = null;

// Pagination state. The server is the single source of truth for these
// values; the client only mirrors what the last accepted response reported.
let currentPage = 1;
let totalPages = 1;
let totalExpenses = 0;
// The page size currently in use. It starts at the default and is replaced by
// the saved preference (or the user's choice) before the first page request.
let currentPageSize = DEFAULT_PAGE_SIZE;
// In-memory mirror of the preference, used when localStorage is unavailable.
let rememberedPageSize = DEFAULT_PAGE_SIZE;
// True while a page request is in flight. Every pagination control is
// blocked during that time so a rapid click cannot queue a second request.
let paginationLoading = false;
// Guards against duplicate and stale page requests: the newest request owns
// the AbortController and the highest sequence number wins.
let expenseRequestController = null;
let expenseRequestSequence = 0;

/** DOM elements (guarded so pure helpers can tested in Node). */
const hasDom = typeof document !== "undefined";
const byId = (id) => (hasDom ? document.getElementById(id) : null);

const form = byId("expense-form");
const amountInput = byId("expense-amount");
const descriptionInput = byId("expense-description");
const noteInput = byId("expense-note");
const categorySelect = byId("expense-category");
const submitButton = byId("expense-submit");
const submitLabel = byId("expense-submit-label");
const cancelEditButton = byId("edit-cancel");
const expenseFormTitle = byId("add-expense-title");
const expenseFormSubtitle = byId("expense-form-subtitle");
const status = byId("expense-status");
const expenseTable = byId("expense-table");
const tableBody = byId("expense-table-body");
const tableLoading = byId("expense-table-loading");
const emptyState = byId("empty-state");
const pagination = byId("pagination");
const paginationStatus = byId("pagination-status");
const paginationTotalCount = byId("pagination-total-count");
const paginationControls = byId("pagination-controls");
const paginationPages = byId("pagination-pages");
const paginationFirst = byId("pagination-first");
const paginationPrev = byId("pagination-prev");
const paginationNext = byId("pagination-next");
const paginationLast = byId("pagination-last");
const pageSizeSelect = byId("page-size-select");
const totalAmountEl = byId("total-amount");
const transactionCountEl = byId("transaction-count");
const userNameEl = byId("user-name");
const logoutButton = byId("logout-button");
const premiumButton = byId("premium-button");
const premiumPriceEl = byId("premium-price");
const premiumBadge = byId("premium-badge");
const premiumHeadline = byId("premium-headline");
const premiumStatus = byId("premium-status");
const premiumBanner = byId("premium-banner");
const averageAmountEl = byId("average-amount");
const topCategoryEl = byId("top-category");
const topCategoryMetaEl = byId("top-category-meta");
const editModalBackdrop = byId("edit-modal-backdrop");
const editModalClose = byId("edit-modal-close");
const leaderboardButton = byId("leaderboard-button");
const leaderboardPanel = byId("leaderboard-panel");
const leaderboardTable = byId("leaderboard-table");
const leaderboardBody = byId("leaderboard-body");
const leaderboardEmpty = byId("leaderboard-empty");
const leaderboardStatus = byId("leaderboard-status");
const aiProviderStatus = byId("ai-provider-status");
const reportsButton = byId("reports-button");
const reportsPanel = byId("reports-panel");
const reportTabs = byId("report-tabs");
const reportCards = byId("report-cards");
const totalIncomeEl = byId("total-income");
const totalExpensesEl = byId("total-expenses");
const netBalanceEl = byId("net-balance");
const incomeNote = byId("income-note");
const downloadReportBtn = byId("download-report-btn");
const downloadReportNote = byId("download-report-note");
const reportDownloadLink = byId("report-download-link");
const reportHistory = byId("report-history");
const reportHistoryList = byId("report-history-list");
const reportHistoryStatus = byId("report-history-status");
const REPORT_BUTTON_DEFAULT_HTML = downloadReportBtn
  ? downloadReportBtn.innerHTML
  : "Download Report";
const categoryList = byId("category-list");
const categoryBreakdown = byId("category-breakdown");
const transactionTable = byId("transaction-table");
const transactionTableBody = byId("transaction-table-body");
const emptyTransactions = byId("empty-transactions");
const prevPeriodBtn = byId("prev-period-btn");
const nextPeriodBtn = byId("next-period-btn");
let activeReportTab = "daily";
const aiProviderStatusText = byId("ai-provider-status-text");
const aiSuggestedBadge = byId("ai-suggested-badge");
const aiAnalyzing = byId("ai-analyzing");
const smartExpenseInput = byId("smart-expense-input");
const smartAddButton = byId("smart-add-button");
const smartAddStatus = byId("smart-add-status");
const generateInsightsButton = byId("generate-insights-button");
const insightsMetrics = byId("insights-metrics");
const insightsSummary = byId("insights-summary");
const insightsSuggestions = byId("insights-suggestions");
const insightsSource = byId("insights-source");

// Editing state. `null` means the form is in add mode.
let editingExpenseId = null;
let currentUserId = null;

// AI state. The cache is bounded and the request generation counter prevents
// stale responses from overwriting a newer description or manual choice.
const aiSuggestionCache = new Map();
let aiDebounceTimer = null;
let aiRequestGeneration = 0;
let activeAiRequest = null;
let manualCategorySelected = false;
let lastAiSuggestionSource = null;
let lastAiSuggestedCategory = null;
let aiProviderReady = false;
let aiStatusPollTimer = null;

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
    note: {
      input: noteInput,
      error: byId("note-error"),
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
  ["amount", "description", "note", "category"].forEach((fieldName) =>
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
  noteInput.disabled = isBusy;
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
  if (!isEditing) {
    editingExpenseId = null;
  }
  form.classList.toggle("is-editing", isEditing);

  // The same form is reused as an accessible modal. The body class lets CSS
  // promote the panel to a centred dialog without duplicating form IDs.
  if (typeof document !== "undefined" && document.body && document.body.classList) {
    document.body.classList.toggle("is-editing-expense", Boolean(isEditing));
  }
  if (editModalBackdrop) {
    editModalBackdrop.hidden = !isEditing;
  }
  if (editModalClose) {
    editModalClose.hidden = !isEditing;
  }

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

function setReportsPremiumStatus(isPremium) {
  if (!reportsButton) return;
  if (!reportsPanel) return;

  const canAccessReports = isPremium;
  reportsButton.hidden = !canAccessReports;
  reportsPanel.hidden = !canAccessReports;
  if (!canAccessReports && reportsButton) {
    reportsButton.setAttribute(
      "aria-label",
      "Reports premium feature locked"
    );
    if (downloadReportBtn) {
      downloadReportBtn.disabled = true;
      downloadReportBtn.setAttribute(
        "aria-label",
        "Available for Premium users only"
      );
      if (downloadReportNote) {
        downloadReportNote.textContent = "Available for Premium users only";
      }
    }
  } else if (reportsButton) {
    reportsButton.setAttribute("aria-label", "Open Reports");
    if (downloadReportBtn) {
      downloadReportBtn.disabled = false;
      if (downloadReportNote) {
        downloadReportNote.textContent = "Export every expense as a CSV file.";
      }
    }
  }

  if (!canAccessReports && reportHistory) {
    reportHistory.hidden = true;
  }
  if (!canAccessReports && reportDownloadLink) {
    reportDownloadLink.hidden = true;
  }
}

/* Premium CSV report generation and history ------------------------------ */

let reportGenerationInProgress = false;

function setReportNote(message) {
  if (!downloadReportNote) return;
  downloadReportNote.textContent = message;
}

function setReportHistoryStatus(message, type) {
  if (!reportHistoryStatus) return;
  if (!message) {
    reportHistoryStatus.textContent = "";
    reportHistoryStatus.hidden = true;
    delete reportHistoryStatus.dataset.type;
    return;
  }
  reportHistoryStatus.textContent = message;
  reportHistoryStatus.dataset.type = type || "info";
  reportHistoryStatus.hidden = false;
}

function setReportGenerating(isGenerating) {
  reportGenerationInProgress = isGenerating;
  if (!downloadReportBtn) return;
  downloadReportBtn.disabled = isGenerating;
  downloadReportBtn.classList.toggle("is-loading", isGenerating);
  downloadReportBtn.innerHTML = isGenerating
    ? "Generating report..."
    : REPORT_BUTTON_DEFAULT_HTML;
}

function showReportDownloadLink(downloadUrl, fileName) {
  if (!reportDownloadLink) return;
  if (!downloadUrl) {
    reportDownloadLink.hidden = true;
    return;
  }
  reportDownloadLink.href = downloadUrl;
  reportDownloadLink.textContent = fileName
    ? `Download ${fileName}`
    : "Download generated CSV";
  reportDownloadLink.hidden = false;
}

function renderReportHistory(reports) {
  if (!reportHistory || !reportHistoryList) return;

  reportHistoryList.replaceChildren();

  if (!reports || reports.length === 0) {
    reportHistory.hidden = false;
    setReportHistoryStatus("No previous reports.", "info");
    return;
  }

  for (const report of reports) {
    const item = document.createElement("li");
    item.className = "report-history__item";

    const meta = document.createElement("div");
    meta.className = "report-history__meta";

    const name = document.createElement("span");
    name.className = "report-history__name";
    name.textContent = report.fileName;
    meta.appendChild(name);

    const detail = document.createElement("span");
    detail.className = "report-history__date";
    const count = Number(report.expenseCount) || 0;
    detail.textContent = `${formatDate(report.createdAt)} · ${count} ${
      count === 1 ? "expense" : "expenses"
    }`;
    meta.appendChild(detail);

    const button = document.createElement("button");
    button.type = "button";
    button.className = "report-history__download";
    button.dataset.reportId = String(report.id);
    button.textContent = "Download";

    item.appendChild(meta);
    item.appendChild(button);
    reportHistoryList.appendChild(item);
  }

  reportHistory.hidden = false;
  setReportHistoryStatus("", "info");
}

async function loadReportHistory() {
  if (!reportHistory || !reportHistoryList) return;

  reportHistory.hidden = false;

  try {
    const response = await fetch(REPORTS_ENDPOINT, {
      method: "GET",
      headers: { Accept: "application/json" },
    });

    if (response.status === 401 || response.status === 403) {
      reportHistory.hidden = true;
      return;
    }

    if (!response.ok) {
      setReportHistoryStatus("Unable to load report history.", "error");
      return;
    }

    const data = await response.json();
    renderReportHistory(Array.isArray(data.reports) ? data.reports : []);
  } catch {
    setReportHistoryStatus("Unable to load report history.", "error");
  }
}

async function generateExpenseReport() {
  if (!downloadReportBtn || reportGenerationInProgress) return;
  if (downloadReportBtn.disabled) return;

  setReportGenerating(true);
  showReportDownloadLink(null);
  setReportNote("Generating your CSV report...");

  try {
    if (!csrfToken) {
      await fetchCsrfToken();
    }

    const send = () =>
      fetch(REPORTS_ENDPOINT, {
        method: "POST",
        headers: authHeaders(),
      });

    let response = await send();
    if (response.status === 403) {
      await fetchCsrfToken();
      response = await send();
    }

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        setReportNote("Reports are available for Premium members only.");
      } else if (response.status === 429) {
        setReportNote("Too many report requests. Please try again later.");
      } else if (response.status === 503) {
        setReportNote(data.message || "Report storage is not configured.");
      } else {
        setReportNote("Unable to generate the report right now. Please try again.");
      }
      return;
    }

    if (data.downloadUrl) {
      showReportDownloadLink(
        data.downloadUrl,
        data.report && data.report.fileName
      );
      setReportNote("Report ready. This download link expires in 5 minutes.");
    } else {
      setReportNote("Report saved. Download it again from Previous Reports.");
    }

    await loadReportHistory();
  } catch {
    setReportNote("Unable to generate the report right now. Please try again.");
  } finally {
    setReportGenerating(false);
  }
}

async function downloadPreviousReport(reportId) {
  if (!reportId) return;

  setReportHistoryStatus("Preparing download link...", "info");

  try {
    const response = await fetch(REPORT_DOWNLOAD_ENDPOINT(reportId), {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    const data = await response.json().catch(() => ({}));

    if (!response.ok || !data.downloadUrl) {
      if (response.status === 503) {
        setReportHistoryStatus(
          "Report downloads are not configured yet.",
          "error"
        );
      } else {
        setReportHistoryStatus("Unable to download this report.", "error");
      }
      return;
    }

    showReportDownloadLink(
      data.downloadUrl,
      data.report && data.report.fileName
    );
    setReportHistoryStatus("Download link ready. Click the link above.", "info");
    if (reportDownloadLink) {
      reportDownloadLink.click();
    }
  } catch {
    setReportHistoryStatus("Unable to download this report.", "error");
  }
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

/* AI helpers ------------------------------------------------------------- */

function normalizeAiDescription(description) {
  return String(description || "").trim().replace(/\s+/g, " ").toLowerCase();
}

function aiCacheSet(key, value) {
  if (!key) return;
  if (aiSuggestionCache.has(key)) aiSuggestionCache.delete(key);
  aiSuggestionCache.set(key, value);
  while (aiSuggestionCache.size > AI_SUGGESTION_CACHE_MAX) {
    aiSuggestionCache.delete(aiSuggestionCache.keys().next().value);
  }
}

function aiCacheGet(key) {
  if (!key || !aiSuggestionCache.has(key)) return null;
  const value = aiSuggestionCache.get(key);
  aiSuggestionCache.delete(key);
  aiSuggestionCache.set(key, value);
  return value;
}

function setAiAnalyzing(isAnalyzing) {
  if (aiAnalyzing) aiAnalyzing.hidden = !isAnalyzing;
}

function setAiSuggestedBadge(source, uncertain = false) {
  lastAiSuggestionSource = source || null;
  if (!aiSuggestedBadge) return;
  aiSuggestedBadge.hidden = !source;
  aiSuggestedBadge.textContent =
    source === "ai"
      ? uncertain
        ? "AI suggested · review"
        : "AI Suggested"
      : "Fallback suggestion";
  aiSuggestedBadge.dataset.source = source || "";
}

function resetAiSuggestionState({ keepCache = true } = {}) {
  if (aiDebounceTimer) {
    clearTimeout(aiDebounceTimer);
    aiDebounceTimer = null;
  }
  aiRequestGeneration += 1;
  if (activeAiRequest && activeAiRequest.controller) {
    activeAiRequest.controller.abort();
  }
  activeAiRequest = null;
  manualCategorySelected = false;
  lastAiSuggestedCategory = null;
  setAiAnalyzing(false);
  setAiSuggestedBadge(null);
  if (!keepCache) aiSuggestionCache.clear();
}

function applyAiCategorySuggestion(result) {
  if (!result || !ALLOWED_CATEGORIES.includes(result.category)) return false;
  if (manualCategorySelected) return false;
  categorySelect.value = result.category;
  lastAiSuggestedCategory = result.category;
  setAiSuggestedBadge(result.source === "ai" ? "ai" : "fallback", result.uncertain === true);
  return true;
}

async function aiFetchJson(url, options = {}) {
  const send = () =>
    fetch(url, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(csrfToken ? { "X-CSRF-Token": csrfToken } : {}),
        ...(options.headers || {}),
      },
    });

  let response = await send();
  if (response.status === 403) {
    await fetchCsrfToken();
    response = await send();
  }
  return response;
}

async function requestAiCategorySuggestion(description, { force = false } = {}) {
  const cleanDescription = String(description || "").trim();
  if (!cleanDescription || manualCategorySelected || editingExpenseId !== null) {
    return null;
  }

  const cacheKey = normalizeAiDescription(cleanDescription);
  const cached = force ? null : aiCacheGet(cacheKey);
  if (cached) {
    applyAiCategorySuggestion(cached);
    setAiAnalyzing(false);
    return cached;
  }

  if (aiDebounceTimer) {
    clearTimeout(aiDebounceTimer);
    aiDebounceTimer = null;
  }

  const generation = ++aiRequestGeneration;
  if (activeAiRequest && activeAiRequest.controller) {
    activeAiRequest.controller.abort();
  }

  const controller = new AbortController();
  const request = (async () => {
    setAiAnalyzing(true);
    try {
      const response = await aiFetchJson(AI_CATEGORIZE_ENDPOINT, {
        method: "POST",
        body: JSON.stringify({ description: cleanDescription }),
        signal: controller.signal,
      });

      if (generation !== aiRequestGeneration || manualCategorySelected) return null;
      if (response.status === 401) {
        handleSessionExpired();
        return null;
      }
      if (!response.ok) return null;

      const data = await response.json().catch(() => null);
      if (!data || !ALLOWED_CATEGORIES.includes(data.category)) return null;

      aiCacheSet(cacheKey, {
        category: data.category,
        source: data.source || "fallback",
        uncertain: data.uncertain === true,
      });
      if (generation !== aiRequestGeneration || manualCategorySelected) return null;
      applyAiCategorySuggestion(data);
      return data;
    } catch (error) {
      if (error && error.name === "AbortError") return null;
      return null;
    } finally {
      if (generation === aiRequestGeneration) {
        setAiAnalyzing(false);
        activeAiRequest = null;
      }
    }
  })();

  activeAiRequest = { controller, promise: request, key: cacheKey, generation };
  return request;
}

function recordAiCorrection(description, correctedCategory) {
  if (!lastAiSuggestedCategory || lastAiSuggestedCategory === correctedCategory) return;
  aiFetchJson(AI_CORRECTIONS_ENDPOINT, {
    method: "POST",
    body: JSON.stringify({ description, category: correctedCategory }),
  }).catch(() => {
    // Personalization is a best-effort improvement; saving the expense succeeds
    // even when the correction cannot be recorded.
  });
}

function scheduleAiCategorySuggestion() {
  if (editingExpenseId !== null) return;

  const description = descriptionInput.value.trim();
  if (!description) {
    if (aiDebounceTimer) clearTimeout(aiDebounceTimer);
    aiDebounceTimer = null;
    aiRequestGeneration += 1;
    if (activeAiRequest && activeAiRequest.controller) activeAiRequest.controller.abort();
    activeAiRequest = null;
    setAiAnalyzing(false);
    lastAiSuggestedCategory = null;
    setAiSuggestedBadge(null);
    return;
  }

  if (manualCategorySelected) return;

  // A new keystroke invalidates any request that is still in flight.
  aiRequestGeneration += 1;
  if (activeAiRequest && activeAiRequest.controller) {
    activeAiRequest.controller.abort();
  }
  activeAiRequest = null;

  setAiAnalyzing(true);
  if (aiDebounceTimer) clearTimeout(aiDebounceTimer);
  aiDebounceTimer = setTimeout(() => {
    aiDebounceTimer = null;
    requestAiCategorySuggestion(description);
  }, AI_SUGGESTION_DELAY_MS);
}

async function ensureAiSuggestionBeforeSubmit() {
  if (editingExpenseId !== null || manualCategorySelected) return;
  const description = descriptionInput.value.trim();
  if (!description) return;

  const cacheKey = normalizeAiDescription(description);
  const cached = aiCacheGet(cacheKey);
  if (cached) {
    applyAiCategorySuggestion(cached);
    return;
  }

  if (activeAiRequest && activeAiRequest.key === cacheKey) {
    await activeAiRequest.promise;
    return;
  }

  await requestAiCategorySuggestion(description, { force: true });
}

function setSmartAddStatus(message, type) {
  if (!smartAddStatus) return;
  smartAddStatus.textContent = message || "";
  if (type) smartAddStatus.dataset.type = type;
  else delete smartAddStatus.dataset.type;
}

async function handleSmartAddExpense() {
  if (!smartExpenseInput || !smartAddButton) return;
  const text = smartExpenseInput.value.trim();
  if (!text) {
    setSmartAddStatus("Describe an expense first, for example: Spent 350 rupees on lunch.", "error");
    smartExpenseInput.focus();
    return;
  }

  smartAddButton.disabled = true;
  setSmartAddStatus("AI is reading your expense…", "info");

  try {
    const response = await aiFetchJson(AI_PARSE_ENDPOINT, {
      method: "POST",
      body: JSON.stringify({ text }),
    });

    if (response.status === 401) {
      handleSessionExpired();
      return;
    }

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      setSmartAddStatus(data.message || "Unable to read that expense. Please fill the form manually.", "error");
      return;
    }

    const description = typeof data.description === "string" ? data.description.trim() : text;
    if (description) descriptionInput.value = description.slice(0, 255);

    if (data.amount !== null && data.amount !== undefined && data.amount !== "") {
      amountInput.value = String(data.amount);
    } else {
      amountInput.value = "";
    }

    if (ALLOWED_CATEGORIES.includes(data.category)) {
      categorySelect.value = data.category;
      lastAiSuggestedCategory = data.category;
      setAiSuggestedBadge(
        data.source === "ai" ? "ai" : "fallback",
        data.categoryUncertain === true
      );
    }

    manualCategorySelected = false;
    clearFieldErrors();

    if (data.amountMissing || data.amount === null || data.amount === undefined || data.amount === "") {
      if (data.reason === "ambiguous_amount") {
        setSmartAddStatus(
          "More than one amount was found. Enter the correct amount, then click Add Expense.",
          "error"
        );
      } else {
        setSmartAddStatus("Amount was not found. Enter or confirm it, then click Add Expense.", "error");
      }
      amountInput.focus();
    } else {
      const sourceLabel = data.source === "ai" ? "On-device AI" : "Fallback";
      setSmartAddStatus(`${sourceLabel} filled the form. Review it and click Add Expense.`, "success");
      amountInput.focus();
    }
  } catch {
    setSmartAddStatus("Unable to reach the AI service. Please fill the form manually.", "error");
  } finally {
    smartAddButton.disabled = false;
  }
}

function formatInr(value) {
  const amount = Number(value);
  return Number.isFinite(amount) ? `₹${amount.toFixed(2)}` : "₹0.00";
}

function renderInsights(data) {
  if (!insightsSummary) return;
  const metrics = data && data.metrics ? data.metrics : {};

  if (insightsMetrics) {
    insightsMetrics.replaceChildren();
    if (metrics.transactionCount > 0) {
      const cards = [
        ["Total", formatInr(metrics.totalExpenses)],
        ["Transactions", String(metrics.transactionCount)],
        ["This month", formatInr(metrics.currentMonthExpenses)],
        ["Previous month", formatInr(metrics.previousMonthExpenses)],
        ["Top category", metrics.highestCategory ? `${metrics.highestCategory.category} (${formatInr(metrics.highestCategory.amount)})` : "—"],
      ];
      if (metrics.percentageChange !== null && metrics.percentageChange !== undefined) {
        cards.push(["Month change", `${metrics.percentageChange > 0 ? "+" : ""}${metrics.percentageChange}%`]);
      }
      for (const [label, value] of cards) {
        const card = document.createElement("div");
        card.className = "insight-metric";
        const labelEl = document.createElement("p");
        labelEl.className = "insight-metric__label";
        labelEl.textContent = label;
        const valueEl = document.createElement("p");
        valueEl.className = "insight-metric__value";
        valueEl.textContent = value;
        card.append(labelEl, valueEl);
        insightsMetrics.appendChild(card);
      }
      insightsMetrics.hidden = false;
    } else {
      insightsMetrics.hidden = true;
    }
  }

  insightsSummary.textContent = data && data.summary
    ? data.summary
    : "There is not enough data to generate insights yet.";
  insightsSummary.dataset.source =
    data && data.source === "fallback"
      ? "fallback"
      : data && data.source === "deterministic"
        ? "deterministic"
        : "ai";

  if (insightsSource) {
    const isFallback = data && data.source === "fallback";
    const isDeterministic = data && data.source === "deterministic";
    insightsSource.hidden = !data;
    insightsSource.dataset.source = isFallback ? "fallback" : isDeterministic ? "deterministic" : "ai";
    insightsSource.textContent = isFallback
      ? "Fallback explanation"
      : isDeterministic
        ? "On-device analysis"
        : "Local AI";
  }

  if (insightsSuggestions) {
    insightsSuggestions.replaceChildren();
    const suggestions = Array.isArray(data && data.suggestions) ? data.suggestions : [];
    for (const suggestion of suggestions.slice(0, 3)) {
      const item = document.createElement("li");
      item.textContent = suggestion;
      insightsSuggestions.appendChild(item);
    }
    insightsSuggestions.hidden = suggestions.length === 0;
  }
}

async function handleGenerateInsights() {
  if (!generateInsightsButton) return;

  const idleLabel = generateInsightsButton.textContent;
  generateInsightsButton.disabled = true;
  generateInsightsButton.classList.add("is-loading");
  generateInsightsButton.setAttribute("aria-busy", "true");
  generateInsightsButton.textContent = "Thinking…";
  if (insightsSummary) insightsSummary.textContent = "Calculating your metrics and generating insights…";

  try {
    const response = await aiFetchJson(AI_INSIGHTS_ENDPOINT, { method: "GET" });
    if (response.status === 401) {
      handleSessionExpired();
      return;
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (insightsSummary) insightsSummary.textContent = data.message || "Unable to generate insights right now.";
      return;
    }
    renderInsights(data);
  } catch {
    if (insightsSummary) insightsSummary.textContent = "Unable to reach the AI service. Your expenses are still safe.";
  } finally {
    generateInsightsButton.disabled = false;
    generateInsightsButton.classList.remove("is-loading");
    generateInsightsButton.removeAttribute("aria-busy");
    generateInsightsButton.textContent = idleLabel;
  }
}

function clearAiStatusPoll() {
  if (aiStatusPollTimer) {
    clearTimeout(aiStatusPollTimer);
    aiStatusPollTimer = null;
  }
}

function scheduleAiStatusPoll() {
  if (aiStatusPollTimer) return;
  aiStatusPollTimer = setTimeout(() => {
    aiStatusPollTimer = null;
    fetchAiProviderStatus();
  }, 2000);
}

function renderAiProviderStatus(status) {
  if (!aiProviderStatus || !aiProviderStatusText) return;
  const available = Boolean(status && status.available);
  aiProviderReady = available;

  if (!status || status.enabled === false) {
    clearAiStatusPoll();
    aiProviderStatus.dataset.state = "fallback";
    aiProviderStatusText.textContent = "AI disabled · fallback ready";
    return;
  }
  if (available) {
    clearAiStatusPoll();
    const modelName = String(status.model || "");
    const label =
      status.provider === "minilm" || /minilm/i.test(modelName) ? "MiniLM" : modelName;
    aiProviderStatus.dataset.state = "online";
    aiProviderStatusText.textContent = `AI Online${label ? ` · ${label}` : ""}`;
    return;
  }
  if (status.state === "error" || status.reason) {
    clearAiStatusPoll();
    aiProviderStatus.dataset.state = "fallback";
    aiProviderStatusText.textContent = "Fallback mode · AI unavailable";
    return;
  }
  // The model is still loading (or has not started yet). Keep polling so the
  // badge switches to online as soon as real inference is available.
  aiProviderStatus.dataset.state = "checking";
  aiProviderStatusText.textContent = "AI Initializing";
  scheduleAiStatusPoll();
}

async function fetchAiProviderStatus() {
  if (!aiProviderStatus) return;
  try {
    const response = await fetch(AI_STATUS_ENDPOINT, {
      method: "GET",
      headers: { "Content-Type": "application/json" },
    });
    if (response.status === 401) {
      handleSessionExpired();
      return;
    }
    const data = await response.json().catch(() => null);
    renderAiProviderStatus(data);
  } catch {
    renderAiProviderStatus({ enabled: true, available: false });
  }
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

  if (premiumBanner) {
    premiumBanner.hidden = false;
    premiumBanner.classList.toggle("is-premium", isPremium);

    const bannerTitle = premiumBanner.querySelector("#premium-banner-title");
    const bannerCopy = premiumBanner.querySelector(".premium-banner__copy");

    if (bannerTitle) {
      bannerTitle.textContent = isPremium
        ? "You're on the leaderboard."
        : "See where you stand.";
    }
    if (bannerCopy) {
      bannerCopy.textContent = isPremium
        ? "Your premium membership is active. Open the leaderboard to see how your total spending compares."
        : "Unlock the live leaderboard and compare your total spending with everyone else. One membership, every month.";
    }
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

  setReportsPremiumStatus(isPremium);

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
  amountCell.dataset.label = "Amount";
  amountCell.textContent = formatCurrencyFromPaise(toPaise(expense.amount));

  const descCell = document.createElement("td");
  descCell.dataset.label = "Description";
  descCell.textContent = expense.description;

  // The note is optional. It is written as a text node, so it can never be
  // interpreted as markup.
  const noteCell = document.createElement("td");
  noteCell.className = "note-cell";
  noteCell.dataset.label = "Note";
  noteCell.textContent = expense.note || "";

  const catCell = document.createElement("td");
  catCell.className = "category-cell";
  catCell.dataset.label = "Category";
  catCell.textContent = expense.category;

  const dateCell = document.createElement("td");
  dateCell.dataset.label = "Date";
  dateCell.textContent = formatDate(expense.date);

  const actionsCell = document.createElement("td");
  actionsCell.className = "actions-cell";
  actionsCell.dataset.label = "Actions";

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
  deleteButton.addEventListener("click", () =>
    handleDeleteExpense(expense.id, deleteButton)
  );

  actionButtons.append(editButton, deleteButton);
  actionsCell.appendChild(actionButtons);
  row.append(amountCell, descCell, noteCell, catCell, dateCell, actionsCell);
  return row;
}

/**
 * Renders the dashboard summary from the server-side aggregates.
 *
 * The summary describes **all** expenses of the authenticated user, not the
 * ten rows that happen to be on the current page, so the total, the
 * transaction count, the average and the top category are never derived from
 * a partial page.
 */
function renderSummary(summary) {
  if (!summary) return;

  // Integer paise prevents floating-point drift in the displayed total.
  const totalPaise = toPaise(summary.totalAmount);
  const count = Number(summary.expenseCount) || 0;

  if (totalAmountEl) {
    totalAmountEl.textContent = formatCurrencyFromPaise(totalPaise);
  }
  if (transactionCountEl) {
    transactionCountEl.textContent = String(count);
  }

  if (averageAmountEl) {
    averageAmountEl.textContent = formatCurrencyFromPaise(
      toPaise(summary.averageAmount)
    );
  }

  if (topCategoryEl) {
    const top = summary.topCategory || null;
    topCategoryEl.textContent = top ? top.category : "—";
    if (topCategoryMetaEl) {
      topCategoryMetaEl.textContent = top
        ? `${formatCurrencyFromPaise(toPaise(top.amount))} across ${top.count} ${
            top.count === 1 ? "expense" : "expenses"
          }`
        : "Add expenses to reveal your biggest category";
    }
  }
}

/** Calculate report totals from filtered expenses. */
function calculateReportTotals(expenses) {
  let totalIncomePaise = 0;
  let totalExpensePaise = 0;

  for (const expense of expenses) {
    const amount = toPaise(expense.amount);
    if (expense.type === "Income") {
      totalIncomePaise += amount;
    } else {
      totalExpensePaise += amount;
    }
  }

  const netBalancePaise = totalIncomePaise - totalExpensePaise;

  return {
    totalIncome: formatCurrencyFromPaise(totalIncomePaise),
    totalExpenses: formatCurrencyFromPaise(totalExpensePaise),
    netBalance: formatCurrencyFromPaise(netBalancePaise),
    totalIncomePaise,
    totalExpensePaise,
    netBalancePaise,
  };
}

/** Generate category-wise expense breakdown. */
function generateCategoryBreakdown(expenses) {
  const breakdown = new Map();

  for (const expense of expenses) {
    const category =
      typeof expense.category === "string" && expense.category.trim()
        ? expense.category
        : "Other";
    const entry = breakdown.get(category) || { paise: 0, count: 0, type: expense.type || "Expense" };
    entry.paise += toPaise(expense.amount);
    entry.count += 1;
    // Determine the primary type for this category
    if (entry.type === "Expense" && expense.type === "Income") {
      entry.type = "Mixed";
    } else if (expense.type === "Income") {
      entry.type = "Income";
    }
    breakdown.set(category, entry);
  }

  return breakdown;
}

/** Render the category breakdown UI. */
function renderCategoryBreakdown(breakdown) {
  if (!categoryList) return;
  categoryList.replaceChildren();

  if (breakdown.size === 0) {
    categoryList.hidden = true;
    return;
  }

  categoryList.hidden = false;
  // The list is emptied with replaceChildren(), so no raw markup assignment
  // is needed and nothing can be injected through a category name.
  categoryList.replaceChildren();

  for (const [category, entry] of Array.from(breakdown.entries()).sort(
    (a, b) => b.paise - a.paise
  )) {
    const item = document.createElement("div");
    item.className = "category-breakdown__item";

    const label = document.createElement("span");
    label.className = "category-breakdown__label";
    label.textContent = category;

    const paise = entry.paise;
    const value = formatCurrencyFromPaise(paise);
    const valueEl = document.createElement("span");
    valueEl.className = "category-breakdown__value";
    valueEl.textContent = value;

    // Income indicator (turquoise) or expense indicator (blue)
    const indicator = document.createElement("span");
    indicator.className = "category-breakdown__indicator";
    if (entry.type === "Income" || entry.type === "Mixed") {
      indicator.style.background = "#02EAC0";
    } else {
      indicator.style.background = "#007DE9";
    }

    item.append(label, indicator, valueEl);
    categoryList.appendChild(item);
  }
}

/** Render the transaction table. */
function renderTransactionTable(expenses) {
  if (!transactionTableBody) return;
  transactionTableBody.replaceChildren();

  if (expenses.length === 0) {
    if (emptyTransactions) {
      emptyTransactions.hidden = false;
    }
    if (transactionTable) {
      transactionTable.classList.add("is-empty");
    }
    return;
  }

  if (emptyTransactions) {
    emptyTransactions.hidden = true;
  }
  if (transactionTable) {
    transactionTable.classList.remove("is-empty");
  }

  expenses.forEach((expense) => {
    const row = document.createElement("tr");

    const dateCell = document.createElement("td");
    dateCell.className = "transaction-cell";
    dateCell.dataset.label = "Date";
    dateCell.textContent = expense.date
      ? new Date(expense.date).toLocaleDateString(undefined, {
          month: "short",
          day: "numeric",
        })
      : "-";

    const descCell = document.createElement("td");
    descCell.className = "transaction-cell";
    descCell.dataset.label = "Description";
    descCell.textContent = expense.description || "-";

    const catCell = document.createElement("td");
    catCell.className = "transaction-cell category-cell";
    catCell.dataset.label = "Category";
    catCell.textContent = expense.category || "-";

    const typeCell = document.createElement("td");
    typeCell.className = "transaction-cell";
    typeCell.dataset.label = "Type";
    const typeBadge = document.createElement("span");
    typeBadge.className = `badge badge--${
      expense.type === "Income" ? "income" : "expense"
    }`;
    typeBadge.textContent = expense.type === "Income" ? "Income" : "Expense";
    typeCell.appendChild(typeBadge);

    const amountCell = document.createElement("td");
    amountCell.className = "transaction-cell amount";
    amountCell.dataset.label = "Amount";
    amountCell.textContent = formatCurrencyFromPaise(toPaise(expense.amount));

    row.append(dateCell, descCell, catCell, typeCell, amountCell);
    transactionTableBody.appendChild(row);
  });
}

/** Load expenses for report viewing with filtering. */
function loadReportExpenses(tab) {
  // Show loading state
  if (reportCards) reportCards.hidden = true;
  if (categoryBreakdown) categoryBreakdown.hidden = true;
  if (transactionTable) transactionTable.hidden = true;

  // Default date range based on tab
  const now = new Date();
  let startDate, endDate;

  switch (tab) {
    case "daily":
      // Today
      startDate = now.toISOString().split("T")[0];
      endDate = now.toISOString().split("T")[0];
      break;
    case "weekly":
      // Monday of current week to Sunday
      const day = now.getDay(); // 0 = Sunday, 1 = Monday, etc.
      const monday = new Date(now);
      monday.setDate(now.getDate() - (day - 1 || 7)); // Adjust to Monday
      const sunday = new Date(monday);
      sunday.setDate(monday.getDate() + 6);
      startDate = monday.toISOString().split("T")[0];
      endDate = sunday.toISOString().split("T")[0];
      break;
    case "monthly":
      // Current month
      startDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
      const lastDay = new Date(
        now.getFullYear(),
        now.getMonth() + 1,
        0
      ).getDate();
      endDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
        lastDay
      ).padStart(2, "0")}`;
      break;
  }

  // Fetch the complete expense set for the report view. The table endpoint
  // is paginated, so the reports panel uses its own dedicated endpoint.
  fetch(EXPENSE_REPORT_ENDPOINT, {
    method: "GET",
    headers: {
      "Content-Type": "application/json",
    },
  })
    .then((response) => {
      if (response.status === 401) {
        handleSessionExpired();
        return;
      }
      if (!response.ok) {
        throw new Error("Failed to load expenses");
      }
      return response.json();
    })
    .then((data) => {
      const allExpenses = data.expenses || [];

      // Filter expenses based on selected tab/period
      const filtered = filterExpensesByPeriod(allExpenses, tab);

      // Calculate totals
      const totals = calculateReportTotals(filtered);

      // Update cards
      if (totalIncomeEl) totalIncomeEl.textContent = totals.totalIncome;
      if (totalExpensesEl) totalExpensesEl.textContent = totals.totalExpenses;
      if (netBalanceEl) netBalanceEl.textContent = totals.netBalance;

      // Update income note
      if (incomeNote) {
        if (totals.totalIncomePaise > 0) {
          incomeNote.hidden = false;
          incomeNote.textContent = "Income records recorded";
        } else {
          incomeNote.hidden = true;
        }
      }

      // Render category breakdown
      const breakdown = generateCategoryBreakdown(filtered);
      renderCategoryBreakdown(breakdown);

      // Render transaction table
      renderTransactionTable(filtered);

      // Show reports section
      if (reportCards) reportCards.hidden = false;
      if (categoryBreakdown) categoryBreakdown.hidden = false;
      if (transactionTable) transactionTable.hidden = false;

      // Update active tab
      updateReportTabs(tab);
    })
    .catch((error) => {
      console.error("Error loading report expenses:", error);
      setStatus("Unable to load report data. Please try again.", "error");
    });
}

/** Filter expenses by the selected period. */
function filterExpensesByPeriod(expenses, tab) {
  const now = new Date();
  const today = now.toISOString().split("T")[0];

  return expenses.filter((expense) => {
    const expenseDate = expense.date ? new Date(expense.date).toISOString().split("T")[0] : null;
    if (!expenseDate) return false;

    switch (tab) {
      case "daily":
        return expenseDate === today;

      case "weekly": {
        // Get the Monday of the expense's week
        const expDate = new Date(expenseDate);
        const expDay = expDate.getDay();
        const expMonday = new Date(expDate);
        expMonday.setDate(expDate.getDate() - (expDay - 1 || 7));
        const expSunday = new Date(expMonday);
        expSunday.setDate(expMonday.getDate() + 6);
        return (
          expDate >= expMonday && expDate <= expSunday
        );
      }

      case "monthly": {
        const expDate = new Date(expenseDate);
        const expMonth = `${expDate.getFullYear()}-${String(
          expDate.getMonth() + 1
        ).padStart(2, "0")}`;
        const expToday = `${now.getFullYear()}-${String(
          now.getMonth() + 1
        ).padStart(2, "0")}`;
        return expMonth === expToday;
      }

      default:
        return true;
    }
  });
}

/** Update the report tab buttons active state. */
function updateReportTabs(activeTab) {
  if (!reportTabs) return;
  const tabs = reportTabs.querySelectorAll(".report-tab");
  tabs.forEach((tab) => {
    tab.classList.toggle("is-active", tab.dataset.tab === activeTab);
  });
}

/** Handle period navigation buttons. */
function handlePeriodNavigation(direction) {
  const now = new Date();
  let targetTab = activeReportTab || "daily";

  // For now, just reload the same tab (future: implement actual date navigation)
  loadReportExpenses(activeReportTab || "daily");
}

/** Initialize report page UI. */
function initializeReportPage() {
  // Set up tab click handlers
  if (reportTabs) {
    const tabs = reportTabs.querySelectorAll(".report-tab");
    tabs.forEach((tab) => {
      tab.addEventListener("click", () => {
        const targetTab = tab.dataset.tab;
        activeReportTab = targetTab;
        loadReportExpenses(targetTab);
      });
    });
  }

  // Set up period navigation buttons
  if (prevPeriodBtn && nextPeriodBtn) {
    prevPeriodBtn.addEventListener("click", () => {
      // TODO: Implement previous period navigation
      handlePeriodNavigation("prev");
    });
    nextPeriodBtn.addEventListener("click", () => {
      // TODO: Implement next period navigation
      handlePeriodNavigation("next");
    });
  }

  if (downloadReportBtn) {
    downloadReportBtn.addEventListener("click", generateExpenseReport);
  }

  if (reportHistoryList) {
    reportHistoryList.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-report-id]");
      if (!button) return;
      downloadPreviousReport(button.dataset.reportId);
    });
  }

  // The default view. The data itself is fetched only when the reports panel
  // is actually shown, so the dashboard never downloads the complete expense
  // list just to render the paginated table.
  activeReportTab = "daily";
}

/** Replace the transaction table with the supplied expense list. */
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
}

/**
 * Builds the compact page-number layout. Small page counts are listed in
 * full; larger ones collapse the far ends into an ellipsis so the control
 * stays narrow on a phone.
 */
function buildPageTokens(active, last) {
  if (last <= 1) return [1];

  if (last <= 7) {
    return Array.from({ length: last }, (unused, index) => index + 1);
  }

  const tokens = [1];
  const start = Math.max(2, active - 1);
  const end = Math.min(last - 1, active + 1);

  if (start > 2) {
    tokens.push("ellipsis-start");
  }
  for (let page = start; page <= end; page += 1) {
    tokens.push(page);
  }
  if (end < last - 1) {
    tokens.push("ellipsis-end");
  }
  tokens.push(last);

  return tokens;
}

/** Renders the page-number buttons (and ellipses) for the current state. */
function renderPageNumbers() {
  if (!paginationPages) return;

  paginationPages.replaceChildren();

  for (const token of buildPageTokens(currentPage, totalPages)) {
    if (typeof token === "string") {
      const ellipsis = document.createElement("span");
      ellipsis.className = "pagination__ellipsis";
      ellipsis.textContent = "…";
      ellipsis.setAttribute("aria-hidden", "true");
      paginationPages.appendChild(ellipsis);
      continue;
    }

    const pageButton = document.createElement("button");
    pageButton.type = "button";
    pageButton.className = "pagination__page";
    pageButton.textContent = String(token);
    pageButton.dataset.page = String(token);
    pageButton.setAttribute("aria-label", `Page ${token}`);

    if (token === currentPage) {
      pageButton.classList.add("is-active");
      pageButton.setAttribute("aria-current", "page");
    }

    paginationPages.appendChild(pageButton);
  }
}

/**
 * Single place that decides whether a pagination control is disabled. The
 * boundary buttons follow the current page and every control is blocked while
 * a page request is in flight, so a rapid click can never queue two requests.
 */
function updatePaginationButtonStates() {
  const busy = paginationLoading;
  const onFirstPage = currentPage <= 1;
  const onLastPage = currentPage >= totalPages;

  if (paginationFirst) paginationFirst.disabled = busy || onFirstPage;
  if (paginationPrev) paginationPrev.disabled = busy || onFirstPage;
  if (paginationNext) paginationNext.disabled = busy || onLastPage;
  if (paginationLast) paginationLast.disabled = busy || onLastPage;

  if (paginationPages) {
    const pageButtons = paginationPages.querySelectorAll("button");
    pageButtons.forEach((button) => {
      button.disabled = busy;
    });
  }
}

/**
 * Returns the localStorage object, or null when storage is unavailable.
 *
 * Storage can be missing entirely (server-side rendering, tests) or blocked by
 * the browser (private mode, disabled cookies). The dashboard must keep
 * working in that case, so every access is guarded and the preference simply
 * falls back to the in-memory value.
 */
function getPreferenceStorage() {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

/** True when the value is one of the supported page sizes. */
function isSupportedPageSize(value) {
  return PAGE_SIZE_OPTIONS.includes(Number(value));
}

/**
 * Builds the storage key for the current account.
 *
 * A reliable authenticated user id is already available (it is read from
 * /api/me before the first expense request), so the preference is stored per
 * account. Without an id a neutral key is used instead.
 */
function pageSizeStorageKey() {
  if (currentUserId !== null && currentUserId !== undefined) {
    return `${PAGE_SIZE_STORAGE_KEY}.user.${currentUserId}`;
  }
  return `${PAGE_SIZE_STORAGE_KEY}.default`;
}

/**
 * Reads the saved page size.
 *
 * A missing, corrupted or unsupported value falls back to the default page
 * size instead of breaking the dashboard.
 */
function readSavedPageSize() {
  const storage = getPreferenceStorage();
  if (!storage) return rememberedPageSize || DEFAULT_PAGE_SIZE;

  let raw = null;
  try {
    raw = storage.getItem(pageSizeStorageKey());
  } catch {
    return rememberedPageSize || DEFAULT_PAGE_SIZE;
  }

  if (raw === null || raw === undefined) return DEFAULT_PAGE_SIZE;

  const parsed = Number(String(raw).trim());
  if (!Number.isInteger(parsed) || !isSupportedPageSize(parsed)) {
    return DEFAULT_PAGE_SIZE;
  }
  return parsed;
}

/**
 * Saves the page size.
 *
 * The in-memory mirror is always updated, so the preference survives even when
 * localStorage is unavailable or the write fails (for example a full quota).
 */
function savePageSize(size) {
  const next = Number(size);
  if (!Number.isInteger(next) || !isSupportedPageSize(next)) return false;

  currentPageSize = next;
  rememberedPageSize = next;

  const storage = getPreferenceStorage();
  if (!storage) return true;

  try {
    storage.setItem(pageSizeStorageKey(), String(next));
  } catch {
    // Storage is unavailable or full: the in-memory preference still applies.
  }
  return true;
}

/**
 * Restores the saved preference and syncs the dropdown.
 *
 * This runs before the first expense request so the very first page is
 * already requested with the user's chosen page size.
 */
function restorePageSizePreference() {
  const saved = readSavedPageSize();
  currentPageSize = saved;
  rememberedPageSize = saved;

  if (pageSizeSelect) {
    pageSizeSelect.value = String(saved);
    if (pageSizeSelect.value !== String(saved)) {
      // The dropdown does not offer this size -> keep the default.
      currentPageSize = DEFAULT_PAGE_SIZE;
      rememberedPageSize = DEFAULT_PAGE_SIZE;
      pageSizeSelect.value = String(DEFAULT_PAGE_SIZE);
    }
  }

  return currentPageSize;
}

/**
 * Handles a change of the "Expenses per page" dropdown.
 *
 * The preference is saved, the view returns to the first page and the table is
 * reloaded with the new limit. The existing request guard makes a rapid
 * sequence of changes safe: only the newest response is rendered.
 */
async function handlePageSizeChange() {
  if (!pageSizeSelect) return;

  const requested = Number(pageSizeSelect.value);
  if (!Number.isInteger(requested) || !isSupportedPageSize(requested)) {
    // An unsupported value never reaches the API: the last known good size is
    // restored in the dropdown.
    pageSizeSelect.value = String(currentPageSize);
    return;
  }

  savePageSize(requested);
  // Reset to the first page and reload with the new limit. The pagination
  // controls and the "Showing X-Y of Z" text are recalculated from the server
  // response.
  await loadExpenses(1);
}

/**
 * Renders the pagination footer from the metadata returned by the server.
 * Every value shown here comes from the response, never from local guessing.
 */
function renderPagination(meta) {
  currentPage = Number(meta.currentPage) || 1;
  totalPages = Math.max(1, Number(meta.totalPages) || 1);
  totalExpenses = Number(meta.totalExpenses) || 0;
  // The server is authoritative for the page size it actually used.
  const pageSize = Number(meta.pageSize) || currentPageSize || DEFAULT_PAGE_SIZE;
  currentPageSize = isSupportedPageSize(pageSize) ? pageSize : DEFAULT_PAGE_SIZE;

  const firstRow = totalExpenses === 0 ? 0 : (currentPage - 1) * currentPageSize + 1;
  const lastRow = Math.min(currentPage * currentPageSize, totalExpenses);

  if (paginationStatus) {
    paginationStatus.textContent =
      totalExpenses === 0
        ? "No expenses to show"
        : `Showing ${firstRow}–${lastRow} of ${totalExpenses} expenses`;
  }
  if (paginationTotalCount) {
    paginationTotalCount.textContent = String(totalExpenses);
  }
  if (pageSizeSelect && pageSizeSelect.value !== String(currentPageSize)) {
    pageSizeSelect.value = String(currentPageSize);
  }

  const onFirstPage = currentPage <= 1;
  const onLastPage = currentPage >= totalPages;

  if (paginationFirst) {
    paginationFirst.setAttribute(
      "aria-label",
      onFirstPage ? "First page (current page)" : "Go to first page"
    );
  }
  if (paginationPrev) {
    paginationPrev.setAttribute(
      "aria-label",
      onFirstPage ? "Previous page (current page)" : "Go to previous page"
    );
  }
  if (paginationNext) {
    paginationNext.setAttribute(
      "aria-label",
      onLastPage ? "Next page (current page)" : "Go to next page"
    );
  }
  if (paginationLast) {
    paginationLast.setAttribute(
      "aria-label",
      onLastPage ? "Last page (current page)" : "Go to last page"
    );
  }

  renderPageNumbers();
  updatePaginationButtonStates();

  if (pagination) {
    pagination.hidden = false;
  }
}

/** Shows or hides the loading indicator and blocks further page requests. */
function setPaginationLoading(isLoading) {
  paginationLoading = Boolean(isLoading);

  if (tableLoading) {
    tableLoading.hidden = !paginationLoading;
  }
  if (expenseTable) {
    expenseTable.setAttribute("aria-busy", paginationLoading ? "true" : "false");
  }
  if (paginationControls) {
    paginationControls.setAttribute(
      "aria-busy",
      paginationLoading ? "true" : "false"
    );
  }

  updatePaginationButtonStates();
}

/**
 * Loads one page of expenses from the server.
 *
 * Duplicate requests are prevented by aborting the in-flight request, and an
 * outdated response can never overwrite a newer one because only the request
 * with the highest sequence number is allowed to render.
 */
async function loadExpenses(page) {
  const requestedPage =
    Number.isSafeInteger(page) && page > 0 ? page : currentPage || 1;

  const requestId = (expenseRequestSequence += 1);

  if (expenseRequestController) {
    expenseRequestController.abort();
  }
  const controller =
    typeof AbortController === "function" ? new AbortController() : null;
  expenseRequestController = controller;

  setPaginationLoading(true);
  setStatus("Loading expenses…", "info");

  try {
    const response = await fetch(
      `${EXPENSE_GET_ENDPOINT}?page=${requestedPage}&limit=${currentPageSize}`,
      {
        method: "GET",
        headers: { "Content-Type": "application/json" },
        signal: controller ? controller.signal : undefined,
      }
    );

    if (response.status === 401) {
      handleSessionExpired();
      return;
    }

    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      if (requestId !== expenseRequestSequence) return;
      setStatus(
        data.message || "Failed to load expenses. Please try again.",
        "error"
      );
      return;
    }

    const data = await response.json();

    // A slower earlier request must never replace a newer page.
    if (requestId !== expenseRequestSequence) return;

    renderExpenseTable(data.expenses || []);
    renderSummary(data.summary);
    renderPagination({
      currentPage: data.currentPage,
      totalPages: data.totalPages,
      totalExpenses: data.totalExpenses,
      pageSize: data.pageSize || currentPageSize,
    });
    setStatus("");
  } catch (error) {
    if (error && error.name === "AbortError") return;
    if (requestId !== expenseRequestSequence) return;
    setStatus("Unable to reach the server. Please try again.", "error");
  } finally {
    if (requestId === expenseRequestSequence) {
      setPaginationLoading(false);
    }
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

function leaderboardInitials(name) {
  const parts = String(name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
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

  const maxTotal = rows.reduce(
    (maximum, entry) => Math.max(maximum, Number(entry.totalAmount) || 0),
    0
  );
  const medals = ["🥇", "🥈", "🥉"];

  rows.forEach((entry) => {
    const row = document.createElement("tr");
    row.className = "leaderboard-row";

    const isCurrentUser =
      currentUserId !== null && Number(entry.userId) === currentUserId;

    if (isCurrentUser) {
      row.classList.add("is-current-user");
    }

    const rank = Number(entry.rank) || 1;
    const rankCell = document.createElement("td");
    rankCell.className = "leaderboard-rank";

    const rankBadge = document.createElement("span");
    rankBadge.className = `rank-badge rank-${Math.min(Math.max(rank, 1), 4)}`;
    rankBadge.textContent =
      rank <= 3 ? `${medals[rank - 1]} ${rank}` : String(rank);
    rankCell.appendChild(rankBadge);

    const totalAmount = Number(entry.totalAmount) || 0;
    const percent =
      maxTotal > 0 ? Math.max(4, Math.round((totalAmount / maxTotal) * 100)) : 0;

    const nameCell = document.createElement("td");
    nameCell.className = "leaderboard-user";

    const userWrap = document.createElement("div");
    userWrap.className = "leaderboard-user__wrap";

    const avatar = document.createElement("span");
    avatar.className = "leaderboard-avatar";
    avatar.setAttribute("aria-hidden", "true");
    avatar.textContent = leaderboardInitials(entry.name);

    const userInfo = document.createElement("div");
    userInfo.className = "leaderboard-user__info";

    const name = document.createElement("span");
    name.className = "leaderboard-name";
    name.textContent = isCurrentUser
      ? `${entry.name} (you)`
      : String(entry.name || "");

    const progress = document.createElement("span");
    progress.className = "leaderboard-progress";
    progress.setAttribute("role", "progressbar");
    progress.setAttribute("aria-label", `${entry.name} spending share`);
    progress.setAttribute("aria-valuemin", "0");
    progress.setAttribute("aria-valuemax", String(maxTotal));
    progress.setAttribute("aria-valuenow", String(totalAmount));

    const bar = document.createElement("span");
    bar.className = "leaderboard-progress__bar";
    bar.dataset.percent = String(percent);
    if (bar.style) {
      bar.style.width = `${percent}%`;
    } else {
      bar.setAttribute("style", `width:${percent}%`);
    }
    progress.appendChild(bar);

    userInfo.append(name, progress);
    userWrap.append(avatar, userInfo);
    nameCell.appendChild(userWrap);

    const totalCell = document.createElement("td");
    totalCell.className = "leaderboard-total";
    totalCell.textContent = formatCurrencyFromPaise(toPaise(totalAmount));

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

  // If the user submits before the 600 ms debounce fires, await the same
  // suggestion instead of saving with an empty category.
  await ensureAiSuggestionBeforeSubmit();

  const amount = amountInput.value.trim();
  const description = descriptionInput.value.trim();
  const note = noteInput.value.trim();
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

  if (note.length > 255) {
    setFieldError("note", "Note must be at most 255 characters.");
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
      body: JSON.stringify({ amount, description, category, note }),
    });

    if (response.status === 403) {
      await fetchCsrfToken();
      response = await fetch(EXPENSE_ADD_ENDPOINT, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ amount, description, category, note }),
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

    // The body is consumed even though the refreshed page is the source of
    // truth for the new row.
    await response.json();
    // The server owns the pagination state. Reloading the first page after an
    // add both refreshes the metadata and puts the newest expense (sorted
    // newest first) on screen.
    form.reset();
    resetAiSuggestionState();
    recordAiCorrection(description, category);
    await loadExpenses(1);
    setStatus("Expense added successfully.", "success");
  } catch {
    setStatus("Unable to reach the server. Please try again.", "error");
  } finally {
    setFormBusy(false);
  }
}

function setDeleteButtonBusy(button, busy) {
  if (!button) return;

  button.disabled = busy;
  if (busy) {
    button.setAttribute("aria-busy", "true");
  } else if (typeof button.removeAttribute === "function") {
    button.removeAttribute("aria-busy");
  }
}

function invalidateSpendingInsights() {
  if (insightsSummary) {
    insightsSummary.textContent =
      "Expenses changed. Click Generate Insights to refresh.";
    insightsSummary.dataset.source = "";
  }
  if (insightsMetrics) {
    insightsMetrics.replaceChildren();
    insightsMetrics.hidden = true;
  }
  if (insightsSuggestions) {
    insightsSuggestions.replaceChildren();
    insightsSuggestions.hidden = true;
  }
  if (insightsSource) {
    insightsSource.textContent = "";
    insightsSource.dataset.source = "";
    insightsSource.hidden = true;
  }
}

async function handleDeleteExpense(expenseId, deleteButton) {
  if (!confirm("Are you sure you want to delete this expense?")) {
    return;
  }

  // A disabled button prevents accidental duplicate DELETE requests while the
  // first request is still in flight.
  setDeleteButtonBusy(deleteButton, true);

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
      // Keep the row and the displayed totals untouched on failure.
      const data = await response.json().catch(() => ({}));
      setStatus(
        data.message || "Unable to delete expense. Please try again.",
        "error"
      );
      return;
    }

    // The table and the pagination metadata are refreshed from the server so
    // the row count, the totals and the page position always agree. The
    // server clamps the page to the last valid one, which is what moves the
    // user back a page when the last row of the last page was deleted.
    await loadExpenses(currentPage);
    invalidateSpendingInsights();
    if (leaderboardPanel && !leaderboardPanel.hidden) {
      await fetchLeaderboard();
    }
    setStatus("Expense deleted successfully.", "success");
  } catch {
    setStatus("Unable to reach the server. Please try again.", "error");
  } finally {
    setDeleteButtonBusy(deleteButton, false);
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
  noteInput.value = expense.note || "";
  categorySelect.value = expense.category;

  clearFieldErrors();
  setStatus("");
  resetAiSuggestionState();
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
  resetAiSuggestionState();
  setStatus("Edit cancelled.", "info");
}

async function handleSaveEdit(event) {
  event.preventDefault();

  if (editingExpenseId === null || submitButton.disabled) {
    return;
  }

  const amount = amountInput.value.trim();
  const description = descriptionInput.value.trim();
  const note = noteInput.value.trim();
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

  if (note.length > 255) {
    setFieldError("note", "Note must be at most 255 characters.");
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
    const payload = JSON.stringify({ amount, description, category, note });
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

    // The body is consumed even though the refreshed page is the source of
    // truth for the updated row.
    await response.json();
    // The page position is preserved: only the current page is reloaded so
    // the user stays where they were while the row and the totals refresh.
    form.reset();
    clearFieldErrors();
    setEditMode(false);
    recordAiCorrection(description, category);
    resetAiSuggestionState();
    await loadExpenses(currentPage);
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

  if (descriptionInput) {
    descriptionInput.addEventListener("input", scheduleAiCategorySuggestion);
  }

  if (categorySelect) {
    categorySelect.addEventListener("change", () => {
      // A real user change wins over any in-flight AI response.
      manualCategorySelected = true;
      aiRequestGeneration += 1;
      if (activeAiRequest && activeAiRequest.controller) {
        activeAiRequest.controller.abort();
      }
      activeAiRequest = null;
      setAiAnalyzing(false);
      setAiSuggestedBadge(null);
    });
  }

  if (smartAddButton) {
    smartAddButton.addEventListener("click", handleSmartAddExpense);
  }

  if (reportsButton) {
    reportsButton.addEventListener("click", () => {
      if (reportsButton.getAttribute("aria-label") === "Reports premium feature locked") {
        setStatus("Reports are a premium feature. Upgrade to access.", "error");
        return;
      }
      reportsPanel.hidden = false;
      leaderboardPanel.hidden = true;
      reportsButton.hidden = true;
      leaderboardButton.hidden = true;
      // Load expenses for the default daily view
      loadReportExpenses("daily");
      loadReportHistory();
    });
  }

  if (smartExpenseInput) {
    smartExpenseInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        handleSmartAddExpense();
      }
    });
  }

  if (generateInsightsButton) {
    generateInsightsButton.addEventListener("click", handleGenerateInsights);
  }

  if (pageSizeSelect) {
    pageSizeSelect.addEventListener("change", handlePageSizeChange);
  }

  if (paginationControls) {
    paginationControls.addEventListener("click", (event) => {
      const button = event.target.closest("button");
      if (!button || button.disabled) return;

      // A numbered page button carries its target page in `data-page`.
      if (button.dataset.page) {
        const target = Number(button.dataset.page);
        if (Number.isSafeInteger(target) && target > 0) {
          loadExpenses(target);
        }
        return;
      }

      switch (button.dataset.pageAction) {
        case "first":
          loadExpenses(1);
          break;
        case "prev":
          loadExpenses(Math.max(1, currentPage - 1));
          break;
        case "next":
          loadExpenses(Math.min(totalPages, currentPage + 1));
          break;
        case "last":
          loadExpenses(totalPages);
          break;
        default:
          break;
      }
    });
  }

  initializeReportPage();

  if (cancelEditButton) {
    cancelEditButton.addEventListener("click", handleCancelEdit);
  }

  if (editModalClose) {
    editModalClose.addEventListener("click", handleCancelEdit);
  }

  if (editModalBackdrop) {
    editModalBackdrop.addEventListener("click", handleCancelEdit);
  }

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && editingExpenseId !== null) {
      handleCancelEdit();
    }
  });

  logoutButton.addEventListener("click", handleLogout);

  if (premiumButton) {
    premiumButton.addEventListener("click", handleBuyPremium);
  }

  if (leaderboardButton) {
    leaderboardButton.addEventListener("click", fetchLeaderboard);
  }

  await fetchCsrfToken();
  await fetchCurrentUser();
  // The saved "Expenses per page" preference is restored before the first
  // expense request, so the landing page already uses the chosen page size.
  restorePageSizePreference();
  await fetchPremiumStatus();
  await fetchAiProviderStatus();
  // The Premium Reports panel needs the complete dataset, so it is loaded
  // only when the panel is actually visible. The dashboard table stays
  // paginated and never downloads every expense.
  if (reportsPanel && !reportsPanel.hidden) {
    loadReportExpenses(activeReportTab || "daily");
  }
  // The first page is always the landing page.
  await loadExpenses(1);
}

if (typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", initializeExpensePage);
}

// Exported for source-based tests without a DOM.
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    ALLOWED_CATEGORIES,
    CASHFREE_JS_SDK_URL,
    DEFAULT_PAGE_SIZE,
    PAGE_SIZE_OPTIONS,
    PAGE_SIZE_STORAGE_KEY,
    formatCurrencyFromPaise,
    formatPremiumPrice,
    toPaise,
    renderExpense,
    renderExpenseTable,
    renderLeaderboard,
    renderSummary,
    buildPageTokens,
    isSupportedPageSize,
  };
}