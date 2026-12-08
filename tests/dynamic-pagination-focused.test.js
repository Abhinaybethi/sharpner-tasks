"use strict";

// Exactly five focused tests for the dynamic expense pagination assignment.
//
// They drive a real headless Chrome against the isolated test database and
// check the real HTTP traffic, so the assertions are about the behaviour the
// user actually gets:
//
//   1. the default page size shows at most 10 expenses,
//   2. selecting 5, 20 and 40 changes the API limit, the rows and the pages,
//   3. a browser refresh restores the saved preference,
//   4. invalid preferences and invalid API limits are handled safely,
//   5. changing the size from the last page, deleting and navigating keep the
//      financial totals correct and produce no console errors.
//
// No personal account or production data is touched: every user is a throwaway
// account created inside `expense_tracker_test`.
require("dotenv").config();
process.env.NODE_ENV = "test";
process.env.TEST_DB_NAME = process.env.TEST_DB_NAME || "expense_tracker_test";

if (process.env.TEST_DB_NAME === process.env.DB_NAME) {
  throw new Error(
    "TEST_DB_NAME must not be the same as DB_NAME. Configure a separate test database."
  );
}

process.env.DB_HOST = process.env.TEST_DB_HOST || "127.0.0.1";
process.env.DB_PORT = process.env.TEST_DB_PORT || "3306";
process.env.DB_NAME = process.env.TEST_DB_NAME;
process.env.DB_USER = process.env.TEST_DB_USER || "expense_test";
process.env.DB_PASSWORD = process.env.TEST_DB_PASSWORD || "";
process.env.JWT_SECRET =
  process.env.TEST_JWT_SECRET ||
  "test_only_jwt_secret_at_least_32_characters_long";
process.env.JWT_EXPIRES_IN = "1h";
process.env.AUTH_RATE_LIMIT_MAX = "10000";
process.env.AI_RATE_LIMIT_MAX = "10000";
process.env.CASHFREE_ENVIRONMENT = "SANDBOX";
process.env.CASHFREE_CLIENT_ID = "test_cashfree_client_id";
process.env.CASHFREE_CLIENT_SECRET = "test_cashfree_client_secret";
process.env.CASHFREE_CUSTOMER_PHONE = "9999999999";
process.env.PREMIUM_PRICE = "499.00";
process.env.PREMIUM_CURRENCY = "INR";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const mysql = require("mysql2/promise");

const app = require("../app");
const { sequelize, initializeDatabase } = require("../config/database");
const Expense = require("../models/expense");
const User = require("../models/user");

const TEST_DB_NAME = process.env.DB_NAME;
const baseUrl = { value: "" };
const runId = Date.now();
let server;
let emailCounter = 0;
let chrome;
let db;

const PAGE_SIZES = [5, 8, 10, 20, 30, 40, 50];
const DEFAULT_PAGE_SIZE = 10;
const EXPENSE_COUNT = 25;

async function ensureTestDatabase() {
  if (!/^[A-Za-z0-9_]+$/.test(TEST_DB_NAME)) {
    throw new Error("TEST_DB_NAME may only contain letters, numbers and underscores.");
  }

  const connectionOptions = {
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    allowPublicKeyRetrieval: true,
  };

  try {
    const existing = await mysql.createConnection({ ...connectionOptions, database: TEST_DB_NAME });
    await existing.query("SELECT 1");
    await existing.end();
    return;
  } catch (error) {
    if (error.code !== "ER_BAD_DB_ERROR") throw error;
  }

  const admin = await mysql.createConnection(connectionOptions);
  try {
    await admin.query(
      `CREATE DATABASE IF NOT EXISTS \`${TEST_DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
  } finally {
    await admin.end();
  }
}

function createCookieJar() {
  const cookies = new Map();

  return {
    cookies,
    async fetchWithCookies(url, options = {}) {
      const cookieHeader = [...cookies.entries()]
        .map(([name, value]) => `${name}=${value}`)
        .join("; ");
      const headers = { ...(options.headers || {}) };
      if (!headers.Cookie && cookieHeader) headers.Cookie = cookieHeader;

      const response = await fetch(url, { ...options, headers });
      const setCookieHeaders =
        typeof response.headers.getSetCookie === "function"
          ? response.headers.getSetCookie()
          : [];

      for (const cookieHeaderValue of setCookieHeaders) {
        const pair = cookieHeaderValue.split(";")[0];
        const index = pair.indexOf("=");
        if (index > 0) cookies.set(pair.slice(0, index), pair.slice(index + 1));
      }

      return response;
    },
  };
}

function makeEmail(prefix) {
  emailCounter += 1;
  return `${prefix}.${runId}.${emailCounter}@example.com`;
}

async function getCsrfToken(jar) {
  const response = await jar.fetchWithCookies(`${baseUrl.value}/api/csrf-token`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(body.csrfToken);
  return body.csrfToken;
}

async function addExpense(jar, body) {
  const csrfToken = await getCsrfToken(jar);
  return jar.fetchWithCookies(`${baseUrl.value}/expense/add-expense`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-CSRF-Token": csrfToken,
    },
    body: JSON.stringify(body),
  });
}

/**
 * Creates a throwaway account with a known set of expenses.
 * Amounts are `base + index`, so the expected total is known exactly.
 */
async function createSeededUser(prefix, baseAmount, options = {}) {
  const jar = createCookieJar();
  const email = makeEmail(prefix);
  const password = "DynamicPagination!2026";

  const signupResponse = await jar.fetchWithCookies(`${baseUrl.value}/user/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: `Dynamic ${prefix}`, email, password }),
  });
  assert.equal(signupResponse.status, 201);

  const loginResponse = await jar.fetchWithCookies(`${baseUrl.value}/user/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(loginResponse.status, 200);

  const categories = ["Food", "Travel", "Utilities", "Shopping", "Healthcare"];
  for (let index = 0; index < EXPENSE_COUNT; index += 1) {
    const response = await addExpense(jar, {
      amount: (baseAmount + index).toFixed(2),
      description: `Dynamic pagination expense ${String(index + 1).padStart(3, "0")}`,
      category: categories[index % categories.length],
    });
    assert.equal(response.status, 201);
  }

  const user = await User.findOne({ where: { email } });
  assert.ok(user, "The seeded QA user was not created.");

  if (options.premium) {
    await User.update({ isPremium: true }, { where: { id: user.id } });
  }

  const expectedTotal = (
    (baseAmount * 2 + EXPENSE_COUNT - 1) * EXPENSE_COUNT
  ) / 2;

  return { jar, email, password, user, expectedTotal };
}

function chromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);

  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

async function waitForFile(filePath, timeoutMs = 15000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (fs.existsSync(filePath)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${filePath}`);
}

class CdpClient {
  constructor(webSocket) {
    this.socket = webSocket;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    // Every request URL and every console message is recorded so the tests can
    // assert on the real traffic and on the absence of console errors.
    this.requestUrls = [];
    this.consoleErrors = [];
    this.exceptions = [];

    webSocket.addEventListener("message", (event) => {
      const message = JSON.parse(typeof event.data === "string" ? event.data : String(event.data));

      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
        return;
      }

      if (!message.method) return;

      if (message.method === "Network.requestWillBeSent") {
        this.requestUrls.push(message.params.request.url);
      }
      if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
        this.consoleErrors.push(
          message.params.args
            .map((arg) => (arg.value === undefined ? arg.description || "" : String(arg.value)))
            .join(" ")
        );
      }
      if (message.method === "Runtime.exceptionThrown") {
        this.exceptions.push(
          message.params.exceptionDetails.exception?.description ||
            message.params.exceptionDetails.text ||
            "unknown exception"
        );
      }

      const handlers = this.listeners.get(message.method);
      if (handlers) {
        for (const handler of handlers) handler(message.params);
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, handler) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(handler);
  }

  /** Resolves with the parameters of the next occurrence of an event. */
  once(method, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const handler = (params) => {
        clearTimeout(timer);
        const handlers = this.listeners.get(method);
        if (handlers) handlers.delete(handler);
        resolve(params);
      };
      const timer = setTimeout(() => {
        const handlers = this.listeners.get(method);
        if (handlers) handlers.delete(handler);
        reject(new Error(`Timed out waiting for ${method}`));
      }, timeoutMs);
      this.on(method, handler);
    });
  }

  async evaluate(expression, awaitPromise = true) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.exception?.description ||
          result.exceptionDetails.text ||
          "Browser evaluation failed."
      );
    }
    return result.result ? result.result.value : undefined;
  }
}

async function launchBrowser() {
  const executable = chromeExecutable();
  assert.ok(executable, "A Chrome or Edge executable is required for the browser tests.");

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "expense-dynamic-page-"));
  const child = spawn(
    executable,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    { stdio: "ignore" }
  );

  const portFile = path.join(userDataDir, "DevToolsActivePort");
  await waitForFile(portFile);
  const [port] = fs.readFileSync(portFile, "utf8").split(/\r?\n/);
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) =>
    response.json()
  );
  const target = targets.find((entry) => entry.type === "page");
  assert.ok(target && target.webSocketDebuggerUrl, "Chrome page target was not available.");

  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });

  const client = new CdpClient(socket);
  await client.send("Page.enable");
  await client.send("Runtime.enable");
  await client.send("Network.enable");

  // Native confirm() dialogs are accepted automatically so a delete never
  // blocks the run.
  client.on("Page.javascriptDialogOpening", async (params) => {
    await client.send("Page.handleJavaScriptDialog", { accept: true });
  });

  return { child, client, socket, userDataDir };
}

async function waitForBrowser(client, expression, timeoutMs = 30000) {
  const startedAt = Date.now();
  let last;
  while (Date.now() - startedAt < timeoutMs) {
    last = await client.evaluate(expression).catch(() => null);
    if (last) return last;
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error(`Timed out waiting for browser condition: ${expression} (last=${last})`);
}

/**
 * Navigates to a URL and waits until the new document finished loading.
 *
 * The load event makes sure the checks below run against the new document and
 * not against the page that was open before the navigation.
 */
async function navigateTo(client, url) {
  const loaded = client.once("Page.loadEventFired", 30000);
  await client.send("Page.navigate", { url });
  await loaded;
  await waitForBrowser(client, "document.readyState === 'complete'");
}

/**
 * Waits until the dashboard has sent its expense request and rendered the
 * rows of that page. `expectedLimit` may be null to accept any limit.
 */
async function waitForDashboardReady(client, expectedLimit, timeoutMs = 30000) {
  const startedAt = Date.now();
  let seen = [];
  while (Date.now() - startedAt < timeoutMs) {
    seen = expenseRequests(client).map((request) => request.limit);
    const matched =
      expectedLimit === null || expectedLimit === undefined
        ? seen.length > 0
        : seen.includes(expectedLimit);
    if (matched) {
      const rows = await client
        .evaluate("document.querySelectorAll('#expense-table-body tr').length")
        .catch(() => 0);
      if (rows > 0) return;
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error(
    `Timed out waiting for the dashboard to render (limit=${expectedLimit}). Seen limits: ${JSON.stringify(
      seen
    )}`
  );
}

/** Logs in through the real login page and opens the dashboard. */
async function loginInBrowser(email, password) {
  const { client } = chrome;
  await client.send("Network.clearBrowserCookies");
  await navigateTo(client, `${baseUrl.value}/login`);

  const loginStatus = await client.evaluate(`(async () => {
    const response = await fetch("/user/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(${JSON.stringify({ email, password })})
    });
    return response.status;
  })()`);
  assert.equal(loginStatus, 200);

  // Only the requests sent from now on are relevant for the assertions.
  client.requestUrls.length = 0;
  await navigateTo(client, `${baseUrl.value}/expense/dashboard`);
  await waitForBrowser(client, "Boolean(document.getElementById('expense-form'))");
  await waitForDashboardReady(client, null);
  return client;
}

/** All `/expense/get-expenses` requests seen so far, as { url, limit }. */
function expenseRequests(client) {
  return client.requestUrls
    .filter((url) => url.includes("/expense/get-expenses"))
    .map((url) => ({ url, limit: Number(new URL(url).searchParams.get("limit")) }));
}

/**
 * Waits for a *new* expense request with the given limit. `cursor` is the
 * index of the first request that may still be considered.
 */
async function waitForExpenseRequest(client, limit, cursor, timeoutMs = 25000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const requests = expenseRequests(client).slice(cursor);
    const match = requests.find((request) => request.limit === limit);
    if (match) return match;
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error(
    `Timed out waiting for an expense request with limit=${limit}. Seen: ${JSON.stringify(
      expenseRequests(client).map((request) => request.limit)
    )}`
  );
}

/** The visible state of the paginated table. */
const READ_PAGE_STATE = `(() => {
  const q = (id) => document.getElementById(id);
  const active = [...document.querySelectorAll('#pagination-pages button')]
    .find((button) => button.classList.contains('is-active'));
  return JSON.stringify({
    selectValue: q('page-size-select') ? q('page-size-select').value : null,
    status: q('pagination-status') ? q('pagination-status').textContent.trim() : null,
    totalCount: q('pagination-total-count') ? q('pagination-total-count').textContent : null,
    rows: document.querySelectorAll('#expense-table-body tr').length,
    pageButtons: document.querySelectorAll('#pagination-pages button').length,
    activePage: active ? active.textContent : null,
    firstDisabled: q('pagination-first') ? q('pagination-first').disabled : null,
    prevDisabled: q('pagination-prev') ? q('pagination-prev').disabled : null,
    nextDisabled: q('pagination-next') ? q('pagination-next').disabled : null,
    lastDisabled: q('pagination-last') ? q('pagination-last').disabled : null,
    totalAmount: q('total-amount') ? q('total-amount').textContent : null,
    transactionCount: q('transaction-count') ? q('transaction-count').textContent : null,
    averageAmount: q('average-amount') ? q('average-amount').textContent : null,
    topCategory: q('top-category') ? q('top-category').textContent : null,
    emptyHidden: q('empty-state') ? q('empty-state').hidden : null
  });
})()`;

async function readPageState(client) {
  return JSON.parse(await client.evaluate(READ_PAGE_STATE));
}

/**
 * Changes the dropdown and waits for the request it triggers *and* for the
 * new page to be rendered.
 *
 * The status line is the reliable signal: it is derived from the page size
 * the server actually used, so it changes whenever the new page is on screen.
 */
async function selectPageSize(client, limit) {
  const cursor = expenseRequests(client).length;
  const before = await readPageState(client);
  const total = Number(before.totalCount || 0);
  const expectedRows = Math.min(limit, total);
  const expectedStatus =
    total === 0 ? "No expenses to show" : `Showing 1–${expectedRows} of ${total} expenses`;

  await client.evaluate(`(() => {
    const select = document.getElementById('page-size-select');
    select.value = ${JSON.stringify(String(limit))};
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await waitForExpenseRequest(client, limit, cursor);
  await waitForBrowser(
    client,
    `document.getElementById('pagination-status').textContent.trim() === ${JSON.stringify(
      expectedStatus
    )}`
  );
  return readPageState(client);
}

/** The database truth for a user: row count and the exact amount sum. */
async function databaseTruth(userId) {
  const [rows] = await db.query(
    `SELECT COUNT(*) AS row_count, CAST(COALESCE(SUM(amount), 0) AS DECIMAL(18,2)) AS total
       FROM expenses WHERE user_id = ?`,
    [userId]
  );
  return { rows: Number(rows[0].row_count), total: String(rows[0].total) };
}

/** The server-side aggregates that must not depend on the page size. */
async function serverAggregates(client) {
  return JSON.parse(
    await client.evaluate(`(async () => {
      const insightsResponse = await fetch('/ai/insights', {
        headers: { 'Content-Type': 'application/json' }
      });
      const insights = await insightsResponse.json().catch(() => ({}));
      const leaderboardResponse = await fetch('/api/premium/leaderboard', {
        headers: { 'Content-Type': 'application/json' }
      });
      const leaderboard = await leaderboardResponse.json().catch(() => ({}));
      return JSON.stringify({
        insightsStatus: insightsResponse.status,
        totalExpenses: insights.metrics ? insights.metrics.totalExpenses : null,
        transactionCount: insights.metrics ? insights.metrics.transactionCount : null,
        categoryBreakdown: insights.metrics ? insights.metrics.categoryBreakdown : null,
        leaderboardStatus: leaderboardResponse.status,
        leaderboard: leaderboard.leaderboard || []
      });
    })()`)
  );
}

let primary;
let secondary;

before(async () => {
  await ensureTestDatabase();
  await initializeDatabase();

  db = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: TEST_DB_NAME,
    allowPublicKeyRetrieval: true,
  });

  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl.value = `http://127.0.0.1:${server.address().port}`;

  chrome = await launchBrowser();

  // 25 expenses of 100.00 .. 124.00 -> exactly 2800.00
  primary = await createSeededUser("dyn-page", 100);
  // 25 expenses of 200.00 .. 224.00 -> exactly 5300.00. Premium, so the
  // leaderboard can be checked as well.
  secondary = await createSeededUser("dyn-page-del", 200, { premium: true });
});

after(async () => {
  if (chrome) {
    chrome.child.kill();
    // Closing the DevTools socket releases the event loop handle.
    try {
      chrome.socket.close();
    } catch {
      // already closed
    }
    // Chrome needs a moment to release its profile directory on Windows.
    await new Promise((resolve) => setTimeout(resolve, 300));
    try {
      fs.rmSync(chrome.userDataDir, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      // A leftover temporary profile is harmless.
    }
  }
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  if (db) await db.end();
  await sequelize.close();
});

test("Test 1: the default page size requests and displays at most 10 expenses", async () => {
  const { client } = chrome;
  await loginInBrowser(primary.email, primary.password);

  const requests = expenseRequests(client);
  assert.ok(requests.length > 0, "The dashboard did not request any expenses.");
  assert.equal(
    requests[0].limit,
    DEFAULT_PAGE_SIZE,
    "The first expense request must use the default page size."
  );

  const state = await readPageState(client);
  assert.equal(state.selectValue, "10");
  assert.equal(state.rows, 10);
  assert.equal(state.status, "Showing 1–10 of 25 expenses");
  assert.equal(state.totalCount, "25");
  assert.equal(state.pageButtons, 3, "25 expenses over 10 rows are 3 pages.");
  assert.equal(state.activePage, "1");
  assert.equal(state.firstDisabled, true);
  assert.equal(state.prevDisabled, true);
  assert.equal(state.nextDisabled, false);

  // The financial summary always covers every expense, not the ten rows.
  const truth = await databaseTruth(primary.user.id);
  assert.equal(truth.rows, EXPENSE_COUNT);
  assert.equal(truth.total, "2800.00");
  assert.equal(state.transactionCount, "25");
  assert.equal(state.totalAmount, "₹2800.00");
});

test("Test 2: selecting 5, 20 and 40 changes the API limit, the rows and the page count", async () => {
  const { client } = chrome;

  const atFive = await selectPageSize(client, 5);
  assert.equal(atFive.selectValue, "5");
  assert.equal(atFive.rows, 5);
  assert.equal(atFive.status, "Showing 1–5 of 25 expenses");
  assert.equal(atFive.pageButtons, 5, "25 expenses over 5 rows are 5 pages.");
  assert.equal(atFive.activePage, "1");

  const atTwenty = await selectPageSize(client, 20);
  assert.equal(atTwenty.selectValue, "20");
  assert.equal(atTwenty.rows, 20);
  assert.equal(atTwenty.status, "Showing 1–20 of 25 expenses");
  assert.equal(atTwenty.pageButtons, 2, "25 expenses over 20 rows are 2 pages.");
  assert.equal(atTwenty.activePage, "1");

  // A page size larger than the dataset shows every row on a single page.
  const atForty = await selectPageSize(client, 40);
  assert.equal(atForty.selectValue, "40");
  assert.equal(atForty.rows, 25);
  assert.equal(atForty.status, "Showing 1–25 of 25 expenses");
  assert.equal(atForty.pageButtons, 1);
  assert.equal(atForty.activePage, "1");
  assert.equal(atForty.nextDisabled, true);
  assert.equal(atForty.lastDisabled, true);

  // The totals never change with the page size.
  assert.equal(atFive.transactionCount, "25");
  assert.equal(atTwenty.transactionCount, "25");
  assert.equal(atForty.transactionCount, "25");
  assert.equal(atFive.totalAmount, "₹2800.00");
  assert.equal(atTwenty.totalAmount, "₹2800.00");
  assert.equal(atForty.totalAmount, "₹2800.00");
});

test("Test 3: a browser refresh restores the saved page-size preference", async () => {
  const { client } = chrome;

  await selectPageSize(client, 20);

  const stored = JSON.parse(
    await client.evaluate(`(() => {
      const entries = [];
      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index);
        if (key.indexOf('expensePageSize') !== -1) {
          entries.push({ key: key, value: localStorage.getItem(key) });
        }
      }
      return JSON.stringify(entries);
    })()`)
  );
  assert.equal(stored.length, 1, "Exactly one page-size preference must be stored.");
  assert.match(
    stored[0].key,
    new RegExp(`expensePageSize\\.user\\.${primary.user.id}$`),
    "The preference must be stored under an account-specific key."
  );
  assert.equal(stored[0].value, "20");

  // Reload the dashboard: the very first request must already use the saved
  // page size.
  client.requestUrls.length = 0;
  await navigateTo(client, `${baseUrl.value}/expense/dashboard`);
  await waitForDashboardReady(client, 20);

  const requests = expenseRequests(client);
  assert.ok(requests.length > 0);
  assert.equal(requests[0].limit, 20, "The restored preference must be used for the first request.");

  const state = await readPageState(client);
  assert.equal(state.selectValue, "20");
  assert.equal(state.rows, 20);
  assert.equal(state.status, "Showing 1–20 of 25 expenses");
  assert.equal(state.pageButtons, 2);
  assert.equal(state.totalAmount, "₹2800.00");
  assert.equal(state.transactionCount, "25");
});

test("Test 4: invalid preferences and invalid API limits are handled safely", async () => {
  const { client } = chrome;

  // Every supported page size is accepted by the API and echoed back.
  for (const size of PAGE_SIZES) {
    const response = await primary.jar.fetchWithCookies(
      `${baseUrl.value}/expense/get-expenses?page=1&limit=${size}`
    );
    assert.equal(response.status, 200, `limit=${size} must be accepted.`);
    const body = await response.json();
    assert.equal(body.pageSize, size);
    assert.equal(body.expenses.length, Math.min(size, EXPENSE_COUNT));
    assert.equal(body.totalExpenses, EXPENSE_COUNT);
  }

  // Unsupported, negative, decimal and excessive limits are rejected with a
  // controlled error instead of being silently accepted.
  const invalidLimits = [0, -1, -20, 1.5, 7, 25, 51, 60, 1000, "abc", "", "1e3", "2.0"];
  for (const limit of invalidLimits) {
    const response = await primary.jar.fetchWithCookies(
      `${baseUrl.value}/expense/get-expenses?page=1&limit=${encodeURIComponent(limit)}`
    );
    assert.equal(response.status, 400, `limit=${limit} must be rejected.`);
    const body = await response.json();
    assert.ok(
      typeof body.message === "string" && body.message.length > 0,
      "A rejected limit must return a controlled message."
    );
  }

  // A corrupted preference falls back to the default page size.
  await client.evaluate(`(() => {
    localStorage.setItem('expenseTracker.expensePageSize.user.${primary.user.id}', 'not-a-number');
    return true;
  })()`);
  client.requestUrls.length = 0;
  await navigateTo(client, `${baseUrl.value}/expense/dashboard`);
  await waitForDashboardReady(client, DEFAULT_PAGE_SIZE);
  const requests = expenseRequests(client);
  assert.equal(requests[0].limit, DEFAULT_PAGE_SIZE);
  const corrupted = await readPageState(client);
  assert.equal(corrupted.selectValue, "10");
  assert.equal(corrupted.rows, 10);
  assert.equal(corrupted.status, "Showing 1–10 of 25 expenses");

  // An unsupported (but numeric) preference also falls back to the default.
  await client.evaluate(`(() => {
    localStorage.setItem('expenseTracker.expensePageSize.user.${primary.user.id}', '7');
    return true;
  })()`);
  client.requestUrls.length = 0;
  await navigateTo(client, `${baseUrl.value}/expense/dashboard`);
  await waitForDashboardReady(client, DEFAULT_PAGE_SIZE);
  assert.equal(expenseRequests(client)[0].limit, DEFAULT_PAGE_SIZE);

  // When localStorage is unavailable the dashboard keeps working with the
  // default page size.
  const blocker = await client.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() { throw new Error('localStorage is unavailable'); }
    });`,
  });
  try {
    client.requestUrls.length = 0;
    await navigateTo(client, `${baseUrl.value}/expense/dashboard`);
    await waitForDashboardReady(client, DEFAULT_PAGE_SIZE);
    assert.equal(expenseRequests(client)[0].limit, DEFAULT_PAGE_SIZE);
    const withoutStorage = await readPageState(client);
    assert.equal(withoutStorage.selectValue, "10");
    assert.equal(withoutStorage.rows, 10);
    assert.equal(withoutStorage.totalAmount, "₹2800.00");
    assert.equal(withoutStorage.transactionCount, "25");
  } finally {
    await client.send("Page.removeScriptToEvaluateOnNewDocument", {
      identifier: blocker.identifier,
    });
  }

  assert.deepEqual(chrome.client.consoleErrors, []);
  assert.deepEqual(chrome.client.exceptions, []);
});

test("Test 5: changing the size from the last page, deleting and navigating stay correct", async () => {
  const { client } = chrome;
  await loginInBrowser(secondary.email, secondary.password);

  const truth = await databaseTruth(secondary.user.id);
  assert.equal(truth.rows, EXPENSE_COUNT);
  assert.equal(truth.total, "5300.00");

  // Start on a small page size and walk to the last page.
  await selectPageSize(client, 5);
  await client.evaluate(`document.getElementById('pagination-last').click(); true`);
  await waitForBrowser(
    client,
    "document.getElementById('pagination-status').textContent.includes('Showing 21')"
  );
  const lastPage = await readPageState(client);
  assert.equal(lastPage.activePage, "5");
  assert.equal(lastPage.status, "Showing 21–25 of 25 expenses");
  assert.equal(lastPage.nextDisabled, true);
  assert.equal(lastPage.lastDisabled, true);

  const aggregatesBefore = await serverAggregates(client);
  assert.equal(aggregatesBefore.insightsStatus, 200);
  assert.equal(aggregatesBefore.totalExpenses, 5300);
  assert.equal(aggregatesBefore.transactionCount, 25);
  assert.equal(aggregatesBefore.leaderboardStatus, 200);

  // Changing the page size while on the last page returns to page 1.
  const afterChange = await selectPageSize(client, 20);
  assert.equal(afterChange.activePage, "1", "Changing the size must reset to page 1.");
  assert.equal(afterChange.status, "Showing 1–20 of 25 expenses");
  assert.equal(afterChange.rows, 20);
  assert.equal(afterChange.pageButtons, 2);

  // The complete financial totals are identical for every page size.
  const aggregatesAfter = await serverAggregates(client);
  assert.deepEqual(aggregatesAfter.categoryBreakdown, aggregatesBefore.categoryBreakdown);
  assert.equal(aggregatesAfter.totalExpenses, aggregatesBefore.totalExpenses);
  assert.equal(aggregatesAfter.transactionCount, aggregatesBefore.transactionCount);

  const ownRow = aggregatesAfter.leaderboard.find(
    (row) => Number(row.userId) === Number(secondary.user.id)
  );
  assert.ok(ownRow, "The premium leaderboard must contain the QA account.");
  assert.equal(Number(ownRow.totalAmount), 5300);
  assert.equal(afterChange.totalAmount, "₹5300.00");
  assert.equal(afterChange.transactionCount, "25");

  // Delete one expense: the count and the total follow, the page stays valid.
  const deletedAmount = await client.evaluate(
    `document.querySelector('#expense-table-body tr td').textContent.trim()`
  );
  await client.evaluate(`(() => {
    const row = document.querySelector('#expense-table-body tr');
    row.querySelector('.delete-button').click();
    return true;
  })()`);
  await waitForBrowser(
    client,
    "document.getElementById('transaction-count').textContent === '24'"
  );
  const afterDelete = await readPageState(client);
  assert.equal(afterDelete.transactionCount, "24");
  assert.equal(afterDelete.rows, 20);
  const expectedTotalAfterDelete =
    (Number(truth.total) - Number(String(deletedAmount).replace(/[^0-9.]/g, ""))).toFixed(2);
  assert.equal(afterDelete.totalAmount, `₹${expectedTotalAfterDelete}`);

  // Navigate to the last page and delete its rows until it disappears: the
  // dashboard must fall back to the previous valid page instead of showing an
  // empty table.
  await client.evaluate(`document.getElementById('pagination-last').click(); true`);
  await waitForBrowser(
    client,
    "document.getElementById('pagination-status').textContent.includes('Showing 21')"
  );

  for (let step = 0; step < 6; step += 1) {
    const before = await readPageState(client);
    if (before.activePage === "1") break;

    await client.evaluate(`(() => {
      const rows = [...document.querySelectorAll('#expense-table-body tr')];
      rows[rows.length - 1].querySelector('.delete-button').click();
      return true;
    })()`);
    await waitForBrowser(
      client,
      `document.getElementById('transaction-count').textContent.trim() === '${Number(
        before.transactionCount
      ) - 1}'`
    );
  }

  const clamped = await readPageState(client);
  assert.equal(clamped.activePage, "1", "The last page must fall back to page 1.");
  assert.equal(clamped.transactionCount, "20");
  assert.equal(clamped.rows, 20);
  assert.equal(clamped.status, "Showing 1–20 of 20 expenses");
  assert.equal(clamped.nextDisabled, true);
  assert.equal(clamped.lastDisabled, true);

  // The remaining totals still describe every remaining expense.
  const finalTruth = await databaseTruth(secondary.user.id);
  assert.equal(finalTruth.rows, 20);
  const finalAggregates = await serverAggregates(client);
  assert.equal(finalAggregates.transactionCount, 20);
  assert.equal(Number(finalAggregates.totalExpenses), Number(finalTruth.total));

  // Navigate back and forth once more with a smaller page size, so a second
  // page really exists (20 expenses over 20 rows is a single page).
  await selectPageSize(client, 5);
  await client.evaluate(`document.getElementById('pagination-first').click(); true`);
  await waitForBrowser(
    client,
    "document.getElementById('pagination-status').textContent.includes('Showing 1–5')"
  );
  await client.evaluate(`document.getElementById('pagination-next').click(); true`);
  await waitForBrowser(
    client,
    "document.getElementById('pagination-status').textContent.includes('Showing 6–10')"
  );
  const navigated = await readPageState(client);
  assert.equal(navigated.activePage, "2");
  assert.equal(navigated.rows, 5);
  assert.equal(navigated.status, "Showing 6–10 of 20 expenses");
  assert.equal(navigated.transactionCount, "20");

  assert.deepEqual(chrome.client.consoleErrors, []);
  assert.deepEqual(chrome.client.exceptions, []);
});
