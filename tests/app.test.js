"use strict";

// Load local DB credentials first, then force an isolated test database.
// This prevents the suite from touching the real expense_tracker database.
require("dotenv").config();
process.env.NODE_ENV = "test";
process.env.DB_NAME = process.env.TEST_DB_NAME || "expense_tracker_test";
process.env.JWT_SECRET =
  process.env.TEST_JWT_SECRET ||
  "test_only_jwt_secret_at_least_32_characters_long";
process.env.JWT_EXPIRES_IN = "1h";
// Many test users sign up and log in from the same IP. Raise the limiter
// threshold so auth coverage is not blocked by the production default.
process.env.AUTH_RATE_LIMIT_MAX = "10000";

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const mysql = require("mysql2/promise");
const app = require("../app");
const { sequelize, initializeDatabase } = require("../config/database");
const User = require("../models/user");
const Expense = require("../models/expense");

const TEST_DB_NAME = process.env.DB_NAME;
const JWT_SECRET = process.env.JWT_SECRET;
const JWT_ALGORITHM = "HS256";

let server;
let baseUrl;
let emailCounter = 0;
let runId = `${Date.now()}`;

function makeEmail(prefix = "user") {
  emailCounter += 1;
  return `${prefix}.${runId}.${emailCounter}@example.com`;
}

async function ensureTestDatabase() {
  if (!/^[A-Za-z0-9_]+$/.test(TEST_DB_NAME)) {
    throw new Error("TEST_DB_NAME may only contain letters, numbers and underscores.");
  }

  const connectionOptions = {
    host: process.env.DB_HOST || "localhost",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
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
    if (error.code !== "ER_BAD_DB_ERROR") {
      throw error;
    }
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

async function startHttpServer() {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
}

async function stopHttpServer() {
  if (!server) return;

  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  server = null;
}

function createCookieJar(initialCookies = {}) {
  const cookies = new Map(Object.entries(initialCookies));

  function addCookiesFromResponse(response) {
    const setCookieHeaders =
      typeof response.headers.getSetCookie === "function"
        ? response.headers.getSetCookie()
        : [];

    for (const cookieHeader of setCookieHeaders) {
      const pair = cookieHeader.split(";")[0];
      const eqIndex = pair.indexOf("=");
      if (eqIndex === -1) continue;
      cookies.set(pair.slice(0, eqIndex), pair.slice(eqIndex + 1));
    }
  }

  async function fetchWithCookies(url, options = {}) {
    const cookieHeader = [...cookies.entries()]
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
    const headers = { ...(options.headers || {}) };

    if (!headers.Cookie && cookieHeader) {
      headers.Cookie = cookieHeader;
    }

    const response = await fetch(url, { ...options, headers });
    addCookiesFromResponse(response);
    return response;
  }

  return {
    fetchWithCookies,
    getCookie(name) {
      return cookies.get(name);
    },
    setCookie(name, value) {
      cookies.set(name, value);
    },
    clearCookies() {
      cookies.clear();
    },
  };
}

function makeJwt(payload, options = {}) {
  return jwt.sign(payload, options.secret || JWT_SECRET, {
    expiresIn: options.expiresIn || "1h",
    algorithm: JWT_ALGORITHM,
  });
}

async function signup(jar, body) {
  return jar.fetchWithCookies(`${baseUrl}/user/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function login(jar, body) {
  return jar.fetchWithCookies(`${baseUrl}/user/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function getCsrfToken(jar) {
  const response = await jar.fetchWithCookies(`${baseUrl}/api/csrf-token`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(body.csrfToken);
  return body.csrfToken;
}

async function addExpense(jar, body, options = {}) {
  const headers = { "Content-Type": "application/json" };
  const csrfToken = options.csrfToken || (await getCsrfToken(jar));
  if (options.skipCsrf !== true) {
    headers["X-CSRF-Token"] = options.wrongCsrf ? "wrong-token" : csrfToken;
  }

  return jar.fetchWithCookies(`${baseUrl}/expense/add-expense`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

async function getExpenses(jar) {
  return jar.fetchWithCookies(`${baseUrl}/expense/get-expenses`);
}

async function deleteExpense(jar, id, options = {}) {
  const headers = { "Content-Type": "application/json" };
  const csrfToken = options.csrfToken || (await getCsrfToken(jar));
  if (options.skipCsrf !== true) {
    headers["X-CSRF-Token"] = csrfToken;
  }

  return jar.fetchWithCookies(`${baseUrl}/expense/delete-expense/${id}`, {
    method: "DELETE",
    headers,
  });
}

async function createLoggedInUser(prefix) {
  const jar = createCookieJar();
  const email = makeEmail(prefix);
  const password = "ExamplePassword123";

  const signupResponse = await signup(jar, {
    name: `User ${prefix}`,
    email,
    password,
  });
  assert.equal(signupResponse.status, 201);

  const loginResponse = await login(jar, { email, password });
  assert.equal(loginResponse.status, 200);

  const user = await User.findOne({ where: { email } });
  assert.ok(user);

  return { jar, user, email, password };
}

function tamperPayload(token) {
  const [header, payload, signature] = token.split(".");
  const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  data.userId = Number(data.userId) + 1;
  const tampered = Buffer.from(JSON.stringify(data)).toString("base64url");
  return `${header}.${tampered}.${signature}`;
}

before(async () => {
  await ensureTestDatabase();
  await initializeDatabase();
  await startHttpServer();
});

after(async () => {
  await stopHttpServer();
  await sequelize.close();
});

describe("Database schema and relationships", () => {
  test("expenses table uses DECIMAL amount and required owner columns", async () => {
    const [columns] = await sequelize.query(`
      SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE, NUMERIC_PRECISION, NUMERIC_SCALE
      FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'expenses'
    `);

    const byName = Object.fromEntries(columns.map((column) => [column.COLUMN_NAME, column]));

    assert.equal(byName.amount.DATA_TYPE, "decimal");
    assert.equal(Number(byName.amount.NUMERIC_PRECISION), 12);
    assert.equal(Number(byName.amount.NUMERIC_SCALE), 2);
    assert.equal(byName.amount.IS_NULLABLE, "NO");
    assert.equal(byName.description.IS_NULLABLE, "NO");
    assert.equal(byName.category.IS_NULLABLE, "NO");
    assert.equal(byName.user_id.IS_NULLABLE, "NO");
  });

  test("expenses.user_id has a foreign key to users.id and an index", async () => {
    const [foreignKeys] = await sequelize.query(`
      SELECT COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
      FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'expenses'
        AND COLUMN_NAME = 'user_id'
        AND REFERENCED_TABLE_NAME IS NOT NULL
    `);

    assert.equal(foreignKeys.length, 1);
    assert.equal(foreignKeys[0].REFERENCED_TABLE_NAME, "users");
    assert.equal(foreignKeys[0].REFERENCED_COLUMN_NAME, "id");

    const [indexes] = await sequelize.query("SHOW INDEX FROM expenses");
    assert.ok(indexes.some((index) => index.Column_name === "user_id"));
  });

  test("there are no unowned expenses in the isolated test database", async () => {
    const [rows] = await sequelize.query(
      "SELECT COUNT(*) AS unownedCount FROM expenses WHERE user_id IS NULL"
    );
    assert.equal(Number(rows[0].unownedCount), 0);
  });

  test("User and Expense associations are one-to-many", () => {
    assert.ok(User.associations.expenses);
    assert.equal(User.associations.expenses.associationType, "HasMany");
    assert.ok(Expense.associations.user);
    assert.equal(Expense.associations.user.associationType, "BelongsTo");
    assert.equal(User.associations.expenses.foreignKey, "userId");
    assert.equal(Expense.associations.user.foreignKey, "userId");
  });
});

describe("Authentication", () => {
  test("POST /user/signup hashes the password and trims/normalizes input", async () => {
    const jar = createCookieJar();
    const email = makeEmail("signup");
    const password = "ExamplePassword123";

    const response = await signup(jar, {
      name: "  Test User  ",
      email: email.toUpperCase(),
      password,
    });
    const body = await response.json();

    assert.equal(response.status, 201);
    assert.equal(body.message, "User created successfully");
    assert.deepEqual(Object.keys(body.user).sort(), ["email", "id", "name"]);
    assert.equal(body.user.name, "Test User");
    assert.equal(body.user.email, email);
    assert.ok(!JSON.stringify(body).includes(password));

    const storedUser = await User.findOne({ where: { email } });
    assert.ok(storedUser);
    assert.notEqual(storedUser.password, password);
    assert.equal(await bcrypt.compare(password, storedUser.password), true);
  });

  test("POST /user/signup rejects duplicate email case-insensitively", async () => {
    const jar = createCookieJar();
    const email = makeEmail("duplicate");
    const body = { name: "First User", email, password: "ExamplePassword123" };

    assert.equal((await signup(jar, body)).status, 201);

    const duplicate = await signup(jar, {
      ...body,
      name: "Second User",
      email: email.toUpperCase(),
    });
    const duplicateBody = await duplicate.json();

    assert.equal(duplicate.status, 409);
    assert.equal(duplicateBody.message, "Email already registered");
  });

  test("POST /user/signup reports missing/invalid fields", async () => {
    const jar = createCookieJar();

    assert.equal((await signup(jar, {})).status, 400);
    assert.equal(
      (
        await signup(jar, {
          name: "Test User",
          email: "not-an-email",
          password: "ExamplePassword123",
        })
      ).status,
      400
    );
    assert.equal(
      (
        await signup(jar, {
          name: "Test User",
          email: makeEmail("short"),
          password: "short",
        })
      ).status,
      400
    );
  });

  test("POST /user/login verifies bcrypt and sets a non-sensitive JWT", async () => {
    const jar = createCookieJar();
    const email = makeEmail("login");
    const password = "ExamplePassword123";

    await signup(jar, { name: "Login User", email, password });

    const response = await login(jar, {
      email: email.toUpperCase(),
      password,
    });
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.message, "Login successful");
    assert.deepEqual(Object.keys(body.user).sort(), ["email", "id", "name"]);
    assert.equal(body.user.email, email);
    assert.ok(!JSON.stringify(body).includes(password));

    const token = jar.getCookie("token");
    assert.ok(token);
    assert.ok(jar.getCookie("csrf_token"));

    const decoded = jwt.verify(token, JWT_SECRET, {
      algorithms: [JWT_ALGORITHM],
    });
    assert.equal(decoded.userId, body.user.id);
    assert.equal(decoded.password, undefined);
    assert.equal(decoded.email, undefined);
    assert.ok(decoded.exp > decoded.iat);
  });

  test("POST /user/login rejects incorrect credentials without a token", async () => {
    const jar = createCookieJar();
    const email = makeEmail("wrongpass");
    await signup(jar, { name: "Wrong Pass", email, password: "CorrectPass123" });

    const wrongPassword = await login(jar, {
      email,
      password: "WrongPass123",
    });
    assert.equal(wrongPassword.status, 401);
    assert.equal((await wrongPassword.json()).message, "Invalid email or password.");
    assert.equal(jar.getCookie("token"), undefined);

    const unknownEmail = await login(jar, {
      email: makeEmail("unknown"),
      password: "anypassword123",
    });
    assert.equal(unknownEmail.status, 401);
    assert.equal((await unknownEmail.json()).message, "Invalid email or password.");
    assert.equal(jar.getCookie("token"), undefined);
  });

  test("POST /user/login validates required fields", async () => {
    const jar = createCookieJar();
    const missing = await login(jar, {});
    assert.equal(missing.status, 400);
    assert.equal((await missing.json()).message, "Email is required.");

    const noPassword = await login(jar, { email: makeEmail("nopass") });
    assert.equal(noPassword.status, 400);
    assert.equal((await noPassword.json()).message, "Password is required.");
  });

  test("protected dashboard rejects missing JWT", async () => {
    const jar = createCookieJar();
    const response = await jar.fetchWithCookies(`${baseUrl}/expense/dashboard`);
    assert.equal(response.status, 401);
  });

  test("protected dashboard rejects malformed, expired, tampered, and wrongly signed JWTs", async () => {
    const { user } = await createLoggedInUser("jwtcases");
    const validToken = makeJwt({ userId: user.id });

    const cases = [
      "not-a-jwt",
      makeJwt({ userId: user.id }, { expiresIn: "-1h" }),
      tamperPayload(validToken),
      makeJwt({ userId: user.id }, { secret: "different_secret_with_32_characters_min" }),
    ];

    for (const token of cases) {
      const jar = createCookieJar({ token });
      const response = await jar.fetchWithCookies(`${baseUrl}/expense/dashboard`);
      assert.equal(response.status, 401);
    }
  });

  test("JWT for a nonexistent user is rejected", async () => {
    const jar = createCookieJar({ token: makeJwt({ userId: 2147483647 }) });
    const response = await jar.fetchWithCookies(`${baseUrl}/expense/dashboard`);
    assert.equal(response.status, 401);
  });

  test("valid JWT can access the protected dashboard", async () => {
    const { jar } = await createLoggedInUser("dashboard");
    const response = await jar.fetchWithCookies(`${baseUrl}/expense/dashboard`);
    const html = await response.text();

    assert.equal(response.status, 200);
    assert.match(html, /Expense Tracker/);
    assert.match(html, /Your Expenses/);
  });

  test("static middleware cannot bypass dashboard authentication", async () => {
    const jar = createCookieJar();

    for (const path of ["/expense.html", "/views/expense.html"]) {
      const response = await jar.fetchWithCookies(`${baseUrl}${path}`);
      assert.equal(response.status, 404);
    }
  });

  test("POST /user/logout clears auth cookies and revokes cookie-based access", async () => {
    const { jar } = await createLoggedInUser("logout");
    assert.ok(jar.getCookie("token"));

    const response = await jar.fetchWithCookies(`${baseUrl}/user/logout`, {
      method: "POST",
    });
    assert.equal(response.status, 200);

    assert.equal(jar.getCookie("token"), "");
    assert.equal(jar.getCookie("csrf_token"), "");

    const dashboard = await jar.fetchWithCookies(`${baseUrl}/expense/dashboard`);
    assert.equal(dashboard.status, 401);
  });

  test("CSRF endpoint returns the same token it stores, and CSRF is enforced", async () => {
    const { jar } = await createLoggedInUser("csrf");
    const csrfToken = await getCsrfToken(jar);

    assert.equal(jar.getCookie("csrf_token"), csrfToken);

    const rejected = await addExpense(
      jar,
      { amount: "10.00", description: "No CSRF", category: "Food" },
      { skipCsrf: true }
    );
    assert.equal(rejected.status, 403);
    assert.equal((await rejected.json()).message, "CSRF token mismatch.");

    const wrong = await addExpense(
      jar,
      { amount: "10.00", description: "Wrong CSRF", category: "Food" },
      { wrongCsrf: true }
    );
    assert.equal(wrong.status, 403);

    const accepted = await addExpense(jar, {
      amount: "10.00",
      description: "Correct CSRF",
      category: "Food",
    });
    assert.equal(accepted.status, 201);
  });
});

describe("Expense API", () => {
  let jar;
  let user;

  before(async () => {
    const created = await createLoggedInUser("expense");
    jar = created.jar;
    user = created.user;
  });

  test("POST /expense/add-expense persists an expense for the authenticated user", async () => {
    const response = await addExpense(jar, {
      amount: "250.00",
      description: "Lunch",
      category: "Food",
    });
    const body = await response.json();

    assert.equal(response.status, 201);
    assert.equal(body.message, "Expense added successfully.");
    assert.equal(body.expense.amount, 250);
    assert.equal(body.expense.description, "Lunch");
    assert.equal(body.expense.category, "Food");
    assert.equal(body.expense.userId, undefined);

    const stored = await Expense.findByPk(body.expense.id);
    assert.ok(stored);
    assert.equal(stored.userId, user.id);
    assert.equal(Number(stored.amount), 250);
  });

  test("POST /expense/add-expense validates amount", async () => {
    const cases = [
      [{ description: "Missing", category: "Food" }, "Amount is required."],
      [
        { amount: "0.00", description: "Zero", category: "Food" },
        "Amount must be greater than zero.",
      ],
      [
        { amount: "-50.00", description: "Negative", category: "Food" },
        "Amount must be a positive number with up to two decimal places.",
      ],
      [
        { amount: "10.123", description: "Precision", category: "Food" },
        "Amount must be a positive number with up to two decimal places.",
      ],
      [
        { amount: "999999999999.99", description: "Too large", category: "Food" },
        "Amount is too large.",
      ],
    ];

    for (const [payload, expectedMessage] of cases) {
      const response = await addExpense(jar, payload);
      assert.equal(response.status, 400);
      assert.equal((await response.json()).message, expectedMessage);
    }
  });

  test("POST /expense/add-expense validates description and category", async () => {
    const cases = [
      [
        { amount: "10.00", description: "", category: "Food" },
        "Description is required.",
      ],
      [
        {
          amount: "10.00",
          description: "a".repeat(256),
          category: "Food",
        },
        "Description must be at most 255 characters.",
      ],
      [
        { amount: "10.00", description: "Bad category", category: "Nope" },
        "Invalid category selected.",
      ],
      [
        { amount: "10.00", description: "Missing category" },
        "Category is required.",
      ],
    ];

    for (const [payload, expectedMessage] of cases) {
      const response = await addExpense(jar, payload);
      assert.equal(response.status, 400);
      assert.equal((await response.json()).message, expectedMessage);
    }
  });

  test("GET /expense/get-expenses returns only this user's expenses newest first", async () => {
    await addExpense(jar, {
      amount: "20.00",
      description: "Newest expense",
      category: "Travel",
    });

    const response = await getExpenses(jar);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.ok(Array.isArray(body.expenses));
    assert.ok(body.expenses.length >= 2);
    assert.equal(body.expenses[0].description, "Newest expense");

    const stored = await Expense.findAll({ where: { userId: user.id } });
    assert.equal(body.expenses.length, stored.length);
  });

  test("GET /expense/get-expenses returns an empty array for a new user", async () => {
    const { jar: freshJar } = await createLoggedInUser("empty");
    const response = await getExpenses(freshJar);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.deepEqual(body.expenses, []);
  });

  test("DELETE /expense/delete-expense/:id deletes only the owner's expense", async () => {
    const addResponse = await addExpense(jar, {
      amount: "100.00",
      description: "To be deleted",
      category: "Travel",
    });
    const addBody = await addResponse.json();
    const expenseId = addBody.expense.id;

    const deleteResponse = await deleteExpense(jar, expenseId);
    assert.equal(deleteResponse.status, 200);
    assert.equal(
      (await deleteResponse.json()).message,
      "Expense deleted successfully."
    );
    assert.equal(await Expense.count({ where: { id: expenseId } }), 0);
  });

  test("DELETE returns 404 for nonexistent and invalid IDs", async () => {
    const missing = await deleteExpense(jar, 99999999);
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).message, "Expense not found.");

    const invalid = await deleteExpense(jar, "not-a-number");
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).message, "Invalid expense ID.");
  });

  test("unauthenticated expense requests return 401", async () => {
    const anonymous = createCookieJar();

    assert.equal(
      (
        await anonymous.fetchWithCookies(`${baseUrl}/expense/get-expenses`)
      ).status,
      401
    );
    assert.equal(
      (
        await anonymous.fetchWithCookies(`${baseUrl}/expense/add-expense`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            amount: "10.00",
            description: "No auth",
            category: "Food",
          }),
        })
      ).status,
      401
    );
    assert.equal(
      (
        await anonymous.fetchWithCookies(
          `${baseUrl}/expense/delete-expense/1`,
          { method: "DELETE" }
        )
      ).status,
      401
    );
  });
});

describe("Multi-user security", () => {
  let jarA;
  let jarB;
  let userA;
  let userB;
  let userAExpenses = [];
  let userBExpenses = [];

  before(async () => {
    const a = await createLoggedInUser("usera");
    const b = await createLoggedInUser("userb");
    jarA = a.jar;
    jarB = b.jar;
    userA = a.user;
    userB = b.user;

    for (const payload of [
      { amount: "50.00", description: "A Food", category: "Food" },
      { amount: "100.00", description: "A Travel", category: "Travel" },
    ]) {
      const response = await addExpense(jarA, payload);
      assert.equal(response.status, 201);
      userAExpenses.push((await response.json()).expense);
    }

    for (const payload of [
      { amount: "75.00", description: "B Shopping", category: "Shopping" },
      { amount: "200.00", description: "B Rent", category: "Rent" },
    ]) {
      const response = await addExpense(jarB, payload);
      assert.equal(response.status, 201);
      userBExpenses.push((await response.json()).expense);
    }
  });

  test("database rows belong to the correct users", async () => {
    const rowA = await Expense.findByPk(userAExpenses[0].id);
    const rowB = await Expense.findByPk(userBExpenses[0].id);

    assert.equal(rowA.userId, userA.id);
    assert.equal(rowB.userId, userB.id);
    assert.notEqual(rowA.userId, rowB.userId);
  });

  test("User A retrieves only User A's expenses", async () => {
    const response = await getExpenses(jarA);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.ok(body.expenses.some((expense) => expense.description === "A Food"));
    assert.ok(!body.expenses.some((expense) => expense.description === "B Shopping"));
    assert.ok(!body.expenses.some((expense) => expense.description === "B Rent"));
  });

  test("User B retrieves only User B's expenses", async () => {
    const response = await getExpenses(jarB);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.ok(body.expenses.some((expense) => expense.description === "B Shopping"));
    assert.ok(!body.expenses.some((expense) => expense.description === "A Food"));
    assert.ok(!body.expenses.some((expense) => expense.description === "A Travel"));
  });

  test("User A cannot delete User B's expense; B's row remains", async () => {
    const expenseId = userBExpenses[0].id;
    const response = await deleteExpense(jarA, expenseId);

    assert.equal(response.status, 404);
    assert.equal((await response.json()).message, "Expense not found.");
    assert.equal(await Expense.count({ where: { id: expenseId } }), 1);
  });

  test("User B cannot delete User A's expense; A's row remains", async () => {
    const expenseId = userAExpenses[0].id;
    const response = await deleteExpense(jarB, expenseId);

    assert.equal(response.status, 404);
    assert.equal((await response.json()).message, "Expense not found.");
    assert.equal(await Expense.count({ where: { id: expenseId } }), 1);
  });

  test("a forged userId cannot override the authenticated identity", async () => {
    const response = await addExpense(jarA, {
      amount: "10.00",
      description: "Forged userId",
      category: "Food",
      userId: userB.id,
    });
    assert.equal(response.status, 201);

    const body = await response.json();
    const stored = await Expense.findByPk(body.expense.id);
    assert.equal(stored.userId, userA.id);
    assert.notEqual(stored.userId, userB.id);

    const userBResponse = await getExpenses(jarB);
    const userBBody = await userBResponse.json();
    assert.ok(
      !userBBody.expenses.some((expense) => expense.description === "Forged userId")
    );
  });

  test("users can delete their own expenses", async () => {
    const ownA = await addExpense(jarA, {
      amount: "5.00",
      description: "A own delete",
      category: "Other",
    });
    const ownABody = await ownA.json();
    assert.equal((await deleteExpense(jarA, ownABody.expense.id)).status, 200);

    const ownB = await addExpense(jarB, {
      amount: "6.00",
      description: "B own delete",
      category: "Other",
    });
    const ownBBody = await ownB.json();
    assert.equal((await deleteExpense(jarB, ownBBody.expense.id)).status, 200);
  });
});

describe("Persistence", () => {
  test("expenses survive a refresh-style re-fetch and an HTTP server restart", async () => {
    const { jar, user } = await createLoggedInUser("persistence");

    const addResponse = await addExpense(jar, {
      amount: "321.45",
      description: "Persistent expense",
      category: "Utilities",
    });
    assert.equal(addResponse.status, 201);

    const refreshResponse = await getExpenses(jar);
    const refreshBody = await refreshResponse.json();
    assert.ok(
      refreshBody.expenses.some(
        (expense) => expense.description === "Persistent expense"
      )
    );

    await stopHttpServer();
    await startHttpServer();

    const afterRestart = await getExpenses(jar);
    const afterRestartBody = await afterRestart.json();
    const persisted = afterRestartBody.expenses.find(
      (expense) => expense.description === "Persistent expense"
    );

    assert.ok(persisted);
    const stored = await Expense.findByPk(persisted.id);
    assert.equal(stored.userId, user.id);
  });
});
