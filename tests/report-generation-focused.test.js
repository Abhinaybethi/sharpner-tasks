"use strict";

// Five focused tests for the Premium S3 report-generation assignment.
//
// They run against the isolated QA database (`expense_tracker_test`) and the
// real HTTP API. S3 is mocked for deterministic failure/escaping checks. A
// real S3 round-trip runs only when RUN_REAL_S3_TEST=1 plus AWS_REGION and
// AWS_S3_BUCKET are set (never claimed otherwise).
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
process.env.REPORT_RATE_LIMIT_MAX = "10000";
process.env.CASHFREE_ENVIRONMENT = "SANDBOX";
process.env.CASHFREE_CLIENT_ID = "test_cashfree_client_id";
process.env.CASHFREE_CLIENT_SECRET = "test_cashfree_client_secret";
process.env.CASHFREE_CUSTOMER_PHONE = "9999999999";
process.env.PREMIUM_PRICE = "499.00";
process.env.PREMIUM_CURRENCY = "INR";
process.env.AI_ENABLED = "false";
process.env.AI_WARMUP_ON_START = "false";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const mysql = require("mysql2/promise");

const app = require("../app");
const { sequelize, initializeDatabase } = require("../config/database");
const Expense = require("../models/expense");
const User = require("../models/user");
const DownloadedReport = require("../models/downloadedReport");
const { escapeCsvValue, buildExpenseCsv } = require("../utils/reportCsv");
const { setReportStorageForTests } = require("../services/reportStorage");

const TEST_DB_NAME = process.env.DB_NAME;
const runId = Date.now();
const baseUrl = { value: "" };

// Mocked S3 state. Every upload is captured so the tests can assert exactly
// what would have been sent to the private bucket.
const s3 = {
  uploads: [],
  deleted: [],
  failUploads: false,
  uploadErrorName: "S3ServiceException",
};

let server;
let db;

function resetS3State() {
  s3.uploads = [];
  s3.deleted = [];
  s3.failUploads = false;
}

setReportStorageForTests({
  async uploadReport({ key, body, fileName }) {
    if (s3.failUploads) {
      const error = new Error("simulated S3 outage");
      error.name = s3.uploadErrorName;
      throw error;
    }
    s3.uploads.push({ key, body, fileName });
  },
  async createDownloadUrl({ key, fileName }) {
    return `https://private-bucket.example/${key}?signature=mock&expires=300&name=${encodeURIComponent(
      fileName
    )}`;
  },
  async deleteReportObject(key) {
    s3.deleted.push(key);
  },
});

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

async function createAccount(jar, prefix) {
  const email = `${prefix}.${runId}.${Math.random().toString(16).slice(2)}@example.com`;
  const password = "ReportTest!2026";

  const signup = await jar.fetchWithCookies(`${baseUrl.value}/user/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Report Tester", email, password }),
  });
  assert.equal(signup.status, 201);

  const login = await jar.fetchWithCookies(`${baseUrl.value}/user/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(login.status, 200);

  const user = await User.findOne({ where: { email } });
  assert.ok(user, "Account was not created.");
  return user;
}

async function asPremium(user) {
  await User.update({ isPremium: true }, { where: { id: user.id } });
  return User.findByPk(user.id);
}

async function csrfToken(jar) {
  const response = await jar.fetchWithCookies(`${baseUrl.value}/api/csrf-token`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(body.csrfToken);
  return body.csrfToken;
}

async function generate(jar) {
  const token = await csrfToken(jar);
  return jar.fetchWithCookies(`${baseUrl.value}/expense/reports`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
  });
}

function csvLines(csv) {
  return csv.replace(/\r\n$/, "").split("\r\n");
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
  baseUrl.value = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  setReportStorageForTests(null);
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  if (db) await db.end();
  await sequelize.close();
});

test("Test 1: non-premium users get 401 and nothing is uploaded", async () => {
  resetS3State();
  const jar = createCookieJar();
  const user = await createAccount(jar, "reports.regular");

  const response = await generate(jar);
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.equal(body.message, "Premium membership required.");
  assert.equal(s3.uploads.length, 0, "No S3 upload may occur for a regular user.");
  assert.equal(await DownloadedReport.count({ where: { userId: user.id } }), 0);
});

test("Test 2: premium report includes every expense beyond the pagination page", async () => {
  resetS3State();
  const jar = createCookieJar();
  const user = await asPremium(await createAccount(jar, "reports.premium.all"));

  const seeded = Array.from({ length: 13 }, (_, index) => ({
    amount: `${(index + 1) * 10}.25`,
    description: `Seeded expense ${index + 1}`,
    category: index % 2 === 0 ? "Food" : "Travel",
    note: index === 12 ? "beyond-page-row" : null,
    userId: user.id,
    createdAt: new Date(Date.UTC(2026, 0, index + 1, 12, 0, 0)),
    updatedAt: new Date(Date.UTC(2026, 0, index + 1, 12, 0, 0)),
  }));
  await Expense.bulkCreate(seeded);

  // The paginated endpoint is capped at 10 rows, so row 13 proves the report
  // does not reuse a page of data.
  const page = await jar.fetchWithCookies(
    `${baseUrl.value}/expense/get-expenses?page=1&limit=10`
  );
  assert.equal(page.status, 200);
  const pageBody = await page.json();
  assert.equal(pageBody.expenses.length, 10);

  const response = await generate(jar);
  const body = await response.json();

  assert.equal(response.status, 201);
  assert.equal(body.report.expenseCount, 13);
  assert.equal(s3.uploads.length, 1);

  const lines = csvLines(s3.uploads[0].body.toString("utf8"));
  assert.equal(lines.length, 14, "Header plus all 13 expenses.");
  assert.ok(lines[0].startsWith("Date,Amount,Description,Category,Note"));
  assert.ok(lines.some((line) => line.includes("Seeded expense 13")), "Row beyond page 1 is present.");
  assert.ok(lines.some((line) => line.includes("beyond-page-row")));
  assert.equal(body.report.fileName, s3.uploads[0].fileName);
  assert.match(body.downloadUrl, /^https:\/\/private-bucket\.example\//);
  assert.equal(body.expiresIn, 300);
});

test("Test 3: CSV escaping, formula neutralisation and download URL generation", async () => {
  resetS3State();
  const jar = createCookieJar();
  const user = await asPremium(await createAccount(jar, "reports.premium.csv"));

  await Expense.create({
    amount: "123.45",
    description: '=SUM(1,1), "quoted"\nsecond line',
    category: "Food, Dining",
    note: "@cmd",
    userId: user.id,
  });

  // Unit-level exactness checks.
  assert.equal(escapeCsvValue('=SUM(1,1), "quoted"'), `"'=SUM(1,1), ""quoted"""`);
  assert.equal(escapeCsvValue("+123"), "'+123");
  assert.equal(escapeCsvValue("-123"), "'-123");
  assert.equal(escapeCsvValue("@cmd"), "'@cmd");
  assert.equal(escapeCsvValue("plain"), "plain");
  assert.equal(
    buildExpenseCsv([
      {
        createdAt: new Date("2026-01-02T03:04:05.000Z"),
        amount: "123.45",
        description: "plain",
        category: "Food",
        note: null,
      },
    ]),
    "Date,Amount,Description,Category,Note\r\n2026-01-02T03:04:05.000Z,123.45,plain,Food,\r\n"
  );

  const response = await generate(jar);
  const body = await response.json();
  assert.equal(response.status, 201);
  assert.equal(s3.uploads.length, 1);

  const csv = s3.uploads[0].body.toString("utf8");
  assert.ok(csv.includes("123.45"), "Exact DECIMAL value must be preserved.");
  assert.ok(csv.includes(`"'=SUM(1,1), ""quoted""\nsecond line"`));
  assert.ok(csv.includes("'@cmd"));
  assert.ok(csv.includes(`"Food, Dining"`));
  assert.ok(!/^=/m.test(csv), "No row may start with a raw formula character.");
  assert.match(body.downloadUrl, /^https:\/\//);
  assert.equal(body.expiresIn, 300);

  // Real S3 round-trip is opt-in and only claimed when it actually runs.
  const realS3Requested =
    process.env.RUN_REAL_S3_TEST === "1" &&
    Boolean(process.env.AWS_REGION) &&
    Boolean(process.env.AWS_S3_BUCKET);

  if (realS3Requested) {
    setReportStorageForTests(null);
    const realResponse = await generate(jar);
    const realBody = await realResponse.json();
    assert.equal(realResponse.status, 201);
    assert.match(realBody.downloadUrl, /^https:\/\//);
    const download = await fetch(realBody.downloadUrl);
    assert.equal(download.status, 200);
    const downloaded = await download.text();
    assert.ok(downloaded.includes("Date,Amount,Description,Category,Note"));
    assert.ok(downloaded.includes("123.45"));
  }
});

test("Test 4: history, fresh download URLs and cross-user isolation", async () => {
  resetS3State();
  const ownerJar = createCookieJar();
  const owner = await asPremium(await createAccount(ownerJar, "reports.owner"));

  const first = await generate(ownerJar);
  assert.equal(first.status, 201);
  const firstBody = await first.json();

  const history = await ownerJar.fetchWithCookies(`${baseUrl.value}/expense/reports`);
  assert.equal(history.status, 200);
  const historyBody = await history.json();
  const recorded = historyBody.reports.find(
    (report) => report.id === firstBody.report.id
  );
  assert.ok(recorded, "Generated report must appear in history.");
  assert.equal(recorded.fileName, firstBody.report.fileName);
  assert.equal(recorded.expenseCount, 0, "An empty report is valid.");
  assert.ok(!("s3Key" in recorded));

  const fresh = await ownerJar.fetchWithCookies(
    `${baseUrl.value}/expense/reports/${firstBody.report.id}/download`
  );
  assert.equal(fresh.status, 200);
  const freshBody = await fresh.json();
  assert.match(freshBody.downloadUrl, /^https:\/\//);
  assert.equal(freshBody.expiresIn, 300);

  const otherJar = createCookieJar();
  await asPremium(await createAccount(otherJar, "reports.other"));
  const denied = await otherJar.fetchWithCookies(
    `${baseUrl.value}/expense/reports/${firstBody.report.id}/download`
  );
  assert.equal(denied.status, 404);

  const otherHistory = await otherJar.fetchWithCookies(
    `${baseUrl.value}/expense/reports`
  );
  const otherHistoryBody = await otherHistory.json();
  assert.ok(
    !otherHistoryBody.reports.some((report) => report.id === firstBody.report.id)
  );
});

test("Test 5: S3 and metadata failures are handled without leaking details", async () => {
  resetS3State();
  const jar = createCookieJar();
  const user = await asPremium(await createAccount(jar, "reports.failure"));
  await Expense.create({
    amount: "5.00",
    description: "Failure path expense",
    category: "Other",
    note: null,
    userId: user.id,
  });

  s3.failUploads = true;
  const failed = await generate(jar);
  const failedBody = await failed.json();
  assert.equal(failed.status, 502);
  assert.equal(
    failedBody.message,
    "Unable to generate the report right now. Please try again."
  );
  assert.equal(await DownloadedReport.count({ where: { userId: user.id } }), 0);

  // A database failure after a successful upload attempts S3 cleanup.
  s3.failUploads = false;
  const originalCreate = DownloadedReport.create;
  DownloadedReport.create = async () => {
    const error = new Error("simulated database outage");
    error.name = "SequelizeDatabaseError";
    throw error;
  };

  try {
    const dbFailed = await generate(jar);
    const dbFailedBody = await dbFailed.json();
    assert.equal(dbFailed.status, 500);
    assert.equal(dbFailedBody.message, "The report could not be saved. Please try again.");
    assert.equal(s3.uploads.length, 1);
    assert.equal(s3.deleted.length, 1);
    assert.equal(s3.deleted[0], s3.uploads[0].key);
  } finally {
    DownloadedReport.create = originalCreate;
  }
});
