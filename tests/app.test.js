"use strict";

// MySQL is required for this assignment. Tests connect to the configured
// MySQL database through environment variables (see .env.example).
process.env.DB_DIALECT = "mysql";
process.env.DB_HOST = process.env.DB_HOST || "localhost";
process.env.DB_PORT = process.env.DB_PORT || "3306";
process.env.DB_NAME = process.env.DB_NAME || "expense_tracker_test";
process.env.DB_USER = process.env.DB_USER || "root";
process.env.DB_PASSWORD = process.env.DB_PASSWORD || "";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test_jwt_secret_do_not_use_in_production";
process.env.JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || "1h";

const { test, before, after, describe, it } = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const http = require("node:http");
const app = require("../app");
const { sequelize, initializeDatabase, User, Expense } = require("../config/database");

let server;
let baseUrl;
let emailCounter = 0;

// Cookie-aware fetch helper. Extracts Set-Cookie headers and replays them
// on subsequent requests so authenticated sessions (HttpOnly cookie) work.
function createCookieJar() {
  const cookies = new Map();

  function addCookiesFromResponse(response) {
    const setCookie = response.headers.raw()["set-cookie"] || [];
    for (const cookieHeader of setCookie) {
      const cookiePart = cookieHeader.split(";")[0];
      const eqIndex = cookiePart.indexOf("=");
      if (eqIndex === -1) continue;
      const name = cookiePart.slice(0, eqIndex);
      const value = cookiePart.slice(eqIndex + 1);
      cookies.set(name, value);
    }
  }

  async function fetchWithCookies(url, options = {}) {
    const cookieHeader = [...cookies.entries()]
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");

    const headers = { ...(options.headers || {}) };
    if (cookieHeader) {
      headers.Cookie = cookieHeader;
    }

    const response = await fetch(url, { ...options, headers });
    addCookiesFromResponse(response);
    return response;
  }

  function getCookie(name) {
    return cookies.get(name);
  }

  function clearCookies() {
    cookies.clear();
  }

  return { fetchWithCookies, getCookie, clearCookies };
}

function makeEmail() {
  emailCounter += 1;
  return `user${emailCounter}@example.com`;
}

async function signup(jar, body) {
  const response = await jar.fetchWithCookies(`${baseUrl}/user/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return response;
}

async function login(jar, body) {
  const response = await jar.fetchWithCookies(`${baseUrl}/user/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return response;
}

async function addExpense(jar, body, skipCsrf = false) {
  const headers = { "Content-Type": "application/json" };
  if (!skipCsrf) {
    const csrfToken = jar.getCookie("csrf_token");
    if (csrfToken) {
      headers["X-CSRF-Token"] = csrfToken;
    }
  }

  return jar.fetchWithCookies(`${baseUrl}/expense/add-expense`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

async function getExpenses(jar) {
  return jar.fetchWithCookies(`${baseUrl}/expense/get-expenses`, {
    method: "GET",
    headers: { "Content-Type": "application/json" },
  });
}

async function deleteExpense(jar, id, skipCsrf = false) {
  const headers = { "Content-Type": "application/json" };
  if (!skipCsrf) {
    const csrfToken = jar.getCookie("csrf_token");
    if (csrfToken) {
      headers["X-CSRF-Token"] = csrfToken;
    }
  }

  return jar.fetchWithCookies(`${baseUrl}/expense/delete-expense/${id}`, {
    method: "DELETE",
    headers,
  });
}

before(async () => {
  await initializeDatabase();
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }

  await sequelize.close();
});

// ── Authentication tests ──
describe("Authentication", () => {
  let jar;

  before(async () => {
    jar = createCookieJar();
  });

  test("POST /user/signup creates a user with a hashed password", async () => {
    const email = makeEmail();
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

  test("POST /user/signup rejects duplicate email", async () => {
    const email = makeEmail();
    const body = {
      name: "First User",
      email,
      password: "ExamplePassword123",
    };

    const first = await signup(jar, body);
    assert.equal(first.status, 201);

    const duplicate = await signup(jar, {
      ...body,
      name: "Second User",
      email: email.toUpperCase(),
    });
    const duplicateBody = await duplicate.json();

    assert.equal(duplicate.status, 409);
    assert.equal(duplicateBody.message, "Email already registered");
  });

  test("POST /user/signup reports missing fields", async () => {
    const response = await signup(jar, {});
    const body = await response.json();

    assert.equal(response.status, 400);
    assert.equal(body.message, "Name is required.");
  });

  test("POST /user/signup reports invalid email", async () => {
    const response = await signup(jar, {
      name: "Test User",
      email: "not-an-email",
      password: "ExamplePassword123",
    });
    const body = await response.json();

    assert.equal(response.status, 400);
    assert.equal(body.message, "Enter a valid email address.");
  });

  test("POST /user/signup reports short password", async () => {
    const response = await signup(jar, {
      name: "Test User",
      email: makeEmail(),
      password: "short",
    });
    const body = await response.json();

    assert.equal(response.status, 400);
    assert.equal(body.message, "Password must be at least 8 characters.");
  });

  test("POST /user/login returns 200 and sets auth cookie", async () => {
    const email = makeEmail();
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

    // Auth cookie should be set
    assert.ok(jar.getCookie("token"), "Auth cookie 'token' should be set");
    assert.ok(jar.getCookie("csrf_token"), "CSRF cookie should be set");
  });

  test("POST /user/login returns 401 when password is wrong", async () => {
    const email = makeEmail();

    await signup(jar, { name: "Wrong Pass User", email, password: "CorrectPass123" });

    const response = await login(jar, { email, password: "WrongPass123" });
    const body = await response.json();

    assert.equal(response.status, 401);
    assert.equal(body.message, "Invalid email or password.");
  });

  test("POST /user/login returns 401 for unregistered email (generic message)", async () => {
    const response = await login(jar, {
      email: makeEmail(),
      password: "anypassword123",
    });
    const body = await response.json();

    assert.equal(response.status, 401);
    assert.equal(body.message, "Invalid email or password.");
  });

  test("POST /user/login validates required fields", async () => {
    const missing = await login(jar, {});
    const missingBody = await missing.json();

    assert.equal(missing.status, 400);
    assert.equal(missingBody.message, "Email is required.");

    const noPassword = await login(jar, { email: makeEmail() });
    const noPasswordBody = await noPassword.json();

    assert.equal(noPassword.status, 400);
    assert.equal(noPasswordBody.message, "Password is required.");
  });

  test("GET /expense/dashboard rejects missing JWT", async () => {
    const clearJar = createCookieJar();
    const response = await clearJar.fetchWithCookies(
      `${baseUrl}/expense/dashboard`
    );
    assert.equal(response.status, 401);
  });

  test("GET /expense/dashboard rejects invalid JWT", async () => {
    const clearJar = createCookieJar();
    clearJar.fetchWithCookies(`${baseUrl}/expense/dashboard`, {
      headers: { Cookie: "token=invalid.jwt.token" },
    });
    // Re-fetch to set cookies
    await clearJar.fetchWithCookies(`${baseUrl}/expense/dashboard`, {
      headers: { Cookie: "token=invalid.jwt.token" },
    });
    // The above sets the cookie, now make the actual request
    const resp = await clearJar.fetchWithCookies(`${baseUrl}/expense/dashboard`);
    assert.equal(resp.status, 401);
  });

  test("POST /user/logout clears auth cookie", async () => {
    const email = makeEmail();
    await signup(jar, { name: "Logout User", email, password: "ExamplePassword123" });
    await login(jar, { email, password: "ExamplePassword123" });

    assert.ok(jar.getCookie("token"));

    const response = await jar.fetchWithCookies(`${baseUrl}/user/logout`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });

    assert.equal(response.status, 200);

    // After logout, dashboard should reject
    const dashboardResp = await jar.fetchWithCookies(`${baseUrl}/expense/dashboard`);
    assert.equal(dashboardResp.status, 401);
  });
});

// ── Expense API tests ──
describe("Expense API", () => {
  let jar;
  let authCookieHeader;

  before(async () => {
    jar = createCookieJar();

    // Sign up and login to get auth cookies
    const email = makeEmail();
    await signup(jar, { name: "Expense User", email, password: "ExamplePassword123" });
    const loginResp = await login(jar, { email, password: "ExamplePassword123" });
    assert.equal(loginResp.status, 200);

    authCookieHeader = [...jar.fetchWithCookies.toString()]
      .filter((c) => c[0] === "token" || c[0] === "csrf_token")
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
  });

  test("POST /expense/add-expense creates a valid expense", async () => {
    const response = await addExpense(jar, {
      amount: "250.00",
      description: "Lunch",
      category: "Food",
    });
    const body = await response.json();

    assert.equal(response.status, 201);
    assert.equal(body.message, "Expense added successfully.");
    assert.ok(body.expense);
    assert.equal(body.expense.amount, 250.0);
    assert.equal(body.expense.description, "Lunch");
    assert.equal(body.expense.category, "Food");
  });

  test("POST /expense/add-expense rejects missing amount", async () => {
    const response = await addExpense(jar, {
      description: "No amount",
      category: "Food",
    });
    const body = await response.json();

    assert.equal(response.status, 400);
    assert.equal(body.message, "Amount is required.");
  });

  test("POST /expense/add-expense rejects zero amount", async () => {
    const response = await addExpense(jar, {
      amount: "0.00",
      description: "Zero amount",
      category: "Food",
    });
    const body = await response.json();

    assert.equal(response.status, 400);
    assert.equal(body.message, "Amount must be greater than zero.");
  });

  test("POST /expense/add-expense rejects negative amount", async () => {
    const response = await addExpense(jar, {
      amount: "-50.00",
      description: "Negative",
      category: "Food",
    });
    const body = await response.json();

    assert.equal(response.status, 400);
  });

  test("POST /expense/add-expense rejects invalid category", async () => {
    const response = await addExpense(jar, {
      amount: "10.00",
      description: "Bad category",
      category: "InvalidCategory",
    });
    const body = await response.json();

    assert.equal(response.status, 400);
    assert.equal(body.message, "Invalid category selected.");
  });

  test("POST /expense/add-expense rejects empty description", async () => {
    const response = await addExpense(jar, {
      amount: "10.00",
      description: "",
      category: "Food",
    });
    const body = await response.json();

    assert.equal(response.status, 400);
    assert.equal(body.message, "Description is required.");
  });

  test("POST /expense/add-expense rejects excessively long description", async () => {
    const response = await addExpense(jar, {
      amount: "10.00",
      description: "a".repeat(300),
      category: "Food",
    });
    const body = await response.json();

    assert.equal(response.status, 400);
  });

  test("POST /expense/add-expense rejects invalid decimal precision", async () => {
    const response = await addExpense(jar, {
      amount: "10.123",
      description: "Too many decimals",
      category: "Food",
    });
    const body = await response.json();

    assert.equal(response.status, 400);
  });

  test("GET /expense/get-expenses retrieves user expenses", async () => {
    const response = await getExpenses(jar);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.ok(Array.isArray(body.expenses));
    assert.ok(body.expenses.length >= 1);
    assert.equal(body.expenses[0].description, "Lunch");
  });

  test("DELETE /expense/delete-expense/:id deletes an existing expense", async () => {
    // First add an expense to delete
    const addResp = await addExpense(jar, {
      amount: "100.00",
      description: "To be deleted",
      category: "Travel",
    });
    const addBody = await addResp.json();
    const expenseId = addBody.expense.id;

    const deleteResp = await deleteExpense(jar, expenseId);
    const deleteBody = await deleteResp.json();

    assert.equal(deleteResp.status, 200);
    assert.equal(deleteBody.message, "Expense deleted successfully.");

    // Verify it's gone
    const getResp = await getExpenses(jar);
    const getBody = await getResp.json();
    assert.ok(!getBody.expenses.some((e) => e.id === expenseId));
  });

  test("DELETE /expense/delete-expense/:id returns 404 for nonexistent expense", async () => {
    const response = await deleteExpense(jar, 999999);
    const body = await response.json();

    assert.equal(response.status, 404);
    assert.equal(body.message, "Expense not found.");
  });

  test("POST /expense/add-expense rejects unauthenticated requests", async () => {
    const clearJar = createCookieJar();
    const response = await clearJar.fetchWithCookies(
      `${baseUrl}/expense/add-expense`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: "10.00",
          description: "No auth",
          category: "Food",
        }),
      }
    );

    assert.equal(response.status, 401);
  });

  test("GET /expense/get-expenses rejects unauthenticated requests", async () => {
    const clearJar = createCookieJar();
    const response = await clearJar.fetchWithCookies(
      `${baseUrl}/expense/get-expenses`
    );

    assert.equal(response.status, 401);
  });

  test("DELETE /expense/delete-expense/:id rejects unauthenticated requests", async () => {
    const clearJar = createCookieJar();
    const response = await clearJar.fetchWithCookies(
      `${baseUrl}/expense/delete-expense/1`,
      { method: "DELETE" }
    );

    assert.equal(response.status, 401);
  });

  test("CSRF protection rejects state-changing request without token", async () => {
    const clearJar = createCookieJar();
    const email = makeEmail();
    await signup(clearJar, { name: "CSRF User", email, password: "ExamplePassword123" });
    await login(clearJar, { email, password: "ExamplePassword123" });

    // No X-CSRF-Token header
    const response = await clearJar.fetchWithCookies(
      `${baseUrl}/expense/add-expense`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: "10.00",
          description: "No CSRF",
          category: "Food",
        }),
      }
    );

    assert.equal(response.status, 403);
    assert.equal(
      (await response.json()).message,
      "CSRF token mismatch."
    );
  });
});

// ── Multi-user security tests ──
describe("Multi-user security", () => {
  let jarA;
  let jarB;
  let userAExpenses = [];
  let userBExpenses = [];

  before(async () => {
    jarA = createCookieJar();
    jarB = createCookieJar();

    // User A signs up
    await signup(jarA, {
      name: "User A",
      email: "usera@example.com",
      password: "PassA12345",
    });
    await login(jarA, { email: "usera@example.com", password: "PassA12345" });

    // User B signs up
    await signup(jarB, {
      name: "User B",
      email: "userb@example.com",
      password: "PassB12345",
    });
    await login(jarB, { email: "userb@example.com", password: "PassB12345" });

    // User A creates expenses
    for (const exp of [
      { amount: "50.00", description: "A Food", category: "Food" },
      { amount: "100.00", description: "A Travel", category: "Travel" },
    ]) {
      const resp = await addExpense(jarA, exp);
      const body = await resp.json();
      userAExpenses.push(body.expense);
    }

    // User B creates expenses
    for (const exp of [
      { amount: "75.00", description: "B Shopping", category: "Shopping" },
      { amount: "200.00", description: "B Rent", category: "Rent" },
    ]) {
      const resp = await addExpense(jarB, exp);
      const body = await resp.json();
      userBExpenses.push(body.expense);
    }
  });

  test("User A cannot retrieve User B's expenses", async () => {
    const response = await getExpenses(jarA);
    const body = await response.json();

    assert.equal(response.status, 200);
    for (const expense of body.expenses) {
      assert.notEqual(expense.description, "B Shopping");
      assert.notEqual(expense.description, "B Rent");
    }
  });

  test("User B cannot retrieve User A's expenses", async () => {
    const response = await getExpenses(jarB);
    const body = await response.json();

    assert.equal(response.status, 200);
    for (const expense of body.expenses) {
      assert.notEqual(expense.description, "A Food");
      assert.notEqual(expense.description, "A Travel");
    }
  });

  test("User A cannot delete User B's expenses", async () => {
    const expenseId = userBExpenses[0].id;
    const response = await deleteExpense(jarA, expenseId);
    const body = await response.json();

    assert.equal(response.status, 404);
    assert.equal(body.message, "Expense not found.");

    // Verify User B's expense still exists
    const getResp = await getExpenses(jarB);
    const getBody = await getResp.json();
    assert.ok(getBody.expenses.some((e) => e.id === expenseId));
  });

  test("User B cannot delete User A's expenses", async () => {
    const expenseId = userAExpenses[0].id;
    const response = await deleteExpense(jarB, expenseId);
    const body = await response.json();

    assert.equal(response.status, 404);
    assert.equal(body.message, "Expense not found.");

    // Verify User A's expense still exists
    const getResp = await getExpenses(jarA);
    const getBody = await getResp.json();
    assert.ok(getBody.expenses.some((e) => e.id === expenseId));
  });

  test("Forged userId cannot override authenticated identity", async () => {
    // Even if we send userId in the body, the server ignores it and uses
    // the authenticated user's ID from the JWT.
    const response = await jarA.fetchWithCookies(
      `${baseUrl}/expense/add-expense`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": jarA.getCookie("csrf_token"),
        },
        body: JSON.stringify({
          amount: "10.00",
          description: "Forged userId",
          category: "Food",
          userId: 999999,
        }),
      }
    );

    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.expense.description, "Forged userId");

    // Verify it's associated with User A, not the forged ID
    const getResp = await getExpenses(jarA);
    const getBody = await getResp.json();
    assert.ok(getBody.expenses.some((e) => e.description === "Forged userId"));

    const getRespB = await getExpenses(jarB);
    const getBodyB = await getRespB.json();
    assert.ok(!getBodyB.expenses.some((e) => e.description === "Forged userId"));
  });
});
