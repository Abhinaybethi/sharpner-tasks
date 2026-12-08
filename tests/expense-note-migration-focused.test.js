"use strict";

// Exactly five focused tests for the "Handling Database Schema Changes"
// assignment.
//
// They run against the isolated QA database (`expense_tracker_test`) and the
// real HTTP API. No production data and no application database is touched.
//
//   1. the migration adds the `note` column and existing rows stay intact,
//   2. an expense created with a note returns that note through the GET API,
//   3. an expense created without a note still works,
//   4. a note can be edited and cleared, and an over-long note is rejected,
//   5. the migration down removes the column on the test database and the
//      migration up restores it.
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
const path = require("node:path");
const mysql = require("mysql2/promise");

const app = require("../app");
const { sequelize, initializeDatabase } = require("../config/database");
const Expense = require("../models/expense");
const User = require("../models/user");

// The very migration file that sequelize-cli runs.
const migration = require("../migrations/20261208064705-add-note-to-expenses");

const TEST_DB_NAME = process.env.DB_NAME;
const MIGRATION_NAME = "20261208064705-add-note-to-expenses";
const SEEDED_AMOUNT = "123.45";
const SEEDED_DESCRIPTION = "Pre-existing expense without a note";
const baseUrl = { value: "" };
const runId = Date.now();

let server;
let db;
let jar;
let account;

/** Creates the isolated QA database when it does not exist yet. */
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

/** Minimal cookie jar so the session cookie survives between requests. */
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

async function csrfToken() {
  const response = await jar.fetchWithCookies(`${baseUrl.value}/api/csrf-token`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(body.csrfToken);
  return body.csrfToken;
}

async function addExpense(payload) {
  const token = await csrfToken();
  return jar.fetchWithCookies(`${baseUrl.value}/expense/add-expense`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
    body: JSON.stringify(payload),
  });
}

async function patchExpense(id, payload) {
  const token = await csrfToken();
  return jar.fetchWithCookies(
    `${baseUrl.value}/expense/update-expense/${id}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
      body: JSON.stringify(payload),
    }
  );
}

async function listExpenses() {
  const response = await jar.fetchWithCookies(
    `${baseUrl.value}/expense/get-expenses?page=1&limit=10`
  );
  assert.equal(response.status, 200);
  return response.json();
}

/** The `note` column exactly as MySQL describes it. */
async function noteColumn() {
  const [columns] = await db.query("SHOW COLUMNS FROM expenses");
  return columns.find((column) => column.Field === "note") || null;
}

/** The stored row and total of the QA account. */
async function databaseState(userId) {
  const [rows] = await db.query(
    `SELECT COUNT(*) AS row_count,
            CAST(COALESCE(SUM(amount), 0) AS DECIMAL(18,2)) AS total
       FROM expenses WHERE user_id = ?`,
    [userId]
  );
  const [users] = await db.query(
    "SELECT CAST(total_expense AS DECIMAL(18,2)) AS stored_total FROM users WHERE id = ?",
    [userId]
  );
  return {
    rows: Number(rows[0].row_count),
    total: String(rows[0].total),
    storedTotal: String(users[0].stored_total),
  };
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

  // A throwaway account. The signup only touches the users table.
  jar = createCookieJar();
  const email = `note.migration.${runId}@example.com`;
  const password = "ExpenseNote!2026";

  const signup = await jar.fetchWithCookies(`${baseUrl.value}/user/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Note Migration", email, password }),
  });
  assert.equal(signup.status, 201);

  const login = await jar.fetchWithCookies(`${baseUrl.value}/user/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(login.status, 200);

  const user = await User.findOne({ where: { email } });
  assert.ok(user, "The QA account was not created.");
  account = { email, password, user };

  // One expense that exists *before* the migration. It is inserted with raw
  // SQL so it works with and without the `note` column.
  await db.query(
    `INSERT INTO expenses (amount, description, category, user_id, created_at, updated_at)
     VALUES (?, ?, 'Food', ?, NOW(), NOW())`,
    [SEEDED_AMOUNT, SEEDED_DESCRIPTION, user.id]
  );
  await db.query(
    "UPDATE users SET total_expense = CAST(total_expense AS DECIMAL(18,2)) + ? WHERE id = ?",
    [SEEDED_AMOUNT, user.id]
  );

  // Start without the new column so the migration itself is what adds it.
  await migration.down(sequelize.getQueryInterface(), sequelize.Sequelize);
});

after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  if (db) await db.end();
  await sequelize.close();
});

test("Test 1: the migration adds the note column and keeps existing records", async () => {
  assert.equal(await noteColumn(), null, "The column must not exist before the migration.");

  await migration.up(sequelize.getQueryInterface(), sequelize.Sequelize);

  const column = await noteColumn();
  assert.ok(column, "The migration must add the note column.");
  assert.equal(column.Type, "varchar(255)");
  assert.equal(column.Null, "YES", "The note column must be nullable.");
  assert.equal(column.Default, null);

  // The pre-existing expense and the stored total are untouched.
  const state = await databaseState(account.user.id);
  assert.equal(state.rows, 1);
  assert.equal(state.total, SEEDED_AMOUNT);
  assert.equal(state.storedTotal, SEEDED_AMOUNT);

  const [rows] = await db.query(
    "SELECT description, amount FROM expenses WHERE user_id = ?",
    [account.user.id]
  );
  assert.equal(rows[0].description, SEEDED_DESCRIPTION);
  assert.equal(String(rows[0].amount), SEEDED_AMOUNT);

  // The migrated schema is usable by the existing API.
  const page = await listExpenses();
  assert.equal(page.totalExpenses, 1);
  assert.equal(page.expenses[0].note, null);
});

test("Test 2: an expense created with a note returns it through the GET API", async () => {
  const note = "Paid by Abhinay at the cafe";
  const response = await addExpense({
    amount: "250.50",
    description: "Lunch with a note",
    category: "Food",
    note,
  });
  assert.equal(response.status, 201);
  const created = await response.json();
  assert.equal(created.expense.note, note);

  const page = await listExpenses();
  const row = page.expenses.find((expense) => expense.id === created.expense.id);
  assert.ok(row, "The new expense must be part of the paginated response.");
  assert.equal(row.note, note);
  assert.equal(row.description, "Lunch with a note");
  assert.equal(row.amount, 250.5);
});

test("Test 3: an expense created without a note still works", async () => {
  const response = await addExpense({
    amount: "19.99",
    description: "Coffee without a note",
    category: "Food",
  });
  assert.equal(response.status, 201);
  const created = await response.json();
  assert.equal(created.expense.note, null, "A missing note must be stored as null.");

  const page = await listExpenses();
  const row = page.expenses.find((expense) => expense.id === created.expense.id);
  assert.ok(row, "The new expense must be part of the paginated response.");
  assert.equal(row.note, null);

  // The financial totals cover every expense, with and without a note.
  const state = await databaseState(account.user.id);
  assert.equal(state.rows, 3);
  assert.equal(state.total, "393.94");
  assert.equal(state.storedTotal, "393.94");
});

test("Test 4: a note can be edited and cleared and an over-long note is rejected", async () => {
  const created = await (
    await addExpense({
      amount: "40.00",
      description: "Taxi with a note",
      category: "Travel",
      note: "Original note",
    })
  ).json();

  // A patch without the note keeps the stored note.
  const patched = await patchExpense(created.expense.id, { amount: "45.00" });
  assert.equal(patched.status, 200);
  assert.equal((await patched.json()).expense.note, "Original note");

  // The note can be edited.
  const edited = await patchExpense(created.expense.id, { note: "Edited note" });
  assert.equal(edited.status, 200);
  assert.equal((await edited.json()).expense.note, "Edited note");

  // The note can be cleared.
  const cleared = await patchExpense(created.expense.id, { note: "" });
  assert.equal(cleared.status, 200);
  assert.equal((await cleared.json()).expense.note, null);

  const page = await listExpenses();
  const row = page.expenses.find((expense) => expense.id === created.expense.id);
  assert.equal(row.note, null);

  // A note longer than the column is rejected on create and on update.
  const tooLong = "x".repeat(256);
  const rejectedCreate = await addExpense({
    amount: "10.00",
    description: "Too long",
    category: "Other",
    note: tooLong,
  });
  assert.equal(rejectedCreate.status, 400);
  assert.match((await rejectedCreate.json()).message, /255 characters/);

  const rejectedPatch = await patchExpense(created.expense.id, { note: tooLong });
  assert.equal(rejectedPatch.status, 400);
  assert.match((await rejectedPatch.json()).message, /255 characters/);

  // The rejected requests changed nothing.
  const state = await databaseState(account.user.id);
  assert.equal(state.rows, 4);
  assert.equal(state.total, "438.94");
  assert.equal(state.storedTotal, "438.94");
});

test("Test 5: the migration down removes the column and up restores it", async () => {
  const queryInterface = sequelize.getQueryInterface();

  await migration.down(queryInterface, sequelize.Sequelize);
  assert.equal(await noteColumn(), null, "The down migration must remove the column.");

  // The rows are still there while the column is gone.
  const state = await databaseState(account.user.id);
  assert.equal(state.rows, 4);
  assert.equal(state.total, "438.94");
  assert.equal(state.storedTotal, "438.94");

  await migration.up(queryInterface, sequelize.Sequelize);
  const column = await noteColumn();
  assert.ok(column, "The up migration must restore the column.");
  assert.equal(column.Type, "varchar(255)");
  assert.equal(column.Null, "YES");

  // The API works again with the restored column.
  const page = await listExpenses();
  assert.equal(page.totalExpenses, 4);
  assert.equal(page.summary.totalAmount, "438.94");
});
