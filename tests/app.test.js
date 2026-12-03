"use strict";

// Load local DB credentials first, then force an isolated test database.
// This prevents the suite from touching the real expense_tracker database.
require("dotenv").config();
process.env.NODE_ENV = "test";
process.env.DB_NAME = "expense_tracker";
process.env.TEST_DB_NAME = process.env.TEST_DB_NAME || "expense_tracker_test";
// Fail safely if test database matches application database
if (process.env.TEST_DB_NAME === process.env.DB_NAME) {
  throw new Error("TEST_DB_NAME must not be the same as DB_NAME. Configure a separate test database.");
}
process.env.JWT_SECRET =
  process.env.TEST_JWT_SECRET ||
  "test_only_jwt_secret_at_least_32_characters_long";
process.env.JWT_EXPIRES_IN = "1h";
// Many test users sign up and log in from the same IP. Raise the limiter
// threshold so auth coverage is not blocked by the production default.
process.env.AUTH_RATE_LIMIT_MAX = "10000";

// Deterministic Sandbox test configuration. Provider calls are stubbed in the
// payment tests; these values also exercise real webhook HMAC verification.
process.env.CASHFREE_ENVIRONMENT = "SANDBOX";
process.env.CASHFREE_CLIENT_ID = "test_cashfree_client_id";
process.env.CASHFREE_CLIENT_SECRET = "test_cashfree_client_secret";
process.env.CASHFREE_CUSTOMER_PHONE = "9999999999";
process.env.PREMIUM_PRICE = "499.00";
process.env.PREMIUM_CURRENCY = "INR";

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const mysql = require("mysql2");
const app = require("../app");
const { sequelize, initializeDatabase } = require("../config/database");
const User = require("../models/user");
const Expense = require("../models/expense");
const Order = require("../models/order");
const cashfreeService = require("../services/cashfree");

const TEST_DB_NAME = process.env.TEST_DB_NAME;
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
    host: process.env.TEST_DB_HOST || "127.0.0.1",
    port: Number(process.env.TEST_DB_PORT || 3306),
    user: process.env.TEST_DB_USER || "expense_test",
    password: process.env.TEST_DB_PASSWORD || "",
    allowPublicKeyRetrieval: true,
  };

  try {
    const existing = await mysql.createConnection({
      ...connectionOptions,
      database: TEST_DB_NAME,
    });
    await existing.promise().query("SELECT 1");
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

async function getPremiumStatus(jar) {
  return jar.fetchWithCookies(`${baseUrl}/api/premium/status`);
}

async function createPremiumOrder(jar, options = {}) {
  const headers = { "Content-Type": "application/json" };
  if (options.skipCsrf !== true) {
    headers["X-CSRF-Token"] =
      options.csrfToken || (await getCsrfToken(jar));
  }

  return jar.fetchWithCookies(`${baseUrl}/api/premium/orders`, {
    method: "POST",
    headers,
    body: JSON.stringify(options.body || {}),
  });
}

async function verifyPremiumOrder(jar, orderId, options = {}) {
  const headers = { "Content-Type": "application/json" };
  if (options.skipCsrf !== true) {
    headers["X-CSRF-Token"] =
      options.csrfToken || (await getCsrfToken(jar));
  }

  return jar.fetchWithCookies(
    `${baseUrl}/api/premium/orders/${encodeURIComponent(orderId)}/verify`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    }
  );
}

async function postCashfreeWebhook(rawBody, options = {}) {
  const headers = { "Content-Type": "application/json" };

  if (options.signature) {
    headers["x-webhook-signature"] = options.signature;
  }
  if (options.timestamp) {
    headers["x-webhook-timestamp"] = options.timestamp;
  }

  return fetch(`${baseUrl}/api/premium/webhook`, {
    method: "POST",
    headers,
    body: rawBody,
  });
}

function signWebhookBody(rawBody, timestamp) {
  return crypto
    .createHmac("sha256", process.env.CASHFREE_CLIENT_SECRET)
    .update(`${timestamp}${rawBody}`)
    .digest("base64");
}

function makeProviderPayment(merchantOrderId, overrides = {}) {
  return {
    cf_payment_id: "1000000001",
    order_id: merchantOrderId,
    payment_status: "SUCCESS",
    payment_amount: 499,
    payment_currency: "INR",
    payment_message: "Payment successful",
    ...overrides,
  };
}

function makeWebhookEvent(merchantOrderId, overrides = {}) {
  return JSON.stringify({
    type: "PAYMENT_SUCCESS_WEBHOOK",
    data: {
      order: { order_id: merchantOrderId },
      payment: {
        order_id: merchantOrderId,
        payment_status: "SUCCESS",
        payment_amount: 499,
        payment_currency: "INR",
        ...overrides,
      },
    },
  });
}

async function createOrderWithStub(jar) {
  const state = {
    calls: [],
    cashfreeOrderId: `cf_order_${Date.now()}`,
    paymentSessionId: `session_${Date.now()}_${emailCounter}`,
  };

  const response = await withCashfreeStubs(
    {
      createOrder: async (request) => {
        state.calls.push(request);
        return {
          cashfreeOrderId: state.cashfreeOrderId,
          paymentSessionId: state.paymentSessionId,
          providerOrderStatus: "ACTIVE",
        };
      },
    },
    () => createPremiumOrder(jar)
  );

  assert.equal(response.status, 201);
  const body = await response.json();
  state.body = body;
  state.order = await Order.findByPk(body.order.id);
  assert.ok(state.order);

  return state;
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

describe("Premium payment schema", () => {
  test("users have non-null premium state and activation timestamp columns", async () => {
    const [columns] = await sequelize.query(`
      SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE, COLUMN_DEFAULT
      FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users'
    `);
    const byName = Object.fromEntries(
      columns.map((column) => [column.COLUMN_NAME, column])
    );

    assert.equal(byName.is_premium.IS_NULLABLE, "NO");
    assert.equal(String(byName.is_premium.COLUMN_DEFAULT), "0");
    assert.equal(byName.premium_activated_at.IS_NULLABLE, "YES");
  });

  test("orders table has owner, amount, status, provider IDs and indexes", async () => {
    const [columns] = await sequelize.query(`
      SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE, NUMERIC_PRECISION, NUMERIC_SCALE, COLUMN_TYPE
      FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders'
    `);
    const byName = Object.fromEntries(
      columns.map((column) => [column.COLUMN_NAME, column])
    );

    assert.equal(byName.amount.DATA_TYPE, "decimal");
    assert.equal(Number(byName.amount.NUMERIC_PRECISION), 12);
    assert.equal(Number(byName.amount.NUMERIC_SCALE), 2);
    assert.equal(byName.amount.IS_NULLABLE, "NO");
    assert.equal(byName.user_id.IS_NULLABLE, "NO");
    assert.equal(byName.merchant_order_id.IS_NULLABLE, "NO");
    assert.equal(byName.currency.IS_NULLABLE, "NO");
    assert.equal(byName.status.IS_NULLABLE, "NO");
    assert.match(byName.status.COLUMN_TYPE, /PENDING/);
    assert.match(byName.status.COLUMN_TYPE, /SUCCESSFUL/);
    assert.match(byName.status.COLUMN_TYPE, /FAILED/);
    assert.equal(byName.cashfree_order_id.IS_NULLABLE, "YES");
    assert.equal(byName.payment_session_id.IS_NULLABLE, "YES");
    assert.equal(byName.cashfree_payment_id.IS_NULLABLE, "YES");
    assert.equal(byName.failure_reason.IS_NULLABLE, "YES");
    assert.ok(byName.created_at);
    assert.ok(byName.updated_at);

    const [foreignKeys] = await sequelize.query(`
      SELECT REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
      FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'orders'
        AND COLUMN_NAME = 'user_id'
        AND REFERENCED_TABLE_NAME IS NOT NULL
    `);
    assert.equal(foreignKeys.length, 1);
    assert.equal(foreignKeys[0].REFERENCED_TABLE_NAME, "users");
    assert.equal(foreignKeys[0].REFERENCED_COLUMN_NAME, "id");

    const [indexes] = await sequelize.query("SHOW INDEX FROM orders");
    const merchantIndex = indexes.find(
      (index) => index.Column_name === "merchant_order_id"
    );
    assert.ok(merchantIndex);
    assert.equal(Number(merchantIndex.Non_unique), 0);
    assert.ok(indexes.some((index) => index.Column_name === "user_id"));
    assert.ok(indexes.some((index) => index.Column_name === "status"));

    assert.ok(User.associations.orders);
    assert.equal(User.associations.orders.associationType, "HasMany");
    assert.ok(Order.associations.user);
    assert.equal(Order.associations.user.associationType, "BelongsTo");
    assert.equal(User.associations.orders.foreignKey, "userId");
    assert.equal(Order.associations.user.foreignKey, "userId");
  });
});

describe("Premium membership payments", () => {
  test("premium status is authenticated, server-priced and secret-free", async () => {
    const { jar, user } = await createLoggedInUser("premium-status");

    const unauthenticated = await fetch(`${baseUrl}/api/premium/status`);
    assert.equal(unauthenticated.status, 401);

    const response = await getPremiumStatus(jar);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.isPremium, false);
    assert.deepEqual(body.price, { amount: "499.00", currency: "INR" });
    assert.equal(body.environment, "SANDBOX");
    assert.equal(body.paymentsEnabled, true);
    assert.ok(!JSON.stringify(body).includes(process.env.CASHFREE_CLIENT_SECRET));

    const profileResponse = await jar.fetchWithCookies(
      `${baseUrl}/user/profile`
    );
    assert.equal(profileResponse.status, 200);
    const profile = await profileResponse.json();
    assert.deepEqual(Object.keys(profile.user).sort(), [
      "email",
      "id",
      "isPremium",
      "name",
    ]);
    assert.deepEqual(profile.user, {
      id: user.id,
      name: user.name,
      email: user.email,
      isPremium: false,
    });

    const meResponse = await jar.fetchWithCookies(`${baseUrl}/api/me`);
    const me = await meResponse.json();
    assert.equal(me.user.isPremium, false);
    assert.deepEqual(Object.keys(me.user).sort(), [
      "email",
      "id",
      "isPremium",
      "name",
    ]);
  });

  test("expenses keep working when Cashfree credentials are absent", async () => {
    const saved = {
      clientId: process.env.CASHFREE_CLIENT_ID,
      clientSecret: process.env.CASHFREE_CLIENT_SECRET,
    };

    delete process.env.CASHFREE_CLIENT_ID;
    delete process.env.CASHFREE_CLIENT_SECRET;

    try {
      const { jar } = await createLoggedInUser("payments-disabled");

      const statusResponse = await getPremiumStatus(jar);
      const statusBody = await statusResponse.json();
      assert.equal(statusBody.paymentsEnabled, false);
      assert.deepEqual(statusBody.price, { amount: "499.00", currency: "INR" });

      const orderResponse = await createPremiumOrder(jar);
      assert.equal(orderResponse.status, 503);
      assert.equal(
        (await orderResponse.json()).message,
        "Payments are temporarily unavailable."
      );

      const addResponse = await addExpense(jar, {
        amount: "12.50",
        description: "Expense without payment credentials",
        category: "Food",
      });
      assert.equal(addResponse.status, 201);

      const expensesResponse = await getExpenses(jar);
      const expensesBody = await expensesResponse.json();
      assert.ok(
        expensesBody.expenses.some(
          (expense) => expense.description === "Expense without payment credentials"
        )
      );
    } finally {
      process.env.CASHFREE_CLIENT_ID = saved.clientId;
      process.env.CASHFREE_CLIENT_SECRET = saved.clientSecret;
    }
  });

  test("order creation persists PENDING before checkout and reuses an active attempt", async () => {
    const { jar, user } = await createLoggedInUser("premium-create");
    const calls = [];
    let responseBody;

    const response = await withCashfreeStubs(
      {
        createOrder: async (request) => {
          calls.push(request);
          return {
            cashfreeOrderId: "cf_order_create_1",
            paymentSessionId: "session_create_1",
            providerOrderStatus: "ACTIVE",
          };
        },
      },
      () =>
        createPremiumOrder(jar, {
          body: {
            amount: "1.00",
            currency: "USD",
            userId: 999999,
            isPremium: true,
          },
        })
    );

    assert.equal(response.status, 201);
    responseBody = await response.json();
    assert.equal(responseBody.message, "Payment order created.");
    assert.equal(responseBody.order.status, "PENDING");
    assert.equal(Number(responseBody.order.amount), 499);
    assert.equal(responseBody.order.currency, "INR");
    assert.equal(responseBody.order.paymentSessionId, "session_create_1");
    assert.equal(responseBody.order.cashfreeOrderId, "cf_order_create_1");

    assert.equal(calls.length, 1);
    assert.equal(calls[0].amount, "499.00");
    assert.equal(calls[0].currency, "INR");
    assert.equal(calls[0].customer.id, user.id);
    assert.equal(calls[0].customer.name, user.name);
    assert.equal(calls[0].customer.email, user.email);

    const stored = await Order.findByPk(responseBody.order.id);
    assert.equal(stored.userId, user.id);
    assert.equal(stored.status, "PENDING");
    assert.equal(Number(stored.amount), 499);
    assert.equal(stored.currency, "INR");
    assert.equal(stored.paymentSessionId, "session_create_1");

    const reused = await createPremiumOrder(jar);
    assert.equal(reused.status, 201);
    const reusedBody = await reused.json();
    assert.equal(reusedBody.message, "Existing payment order reused.");
    assert.equal(reusedBody.order.id, responseBody.order.id);
    assert.equal(calls.length, 1);
    assert.equal(await Order.count({ where: { userId: user.id } }), 1);
  });

  test("provider order failures are persisted as FAILED without exposing details", async () => {
    const { jar, user } = await createLoggedInUser("premium-provider-failure");

    const response = await withCashfreeStubs(
      {
        createOrder: async () => {
          const error = new Error("provider exploded with secret details");
          error.code = "PROVIDER_UNAVAILABLE";
          throw error;
        },
      },
      () => createPremiumOrder(jar)
    );

    assert.equal(response.status, 502);
    const body = await response.json();
    assert.equal(body.message, "Unable to start the payment. Please try again.");
    assert.ok(!JSON.stringify(body).includes("provider exploded"));

    const orders = await Order.findAll({ where: { userId: user.id } });
    assert.equal(orders.length, 1);
    assert.equal(orders[0].status, "FAILED");
    assert.equal(orders[0].paymentSessionId, null);
    assert.equal(orders[0].failureReason, "Cashfree order creation failed.");

    const refreshedUser = await User.findByPk(user.id);
    assert.equal(refreshedUser.isPremium, false);
  });

  test("a failed attempt is persisted and a later verified success activates premium", async () => {
    const { jar, user, email, password } = await createLoggedInUser(
      "premium-retry-success"
    );
    const created = await createOrderWithStub(jar);
    const merchantOrderId = created.order.merchantOrderId;

    const failedPayment = makeProviderPayment(merchantOrderId, {
      cf_payment_id: "cf_failed_1",
      payment_status: "FAILED",
      payment_message: "Card declined",
      error_details: { error_reason: "Insufficient funds" },
    });

    const failedResponse = await withCashfreeStubs(
      { fetchPayments: async () => [failedPayment] },
      () => verifyPremiumOrder(jar, created.order.id)
    );
    assert.equal(failedResponse.status, 200);
    const failedBody = await failedResponse.json();
    assert.equal(failedBody.status, "FAILED");
    assert.equal(failedBody.isPremium, false);
    assert.equal(failedBody.message, "TRANSACTION FAILED");
    assert.equal(failedBody.order.status, "FAILED");

    await created.order.reload();
    assert.equal(created.order.status, "FAILED");
    assert.equal(created.order.cashfreePaymentId, "cf_failed_1");
    assert.equal(created.order.failureReason, "Insufficient funds");

    const userAfterFailure = await User.findByPk(user.id);
    assert.equal(userAfterFailure.isPremium, false);
    assert.equal(userAfterFailure.premiumActivatedAt, null);

    const successPayment = makeProviderPayment(merchantOrderId, {
      cf_payment_id: "cf_success_2",
      payment_status: "SUCCESS",
      payment_message: "Payment successful",
    });

    const successResponse = await withCashfreeStubs(
      { fetchPayments: async () => [failedPayment, successPayment] },
      () => verifyPremiumOrder(jar, created.order.id)
    );
    assert.equal(successResponse.status, 200);
    const successBody = await successResponse.json();
    assert.equal(successBody.status, "SUCCESSFUL");
    assert.equal(successBody.isPremium, true);
    assert.equal(successBody.message, "Transaction successful");
    assert.equal(successBody.order.status, "SUCCESSFUL");

    await created.order.reload();
    assert.equal(created.order.status, "SUCCESSFUL");
    assert.equal(created.order.cashfreePaymentId, "cf_success_2");
    assert.equal(created.order.failureReason, null);

    const premiumUser = await User.findByPk(user.id);
    assert.equal(premiumUser.isPremium, true);
    assert.ok(premiumUser.premiumActivatedAt instanceof Date);
    const activatedAt = premiumUser.premiumActivatedAt.getTime();

    const profileResponse = await jar.fetchWithCookies(
      `${baseUrl}/user/profile`
    );
    const profile = await profileResponse.json();
    assert.equal(profile.user.isPremium, true);

    const statusResponse = await getPremiumStatus(jar);
    const statusBody = await statusResponse.json();
    assert.equal(statusBody.isPremium, true);

    const logoutResponse = await jar.fetchWithCookies(
      `${baseUrl}/user/logout`,
      { method: "POST" }
    );
    assert.equal(logoutResponse.status, 200);

    const freshJar = createCookieJar();
    assert.equal((await login(freshJar, { email, password })).status, 200);

    const freshProfile = await freshJar.fetchWithCookies(
      `${baseUrl}/user/profile`
    );
    assert.equal((await freshProfile.json()).user.isPremium, true);

    const orderCountBeforeRepurchase = await Order.count({
      where: { userId: user.id },
    });
    const repurchaseResponse = await withCashfreeStubs(
      {
        createOrder: async () => {
          throw new Error("A premium user must not reach the provider.");
        },
      },
      () => createPremiumOrder(freshJar)
    );
    assert.equal(repurchaseResponse.status, 409);
    assert.equal(
      (await repurchaseResponse.json()).message,
      "Premium membership is already active."
    );
    assert.equal(
      await Order.count({ where: { userId: user.id } }),
      orderCountBeforeRepurchase
    );

    const preservedResponse = await withCashfreeStubs(
      {
        fetchPayments: async () => {
          throw new Error("A settled success must not be re-evaluated.");
        },
      },
      () => verifyPremiumOrder(freshJar, created.order.id)
    );
    assert.equal(preservedResponse.status, 200);
    const preservedBody = await preservedResponse.json();
    assert.equal(preservedBody.status, "SUCCESSFUL");
    assert.equal(preservedBody.message, "Transaction successful");

    const finalUser = await User.findByPk(user.id);
    assert.equal(finalUser.isPremium, true);
    assert.equal(finalUser.premiumActivatedAt.getTime(), activatedAt);
  });

  test("empty, abandoned and uncertain attempts remain PENDING until proof arrives", async () => {
    const { jar, user } = await createLoggedInUser("premium-pending");
    const created = await createOrderWithStub(jar);
    const merchantOrderId = created.order.merchantOrderId;

    const attempts = [
      [],
      [
        makeProviderPayment(merchantOrderId, {
          cf_payment_id: "cf_pending_1",
          payment_status: "PENDING",
        }),
      ],
      [
        makeProviderPayment(merchantOrderId, {
          cf_payment_id: "cf_dropped_1",
          payment_status: "USER_DROPPED",
          payment_message: "Customer dropped at checkout",
        }),
      ],
      [
        makeProviderPayment(merchantOrderId, {
          cf_payment_id: "cf_wrong_amount",
          payment_amount: 1,
        }),
      ],
      new Error("provider timeout"),
    ];

    for (const attempt of attempts) {
      const response = await withCashfreeStubs(
        {
          fetchPayments: async () => {
            if (attempt instanceof Error) throw attempt;
            return attempt;
          },
        },
        () => verifyPremiumOrder(jar, created.order.id)
      );

      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.status, "PENDING");
      assert.equal(body.isPremium, false);
      assert.equal(body.message, "Payment is still processing.");
    }

    await created.order.reload();
    assert.equal(created.order.status, "PENDING");

    const refreshedUser = await User.findByPk(user.id);
    assert.equal(refreshedUser.isPremium, false);
  });

  test("premium mutations require auth and CSRF, and verification is owner-scoped", async () => {
    const userA = await createLoggedInUser("premium-owner-a");
    const userB = await createLoggedInUser("premium-owner-b");

    const noAuth = await fetch(`${baseUrl}/api/premium/orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": "anything",
      },
      body: JSON.stringify({}),
    });
    assert.equal(noAuth.status, 401);

    const noCsrf = await createPremiumOrder(userA.jar, {
      skipCsrf: true,
      body: { amount: "1.00", userId: userB.user.id },
    });
    assert.equal(noCsrf.status, 403);

    const invalidId = await verifyPremiumOrder(userA.jar, "not-an-order");
    assert.equal(invalidId.status, 400);
    assert.equal(
      (await invalidId.json()).message,
      "Invalid payment order ID."
    );

    const created = await createOrderWithStub(userA.jar);
    assert.equal(created.order.userId, userA.user.id);

    const crossUser = await verifyPremiumOrder(userB.jar, created.order.id);
    assert.equal(crossUser.status, 404);
    assert.equal(
      (await crossUser.json()).message,
      "Payment order not found."
    );

    assert.equal(
      await Order.count({ where: { userId: userB.user.id } }),
      0
    );
  });

  test("webhooks require a valid raw-body signature and never trust payload status", async () => {
    const { jar, user } = await createLoggedInUser("premium-webhook");
    const created = await createOrderWithStub(jar);
    const merchantOrderId = created.order.merchantOrderId;
    const rawBody = makeWebhookEvent(merchantOrderId);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = signWebhookBody(rawBody, timestamp);

    const forged = await postCashfreeWebhook(rawBody, {
      signature: "forged-signature",
      timestamp,
    });
    assert.equal(forged.status, 401);
    await created.order.reload();
    assert.equal(created.order.status, "PENDING");
    assert.equal((await User.findByPk(user.id)).isPremium, false);

    const missing = await postCashfreeWebhook(rawBody, {});
    assert.equal(missing.status, 401);

    const tamperedBody = rawBody.replace(
      '"payment_status":"SUCCESS"',
      '"payment_status":"FAILED"'
    );
    const tampered = await postCashfreeWebhook(tamperedBody, {
      signature,
      timestamp,
    });
    assert.equal(tampered.status, 401);

    const failedPayment = makeProviderPayment(merchantOrderId, {
      cf_payment_id: "cf_webhook_failed",
      payment_status: "FAILED",
      payment_message: "Declined at bank",
      error_details: { error_reason: "Declined at bank" },
    });

    const validButFailed = await withCashfreeStubs(
      { fetchPayments: async () => [failedPayment] },
      () => postCashfreeWebhook(rawBody, { signature, timestamp })
    );
    assert.equal(validButFailed.status, 200);
    assert.equal(
      (await validButFailed.json()).message,
      "Webhook processed."
    );
    await created.order.reload();
    assert.equal(created.order.status, "FAILED");
    assert.equal((await User.findByPk(user.id)).isPremium, false);

    const successPayment = makeProviderPayment(merchantOrderId, {
      cf_payment_id: "cf_webhook_success",
      payment_status: "SUCCESS",
    });

    const settled = await withCashfreeStubs(
      { fetchPayments: async () => [failedPayment, successPayment] },
      () => postCashfreeWebhook(rawBody, { signature, timestamp })
    );
    assert.equal(settled.status, 200);
    await created.order.reload();
    assert.equal(created.order.status, "SUCCESSFUL");

    const premiumUser = await User.findByPk(user.id);
    assert.equal(premiumUser.isPremium, true);
    const activatedAt = premiumUser.premiumActivatedAt.getTime();

    const replay = await withCashfreeStubs(
      {
        fetchPayments: async () => {
          throw new Error("Settled orders must not be re-fetched.");
        },
      },
      () => postCashfreeWebhook(rawBody, { signature, timestamp })
    );
    assert.equal(replay.status, 200);
    await created.order.reload();
    assert.equal(created.order.status, "SUCCESSFUL");

    const replayedUser = await User.findByPk(user.id);
    assert.equal(replayedUser.isPremium, true);
    assert.equal(replayedUser.premiumActivatedAt.getTime(), activatedAt);

    const unknownBody = makeWebhookEvent("PREMIUM_UNKNOWN_ORDER");
    const unknownTimestamp = String(Math.floor(Date.now() / 1000));
    const unknownSignature = signWebhookBody(unknownBody, unknownTimestamp);
    const unknown = await postCashfreeWebhook(unknownBody, {
      signature: unknownSignature,
      timestamp: unknownTimestamp,
    });
    assert.equal(unknown.status, 200);
    assert.equal((await unknown.json()).message, "Webhook ignored.");
  });
});
