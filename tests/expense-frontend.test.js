"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const publicDirectory = path.join(__dirname, "..", "public");
const expenseScript = fs.readFileSync(
  path.join(publicDirectory, "js", "expense.js"),
  "utf8"
);
const loginScript = fs.readFileSync(
  path.join(publicDirectory, "js", "login.js"),
  "utf8"
);
const expenseHtml = fs.readFileSync(
  path.join(__dirname, "..", "views", "expense.html"),
  "utf8"
);

const {
  ALLOWED_CATEGORIES,
  CASHFREE_JS_SDK_URL,
  formatCurrencyFromPaise,
  formatPremiumPrice,
  toPaise,
} = require("../public/js/expense");

test("expense form contains all required categories and controls", () => {
  const expected = [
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

  assert.deepEqual(ALLOWED_CATEGORIES, expected);
  for (const category of expected) {
    assert.match(expenseHtml, new RegExp(`value="${category}"`));
  }

  assert.match(expenseHtml, /id="expense-amount"/);
  assert.match(expenseHtml, /id="expense-description"/);
  assert.match(expenseHtml, /id="expense-category"/);
  assert.match(expenseHtml, /id="expense-submit"/);
  assert.match(expenseHtml, /id="logout-button"/);
  assert.match(expenseHtml, /id="expense-table"/);
});

test("monetary totals use integer paise instead of float accumulation", () => {
  assert.equal(toPaise("0.10") + toPaise("0.20"), 30);
  assert.equal(formatCurrencyFromPaise(30), "₹0.30");
  assert.match(expenseScript, /Integer paise/);
  assert.match(expenseScript, /Math\.round\(Number\(amount\) \* 100\)/);
});

test("expense script reloads the first page from the server after a successful add", () => {
  // The table is server-paginated, so a new expense is never spliced into a
  // local array. The client reloads page 1, which both refreshes the
  // pagination metadata and shows the newest expense.
  assert.match(expenseScript, /await loadExpenses\(1\)/);
  assert.doesNotMatch(expenseScript, /renderExpenseTable\(\[data\.expense, \.\.\.expenses\]\)/);
  assert.doesNotMatch(expenseScript, /const existing = \[\]/);
});

test("expense requests rely on the JWT cookie and never send userId", () => {
  assert.match(expenseScript, /body: JSON\.stringify\(\{ amount, description, category \}\)/);
  assert.doesNotMatch(expenseScript, /body:\s*JSON\.stringify\([^}]*userId/);
  assert.match(expenseScript, /X-CSRF-Token/);
  assert.match(expenseScript, /\/expense\/add-expense/);
  assert.match(expenseScript, /\/expense\/get-expenses/);
  assert.match(expenseScript, /\/expense\/delete-expense\//);
});

test("expense descriptions are rendered with safe textContent DOM APIs", () => {
  assert.match(expenseScript, /descCell\.textContent = expense\.description/);
  assert.match(expenseScript, /catCell\.textContent = expense\.category/);
  assert.match(expenseScript, /replaceChildren\(\)/);
  assert.doesNotMatch(expenseScript, /innerHTML/);
  assert.doesNotMatch(expenseScript, /insertAdjacentHTML/);
});

test("client code does not store auth tokens or expense data in the browser", () => {
  // The only thing the dashboard persists is the display preference for the
  // page size. No JWT, CSRF token, password or expense payload is ever
  // written to web storage.
  assert.doesNotMatch(expenseScript, /sessionStorage/);
  assert.doesNotMatch(expenseScript, /localStorage\.(setItem|getItem)\([^)]*(token|csrf|password|expense)/i);
  assert.doesNotMatch(loginScript, /localStorage|sessionStorage/);
});

test("successful login redirects to the protected expense dashboard", () => {
  assert.match(loginScript, /window\.location\.href = "\/expense\/dashboard"/);
});

test("dashboard exposes loading, empty, error and summary states", () => {
  assert.match(expenseScript, /Loading expenses/);
  assert.match(expenseHtml, /id="empty-state"/);
  assert.match(expenseScript, /handleSessionExpired/);
  assert.match(expenseHtml, /id="total-amount"/);
  assert.match(expenseHtml, /id="transaction-count"/);
  assert.match(expenseHtml, /id="user-name"/);
});

test("dashboard exposes a complete pagination control", () => {
  for (const id of [
    "pagination",
    "pagination-status",
    "pagination-total-count",
    "pagination-controls",
    "pagination-pages",
    "pagination-first",
    "pagination-prev",
    "pagination-next",
    "pagination-last",
  ]) {
    assert.match(expenseHtml, new RegExp(`id="${id}"`));
  }

  // The boundary buttons and the numbered pages are driven by the server
  // metadata, and the active page is highlighted.
  assert.match(expenseScript, /renderPagination/);
  assert.match(expenseScript, /buildPageTokens/);
  assert.match(expenseScript, /aria-current/, "active page is marked");
  assert.match(expenseScript, /Showing \$\{firstRow\}–\$\{lastRow\} of \$\{totalExpenses\} expenses/);
  assert.match(expenseScript, /paginationFirst\.disabled = busy \|\| onFirstPage/);
  assert.match(expenseScript, /paginationNext\.disabled = busy \|\| onLastPage/);
});

test("page requests are guarded against duplicates and stale responses", () => {
  assert.match(expenseScript, /AbortController/);
  assert.match(expenseScript, /expenseRequestSequence/);
  assert.match(expenseScript, /if \(requestId !== expenseRequestSequence\) return;/);
});

test("the page request asks the server for one page of the selected size", () => {
  // The page size is user-selectable, but only from the supported set.
  assert.match(expenseScript, /const DEFAULT_PAGE_SIZE = 10;/);
  assert.match(expenseScript, /const PAGE_SIZE_OPTIONS = \[5, 8, 10, 20, 30, 40, 50\];/);
  assert.match(expenseScript, /EXPENSE_GET_ENDPOINT\}\?page=\$\{requestedPage\}&limit=\$\{currentPageSize\}/);
  // The reports view uses its own full-dataset endpoint.
  assert.match(expenseScript, /const EXPENSE_REPORT_ENDPOINT = "\/expense\/report-expenses"/);
});

test("the page size is selectable, persisted and restored before the first request", () => {
  // The dropdown offers exactly the supported page sizes.
  assert.match(expenseHtml, /id="page-size-select"/);
  assert.match(expenseHtml, /Expenses per page/);
  for (const size of [5, 8, 10, 20, 30, 40, 50]) {
    assert.match(expenseHtml, new RegExp(`<option value="${size}"`));
  }

  // The preference is stored per account, guarded against an unavailable
  // storage, and restored before the first expense request.
  assert.match(expenseScript, /PAGE_SIZE_STORAGE_KEY/);
  assert.match(expenseScript, /pageSizeStorageKey/);
  assert.match(expenseScript, /currentUserId/);
  assert.match(expenseScript, /getPreferenceStorage/);
  assert.match(expenseScript, /restorePageSizePreference\(\);[\s\S]*?await loadExpenses\(1\)/);

  // Changing the size saves it, resets to page 1 and reloads the table.
  assert.match(expenseScript, /pageSizeSelect\.addEventListener\("change", handlePageSizeChange\)/);
  assert.match(expenseScript, /savePageSize\(requested\);[\s\S]*?await loadExpenses\(1\)/);

  // The showing-range text is calculated with the page size the server used.
  assert.match(expenseScript, /const firstRow = totalExpenses === 0 \? 0 : \(currentPage - 1\) \* currentPageSize \+ 1;/);
  assert.match(expenseScript, /const lastRow = Math\.min\(currentPage \* currentPageSize, totalExpenses\)/);
});

test("premium purchase UI uses the server price and Cashfree sandbox SDK", () => {
  assert.equal(
    CASHFREE_JS_SDK_URL,
    "https://sdk.cashfree.com/js/v3/cashfree.js"
  );
  assert.equal(
    formatPremiumPrice({ amount: "499.00", currency: "INR" }),
    "₹499.00"
  );
  assert.equal(
    formatPremiumPrice({ amount: "12.5", currency: "USD" }),
    "USD 12.50"
  );
  assert.equal(formatPremiumPrice(null), "");

  assert.match(expenseHtml, /id="premium-button"/);
  assert.match(expenseHtml, /id="premium-price"/);
  assert.match(expenseHtml, /id="premium-badge"/);
  assert.match(expenseHtml, /id="premium-status"/);
  assert.match(expenseHtml, /Buy Premium Membership/);
  assert.match(expenseHtml, /id="premium-button"[^>]*hidden/);
  assert.match(expenseHtml, /id="premium-badge"[^>]*hidden/);

  assert.match(expenseScript, /fetchPremiumStatus/);
  assert.match(expenseScript, /data\.price/);
  assert.match(expenseScript, /premiumButton\.hidden = !canPurchase/);
  assert.match(expenseScript, /mode: "sandbox"/);
  assert.doesNotMatch(expenseScript, /mode:\s*"production"/);
  assert.doesNotMatch(expenseScript, /499/);
});

test("premium checkout verifies with the backend before showing final states", () => {
  assert.match(expenseScript, /paymentSessionId: order\.paymentSessionId/);
  assert.match(expenseScript, /redirectTarget: "_modal"/);
  assert.match(expenseScript, /await verifyPremiumOrder\(order\.id\)/);
  assert.match(expenseScript, /"Transaction successful"/);
  assert.match(expenseScript, /"TRANSACTION FAILED"/);
  assert.match(expenseScript, /Payment is still processing/);
  assert.match(expenseScript, /await fetchPremiumStatus\(\)/);

  // The Cashfree browser result is never treated as proof of payment.
  assert.doesNotMatch(expenseScript, /result\.paymentDetails/);
  assert.doesNotMatch(expenseScript, /paymentDetails\s*&&/);
});
