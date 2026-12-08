"use strict";

// Exactly five focused tests for the production-preparation assignment.
//
// They use the isolated QA database and a temporary log directory, so neither
// production data nor the repository's logs/ folder is touched.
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
process.env.PASSWORD_RESET_RATE_LIMIT_MAX = "10000";
process.env.CASHFREE_ENVIRONMENT = "SANDBOX";
process.env.CASHFREE_CLIENT_ID = "test_cashfree_client_id";
process.env.CASHFREE_CLIENT_SECRET = "test_cashfree_client_secret";
process.env.CASHFREE_CUSTOMER_PHONE = "9999999999";
process.env.PREMIUM_PRICE = "499.00";
process.env.PREMIUM_CURRENCY = "INR";
process.env.AI_ENABLED = "false";
process.env.AI_WARMUP_ON_START = "false";

const os = require("node:os");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const mysql = require("mysql2/promise");

const LOG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "expense-prod-logs-"));
process.env.LOG_DIR = LOG_DIR;
process.env.LOG_MAX_BYTES = "10485760";
process.env.LOG_MAX_FILES = "2";

const app = require("../app");
const { sequelize, initializeDatabase } = require("../config/database");
const { validateRuntimeConfig } = require("../config/env");

const TEST_DB_NAME = process.env.DB_NAME;
const ACCESS_LOG = path.join(LOG_DIR, "access.log");
const ERROR_LOG = path.join(LOG_DIR, "error.log");
const runId = Date.now();

let server;
let baseUrl;
let db;

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForFileContent(filePath, predicate, timeoutMs = 15000) {
  const startedAt = Date.now();
  let last = "";
  while (Date.now() - startedAt < timeoutMs) {
    try {
      last = fs.readFileSync(filePath, "utf8");
      if (predicate(last)) return last;
    } catch (error) {
      if (!error || error.code !== "ENOENT") throw error;
    }
    await wait(100);
  }
  throw new Error(`Timed out waiting for ${filePath}. Last content: ${last}`);
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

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
    cookies,
    async fetchWithCookies(url, options = {}) {
      const headers = { ...(options.headers || {}) };
      const cookieHeader = [...cookies.entries()]
        .map(([name, value]) => `${name}=${value}`)
        .join("; ");
      if (cookieHeader && !headers.Cookie) headers.Cookie = cookieHeader;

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

async function signupAndLogin(jar, label, password) {
  const email = `${label}.${runId}@example.com`;
  const signup = await jar.fetchWithCookies(`${baseUrl}/user/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: label, email, password }),
  });
  assert.equal(signup.status, 201);

  const login = await jar.fetchWithCookies(`${baseUrl}/user/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(login.status, 200);

  return { email, password };
}

async function csrfTokenFor(jar) {
  const response = await jar.fetchWithCookies(`${baseUrl}/api/csrf-token`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(body.csrfToken);
  return body.csrfToken;
}

async function addExpense(jar, payload) {
  const token = await csrfTokenFor(jar);
  return jar.fetchWithCookies(`${baseUrl}/expense/add-expense`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-CSRF-Token": token,
    },
    body: JSON.stringify(payload),
  });
}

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
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (db) await db.end();
  await sequelize.close();
  try {
    fs.rmSync(LOG_DIR, { recursive: true, force: true, maxRetries: 5 });
  } catch {
    // Harmless leftover on Windows.
  }
});

test("Test 1: environment configuration loads and a custom PORT works", async () => {
  assert.equal(validateRuntimeConfig(), true);

  const freePort = await getFreePort();
  const previousPort = process.env.PORT;
  process.env.PORT = String(freePort);

  const customServer = await app.startServer();
  try {
    if (!customServer.listening) {
      await new Promise((resolve) => customServer.once("listening", resolve));
    }
    assert.equal(customServer.address().port, freePort);
  } finally {
    await new Promise((resolve) => customServer.close(resolve));
    if (previousPort === undefined) delete process.env.PORT;
    else process.env.PORT = previousPort;
  }
});

test("Test 2: a successful HTTP request writes an access.log entry", async () => {
  const response = await fetch(`${baseUrl}/login`);
  assert.equal(response.status, 200);

  const log = await waitForFileContent(
    ACCESS_LOG,
    (content) =>
      content.includes("method=GET") &&
      content.includes("path=/login") &&
      content.includes("status=200")
  );

  assert.match(log, /^.+T.+Z requestId=/m);
  assert.match(log, /method=GET/);
  assert.match(log, /path=\/login/);
  assert.match(log, /status=200/);
  assert.match(log, /responseTime=[\d.]+ ms/);
});

test("Test 3: a controlled application error writes error.log and returns a safe response", async () => {
  const hugePassword = "x".repeat(200000);
  const response = await fetch(`${baseUrl}/user/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "too-large@example.com", password: hugePassword }),
  });

  assert.equal(response.status, 500);
  const text = await response.text();
  const body = JSON.parse(text);
  assert.deepEqual(body, { message: "Unexpected server error." });
  assert.ok(!/stack/i.test(text));
  assert.ok(!text.includes(hugePassword));

  const log = await waitForFileContent(
    ERROR_LOG,
    (content) =>
      content.includes('"level":"error"') &&
      content.includes('"path":"/user/login"')
  );

  assert.match(log, /"requestId":/);
  assert.match(log, /"message":/);
  assert.ok(!log.includes(hugePassword));
  assert.ok(!/stack/i.test(log));
});

test("Test 4: sensitive credentials, JWTs, reset tokens and request bodies are not written to logs", async () => {
  const jar = createCookieJar();
  const password = "UniqueSecret!2026";
  const { email } = await signupAndLogin(jar, "log-safety", password);

  const jwt = jar.cookies.get("token");
  assert.ok(jwt, "A JWT cookie should be set after login.");

  const token = await csrfTokenFor(jar);
  const note = "SensitiveNoteBody-12345";
  const description = "SensitiveDescriptionBody-67890";
  const created = await jar.fetchWithCookies(`${baseUrl}/expense/add-expense`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-CSRF-Token": token,
    },
    body: JSON.stringify({
      amount: "12.34",
      description,
      category: "Other",
      note,
    }),
  });
  assert.equal(created.status, 201);

  const resetToken = "reset_secret_token_1234567890abcdefghij";
  const resetPage = await fetch(
    `${baseUrl}/password/reset/00000000-0000-4000-8000-000000000000?token=${resetToken}`,
    { headers: { Authorization: `Bearer ${jwt}` } }
  );
  assert.equal(resetPage.status, 200);

  // Wait until all three requests are in the access log and the stream has
  // flushed before checking for leaked values.
  await waitForFileContent(
    ACCESS_LOG,
    (content) =>
      content.includes("path=/user/login") &&
      content.includes("path=/expense/add-expense") &&
      content.includes("path=/password/reset/")
  );

  let access = "";
  let errors = "";
  try {
    access = fs.readFileSync(ACCESS_LOG, "utf8");
  } catch {
    access = "";
  }
  try {
    errors = fs.readFileSync(ERROR_LOG, "utf8");
  } catch {
    errors = "";
  }
  const combined = `${access}\n${errors}`;

  assert.ok(combined.includes("path=/user/login"));
  assert.ok(combined.includes("path=/expense/add-expense"));
  assert.ok(combined.includes("path=/password/reset/"));

  for (const secret of [password, jwt, resetToken, note, description, email]) {
    assert.ok(
      !combined.includes(secret),
      `Sensitive value leaked into logs: ${secret.slice(0, 12)}...`
    );
  }

  assert.ok(!combined.includes("Authorization"));
  assert.ok(!combined.includes("Cookie"));
  assert.ok(!combined.includes("Bearer"));
});

test("Test 5: existing login and expense creation/retrieval still work", async () => {
  const jar = createCookieJar();
  const password = "ExpenseFlow!2026";
  const { email } = await signupAndLogin(jar, "prod-flow", password);

  const created = await addExpense(jar, {
    amount: "88.50",
    description: "Production prep smoke",
    category: "Food",
    note: "Keep the note",
  });
  assert.equal(created.status, 201);
  const createdBody = await created.json();
  assert.equal(createdBody.expense.note, "Keep the note");

  const list = await jar.fetchWithCookies(
    `${baseUrl}/expense/get-expenses?page=1&limit=10`
  );
  assert.equal(list.status, 200);
  const page = await list.json();
  assert.equal(page.totalExpenses, 1);
  assert.equal(page.expenses[0].description, "Production prep smoke");
  assert.equal(page.expenses[0].note, "Keep the note");
  assert.equal(page.expenses[0].amount, 88.5);
  assert.equal(page.summary.totalAmount, "88.50");

  const user = await db.query(
    "SELECT email, total_expense FROM users WHERE email = ?",
    [email]
  );
  assert.equal(user[0][0].email, email);
  assert.equal(String(user[0][0].total_expense), "88.50");
});
