"use strict";

// Focused production-readiness coverage. The process always points at the
// isolated test database and refuses to run against the personal database.
require("dotenv").config();
process.env.NODE_ENV = "test";
process.env.DB_HOST = process.env.TEST_DB_HOST || "127.0.0.1";
process.env.DB_PORT = process.env.TEST_DB_PORT || "3306";
process.env.DB_NAME = process.env.TEST_DB_NAME || "expense_tracker_test";
process.env.DB_USER = process.env.TEST_DB_USER || "expense_test";
process.env.DB_PASSWORD = process.env.TEST_DB_PASSWORD || "";

if (!/test/i.test(String(process.env.DB_NAME))) {
  throw new Error(
    "Refusing to run: DB_NAME must be an isolated test database (for example expense_tracker_test)."
  );
}

process.env.JWT_SECRET =
  process.env.TEST_JWT_SECRET ||
  "test_only_jwt_secret_at_least_32_characters_long";
process.env.JWT_EXPIRES_IN = "1h";
process.env.AUTH_RATE_LIMIT_MAX = "10000";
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
const User = require("../models/user");
const Expense = require("../models/expense");
const Order = require("../models/order");
const AiCorrection = require("../models/aiCorrection");
const cashfreeService = require("../services/cashfree");
const correctionStore = require("../services/ai/correctionStore");

const TEST_DB_NAME = process.env.DB_NAME;
const baseUrl = { value: "" };
const runId = Date.now();
let server;
let chrome = null;
let emailCounter = 0;

async function ensureTestDatabase() {
  const connectionOptions = {
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    allowPublicKeyRetrieval: true,
  };

  try {
    const existing = await mysql.createConnection({
      ...connectionOptions,
      database: TEST_DB_NAME,
    });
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
    async fetch(url, options = {}) {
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
        if (index > 0) {
          cookies.set(pair.slice(0, index), pair.slice(index + 1));
        }
      }

      return response;
    },
  };
}

function makeEmail(prefix) {
  emailCounter += 1;
  return `${prefix}.${runId}.${emailCounter}@example.com`;
}

async function createLoggedInUser(prefix) {
  const jar = createCookieJar();
  const email = makeEmail(prefix);
  const password = "FocusedReliability!2026";

  const signupResponse = await jar.fetch(`${baseUrl.value}/user/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: `Reliability ${prefix}`, email, password }),
  });
  assert.equal(signupResponse.status, 201);

  const loginResponse = await jar.fetch(`${baseUrl.value}/user/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(loginResponse.status, 200);

  const user = await User.findOne({ where: { email } });
  assert.ok(user, "The created test user should exist.");

  return { jar, email, password, user };
}

async function getCsrfToken(jar) {
  const response = await jar.fetch(`${baseUrl.value}/api/csrf-token`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(body.csrfToken);
  return body.csrfToken;
}

async function addExpense(jar, body) {
  const csrfToken = await getCsrfToken(jar);
  const response = await jar.fetch(`${baseUrl.value}/expense/add-expense`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-CSRF-Token": csrfToken,
    },
    body: JSON.stringify(body),
  });

  return { response, body: await response.json() };
}

async function updateExpense(jar, id, method, body) {
  const csrfToken = await getCsrfToken(jar);
  const response = await jar.fetch(
    `${baseUrl.value}/expense/update-expense/${id}`,
    {
      method,
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify(body),
    }
  );

  return { response, body: await response.json() };
}

async function deleteExpense(jar, id, csrfToken) {
  const token = csrfToken || (await getCsrfToken(jar));
  const response = await jar.fetch(
    `${baseUrl.value}/expense/delete-expense/${id}`,
    {
      method: "DELETE",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
    }
  );

  return response;
}

async function getExpenses(jar) {
  const response = await jar.fetch(`${baseUrl.value}/expense/get-expenses`);
  assert.equal(response.status, 200);
  return response.json();
}

function toCents(value) {
  return Math.round(Number(value) * 100);
}

async function storedTotalCents(userId) {
  const user = await User.findByPk(userId, {
    attributes: ["id", "totalExpense"],
  });
  assert.ok(user, "User should exist.");
  return toCents(user.totalExpense);
}

async function summedExpenseCents(userId) {
  const rows = await sequelize.query(
    `SELECT CAST(COALESCE(SUM(amount), 0) AS DECIMAL(18, 2)) AS total
       FROM expenses
      WHERE user_id = :userId`,
    { replacements: { userId }, type: sequelize.QueryTypes.SELECT }
  );
  return toCents(rows[0].total);
}

async function totalsAreReconciled(userId) {
  const rows = await sequelize.query(
    `SELECT (CAST(u.total_expense AS DECIMAL(18, 2))
             = CAST(COALESCE(SUM(e.amount), 0) AS DECIMAL(18, 2))) AS matches
       FROM users AS u
       LEFT JOIN expenses AS e ON e.user_id = u.id
      WHERE u.id = :userId
      GROUP BY u.id, u.total_expense`,
    { replacements: { userId }, type: sequelize.QueryTypes.SELECT }
  );
  return Boolean(rows.length && Number(rows[0].matches) === 1);
}

async function withCashfreeStubs(stubs, callback) {
  const originals = {};

  for (const [name, implementation] of Object.entries(stubs)) {
    originals[name] = cashfreeService[name];
    cashfreeService[name] = implementation;
  }

  try {
    return await callback();
  } finally {
    for (const [name, implementation] of Object.entries(originals)) {
      cashfreeService[name] = implementation;
    }
  }
}

async function createPremiumOrder(jar) {
  const csrfToken = await getCsrfToken(jar);
  return jar.fetch(`${baseUrl.value}/api/premium/orders`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-CSRF-Token": csrfToken,
    },
    body: JSON.stringify({}),
  });
}

async function verifyPremiumOrder(jar, orderId) {
  const csrfToken = await getCsrfToken(jar);
  return jar.fetch(
    `${baseUrl.value}/api/premium/orders/${encodeURIComponent(orderId)}/verify`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({}),
    }
  );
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
    this.events = new Map();

    webSocket.addEventListener("message", (event) => {
      const message = JSON.parse(
        typeof event.data === "string" ? event.data : String(event.data)
      );
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
        return;
      }
      if (message.method && this.events.has(message.method)) {
        for (const listener of this.events.get(message.method)) {
          listener(message.params);
        }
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

  on(method, listener) {
    if (!this.events.has(method)) this.events.set(method, new Set());
    this.events.get(method).add(listener);
  }

  async evaluate(expression, awaitPromise = true) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.text || "Browser evaluation failed."
      );
    }
    return result.result ? result.result.value : undefined;
  }
}

async function launchBrowser() {
  const executable = chromeExecutable();
  assert.ok(
    executable,
    "A Chrome or Edge executable is required for the browser test."
  );

  const userDataDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "expense-delete-browser-")
  );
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
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then(
    (response) => response.json()
  );
  const target = targets.find((entry) => entry.type === "page");
  assert.ok(
    target && target.webSocketDebuggerUrl,
    "Chrome page target was not available."
  );

  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });

  const client = new CdpClient(socket);
  await client.send("Page.enable");
  await client.send("Runtime.enable");

  return { child, client, userDataDir };
}

async function waitForBrowser(client, expression, timeoutMs = 30000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    let value = false;
    try {
      value = await client.evaluate(expression);
    } catch {
      value = false;
    }
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out waiting for browser condition: ${expression}`);
}

before(async () => {
  await ensureTestDatabase();
  await initializeDatabase();
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl.value = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (chrome) {
    chrome.child.kill();
    try {
      fs.rmSync(chrome.userDataDir, { recursive: true, force: true });
    } catch {
      // Temporary browser profile cleanup is best effort.
    }
  }
  if (server) {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
  await sequelize.close();
});

test("Test 1: successful deletion removes the expense and updates the user total", async () => {
  const { jar, user } = await createLoggedInUser("delete-success");

  const keep = await addExpense(jar, {
    amount: "50.00",
    description: "Keep me",
    category: "Food",
  });
  assert.equal(keep.response.status, 201);

  const remove = await addExpense(jar, {
    amount: "100.00",
    description: "Delete me",
    category: "Shopping",
  });
  assert.equal(remove.response.status, 201);

  assert.equal(await storedTotalCents(user.id), 15000);

  const response = await deleteExpense(jar, remove.body.expense.id);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.message, "Expense deleted successfully.");
  assert.equal(await Expense.count({ where: { id: remove.body.expense.id, userId: user.id } }), 0);
  assert.equal(await Expense.count({ where: { id: keep.body.expense.id, userId: user.id } }), 1);
  assert.equal(await storedTotalCents(user.id), 5000);
  assert.equal(await summedExpenseCents(user.id), 5000);
  assert.equal(await totalsAreReconciled(user.id), true);

  const listed = await getExpenses(jar);
  assert.equal(listed.expenses.length, 1);
  assert.equal(listed.expenses[0].id, keep.body.expense.id);
});

test("Test 2: a failure between deletion and total adjustment rolls back both writes", async () => {
  const { jar, user } = await createLoggedInUser("delete-rollback");

  const created = await addExpense(jar, {
    amount: "40.00",
    description: "Rollback candidate",
    category: "Utilities",
  });
  assert.equal(created.response.status, 201);

  // Corrupt the stored total so the exact decrement would go below zero.
  // The controller must detect the inconsistency and abort the transaction,
  // not clamp the result.
  await sequelize.query(
    "UPDATE users SET total_expense = 0.00 WHERE id = :userId",
    { replacements: { userId: user.id } }
  );

  const response = await deleteExpense(jar, created.body.expense.id);
  const body = await response.json();

  assert.equal(response.status, 409);
  assert.match(body.message, /inconsistent/i);

  // Neither the deletion nor the deduction persisted.
  assert.equal(
    await Expense.count({
      where: { id: created.body.expense.id, userId: user.id },
    }),
    1
  );
  assert.equal(await storedTotalCents(user.id), 0);

  // Restore the isolated test row so later checks can use a consistent total.
  await sequelize.query(
    "UPDATE users SET total_expense = 40.00 WHERE id = :userId",
    { replacements: { userId: user.id } }
  );
});

test("Test 3: another user's expense cannot be deleted and nothing changes", async () => {
  const owner = await createLoggedInUser("delete-owner");
  const attacker = await createLoggedInUser("delete-attacker");

  const created = await addExpense(owner.jar, {
    amount: "90.00",
    description: "Owner only",
    category: "Travel",
  });
  assert.equal(created.response.status, 201);

  const response = await deleteExpense(attacker.jar, created.body.expense.id);
  assert.equal(response.status, 404);

  assert.equal(
    await Expense.count({
      where: { id: created.body.expense.id, userId: owner.user.id },
    }),
    1
  );
  assert.equal(await storedTotalCents(owner.user.id), 9000);
  assert.equal(await storedTotalCents(attacker.user.id), 0);
  assert.equal(await summedExpenseCents(owner.user.id), 9000);
  assert.equal(await totalsAreReconciled(owner.user.id), true);

  // The legitimate owner can still delete it exactly once.
  const ownerDelete = await deleteExpense(owner.jar, created.body.expense.id);
  assert.equal(ownerDelete.status, 200);
  assert.equal(await storedTotalCents(owner.user.id), 0);
});

test("Test 4: concurrent and repeated DELETE requests deduct exactly once", async () => {
  const { jar, user } = await createLoggedInUser("delete-concurrent");

  const created = await addExpense(jar, {
    amount: "100.00",
    description: "Concurrent delete",
    category: "Other",
  });
  assert.equal(created.response.status, 201);

  const csrfToken = await getCsrfToken(jar);
  const responses = await Promise.all(
    Array.from({ length: 5 }, () =>
      deleteExpense(jar, created.body.expense.id, csrfToken)
    )
  );
  const statuses = responses.map((response) => response.status).sort();

  assert.equal(statuses.filter((status) => status === 200).length, 1);
  assert.equal(statuses.filter((status) => status === 404).length, 4);
  assert.equal(await Expense.count({ where: { userId: user.id } }), 0);
  assert.equal(await storedTotalCents(user.id), 0);
  assert.equal(await summedExpenseCents(user.id), 0);
  assert.equal(await totalsAreReconciled(user.id), true);

  const repeated = await deleteExpense(jar, created.body.expense.id);
  assert.equal(repeated.status, 404);
  assert.equal(await storedTotalCents(user.id), 0);
});

test("Test 5: transactional writes stay consistent and the real browser updates table and totals", { timeout: 180000 }, async (t) => {
  const { jar, user } = await createLoggedInUser("write-consistency");

  // Expense creation, PUT and PATCH all adjust the stored total in the same
  // transaction as the expense row.
  const created = await addExpense(jar, {
    amount: "120.50",
    description: "Lunch",
    category: "Food",
  });
  assert.equal(created.response.status, 201);
  assert.equal(await storedTotalCents(user.id), 12050);

  const put = await updateExpense(
    jar,
    created.body.expense.id,
    "PUT",
    {
      amount: "150.75",
      description: "Lunch with team",
      category: "Food",
    }
  );
  assert.equal(put.response.status, 200);
  assert.equal(await storedTotalCents(user.id), 15075);

  const patch = await updateExpense(
    jar,
    created.body.expense.id,
    "PATCH",
    { amount: "175.25" }
  );
  assert.equal(patch.response.status, 200);
  assert.equal(patch.body.expense.description, "Lunch with team");
  assert.equal(await storedTotalCents(user.id), 17525);

  const second = await addExpense(jar, {
    amount: "24.75",
    description: "Snack",
    category: "Food",
  });
  assert.equal(second.response.status, 201);
  assert.equal(await storedTotalCents(user.id), 20000);
  assert.equal(await summedExpenseCents(user.id), 20000);
  assert.equal(await totalsAreReconciled(user.id), true);

  // Payment state: the provider call is stubbed, and reconciliation updates
  // the order and membership inside short transactions.
  const orderResponse = await withCashfreeStubs(
    {
      createOrder: async () => ({
        cashfreeOrderId: `cf_order_${runId}`,
        paymentSessionId: `session_${runId}`,
        providerOrderStatus: "ACTIVE",
      }),
    },
    () => createPremiumOrder(jar)
  );
  assert.equal(orderResponse.status, 201);
  const orderBody = await orderResponse.json();
  assert.equal(orderBody.order.status, "PENDING");

  const verifyResponse = await withCashfreeStubs(
    {
      fetchPayments: async () => [
        {
          cf_payment_id: "cf_payment_focused_1",
          order_id: orderBody.order.merchantOrderId,
          payment_status: "SUCCESS",
          payment_amount: 499,
          payment_currency: "INR",
          payment_message: "Payment successful",
        },
      ],
    },
    () => verifyPremiumOrder(jar, orderBody.order.id)
  );
  assert.equal(verifyResponse.status, 200);
  const verifyBody = await verifyResponse.json();
  assert.equal(verifyBody.status, "SUCCESSFUL");
  assert.equal(verifyBody.isPremium, true);

  const premiumUser = await User.findByPk(user.id);
  assert.equal(premiumUser.isPremium, true);
  assert.ok(premiumUser.premiumActivatedAt);
  const successfulOrder = await Order.findByPk(orderBody.order.id);
  assert.equal(successfulOrder.status, "SUCCESSFUL");
  assert.equal(successfulOrder.cashfreePaymentId, "cf_payment_focused_1");

  // AI correction persistence: first insert, then transactional update of the
  // same user/description hash rather than a duplicate row.
  const correctionInput = {
    userId: user.id,
    description: "Coffee at the cafe",
  };
  const hash = correctionStore.hashDescription(correctionInput.description);
  const inserted = await correctionStore.saveCorrection({
    ...correctionInput,
    category: "Food",
    embedding: [0.11, 0.22, 0.33, 0.44],
  });
  assert.equal(inserted.created, true);

  const updated = await correctionStore.saveCorrection({
    ...correctionInput,
    category: "Shopping",
    embedding: [0.55, 0.66, 0.77, 0.88],
  });
  assert.equal(updated.created, false);

  const corrections = await AiCorrection.findAll({
    where: { userId: user.id, descriptionHash: hash },
  });
  assert.equal(corrections.length, 1);
  assert.equal(corrections[0].category, "Shopping");
  assert.equal(await totalsAreReconciled(user.id), true);

  // Actual browser: sign in, render the real dashboard, delete a row, and
  // verify the table, total and transaction count update after the response.
  const browserUser = await createLoggedInUser("browser-delete");
  const browserDelete = await addExpense(browserUser.jar, {
    amount: "120.00",
    description: "Browser delete me",
    category: "Shopping",
  });
  assert.equal(browserDelete.response.status, 201);
  const browserKeep = await addExpense(browserUser.jar, {
    amount: "30.00",
    description: "Browser keep me",
    category: "Food",
  });
  assert.equal(browserKeep.response.status, 201);

  chrome = await launchBrowser();
  const { client } = chrome;

  await client.send("Page.navigate", { url: `${baseUrl.value}/login` });
  await waitForBrowser(client, "document.readyState === 'complete'");

  const loginStatus = await client.evaluate(`(async () => {
    const response = await fetch("/user/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(${JSON.stringify({
        email: browserUser.email,
        password: browserUser.password,
      })})
    });
    return response.status;
  })()`);
  assert.equal(loginStatus, 200);

  await client.send("Page.navigate", {
    url: `${baseUrl.value}/expense/dashboard`,
  });
  await waitForBrowser(
    client,
    "document.querySelectorAll('#expense-table-body tr').length === 2"
  );
  await waitForBrowser(
    client,
    "document.getElementById('total-amount').textContent === '₹150.00'"
  );

  const result = await client.evaluate(`(async () => {
    window.confirm = () => true;
    const rows = [...document.querySelectorAll("#expense-table-body tr")];
    const target = rows.find((row) => row.textContent.includes("Browser delete me"));
    if (!target) return { error: "row not found" };
    const button = target.querySelector("button.delete-button");
    if (!button) return { error: "delete button not found" };
    button.click();

    const startedAt = Date.now();
    while (Date.now() - startedAt < 20000) {
      const rowCount = document.querySelectorAll("#expense-table-body tr").length;
      const status = document.getElementById("expense-status");
      if (
        rowCount === 1 &&
        status &&
        status.textContent.includes("Expense deleted successfully")
      ) {
        return {
          rows: rowCount,
          total: document.getElementById("total-amount").textContent,
          count: document.getElementById("transaction-count").textContent,
          status: status.textContent,
          buttonDisabled: button.disabled,
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return { error: "timed out waiting for the row to disappear" };
  })()`);

  assert.equal(result.error, undefined, JSON.stringify(result));
  assert.equal(result.rows, 1);
  assert.equal(result.total, "₹30.00");
  assert.equal(result.count, "1");
  assert.equal(result.buttonDisabled, false);
  t.diagnostic(`browser delete: ${JSON.stringify(result)}`);

  const listed = await getExpenses(browserUser.jar);
  assert.equal(listed.expenses.length, 1);
  assert.equal(listed.expenses[0].description, "Browser keep me");
  assert.equal(await storedTotalCents(browserUser.user.id), 3000);
  assert.equal(await summedExpenseCents(browserUser.user.id), 3000);
  assert.equal(await totalsAreReconciled(browserUser.user.id), true);
});
