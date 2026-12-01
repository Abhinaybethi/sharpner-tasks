"use strict";

// MySQL is required for this assignment. Tests connect to the configured
// MySQL database through environment variables (see .env.example).
process.env.DB_DIALECT = "mysql";
process.env.DB_HOST = process.env.DB_HOST || "localhost";
process.env.DB_PORT = process.env.DB_PORT || "3306";
process.env.DB_NAME = process.env.DB_NAME || "expense_tracker";
process.env.DB_USER = process.env.DB_USER || "root";
process.env.DB_PASSWORD = process.env.DB_PASSWORD || "";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const app = require("../app");
const { sequelize, initializeDatabase } = require("../config/database");
const User = require("../models/user");

let server;
let baseUrl;
let emailCounter = 0;

function makeEmail() {
  emailCounter += 1;
  return `user${emailCounter}@example.com`;
}

function postSignup(body) {
  return fetch(`${baseUrl}/user/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function postLogin(body) {
  return fetch(`${baseUrl}/user/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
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

test("GET / serves the signup page", async () => {
  const response = await fetch(`${baseUrl}/`);
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/html/);
  assert.match(html, /<title>Sign Up \| Expense Tracker<\/title>/);
  assert.match(html, /id="signup-form"/);
  assert.match(html, /href="\/css\/signup\.css"/);
  assert.match(html, /src="\/js\/signup\.js" defer/);
});

test("GET /signup serves the same signup page", async () => {
  const response = await fetch(`${baseUrl}/signup`);
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(html, /id="signup-title"/);
  assert.match(html, /Create your account/);
  assert.match(html, /href="\/login"/);
});

test("GET /login serves the login page", async () => {
  const response = await fetch(`${baseUrl}/login`);
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/html/);
  assert.match(html, /<title>Log In \| Expense Tracker<\/title>/);
  assert.match(html, /id="login-form"/);
  assert.match(html, /href="\/css\/login\.css"/);
  assert.match(html, /src="\/js\/login\.js" defer/);
  assert.match(html, /href="\/signup"/);
});

test("CSS and JavaScript assets are served correctly", async () => {
  const cssResponse = await fetch(`${baseUrl}/css/signup.css`);
  const css = await cssResponse.text();

  assert.equal(cssResponse.status, 200);
  assert.match(cssResponse.headers.get("content-type"), /text\/css/);
  assert.ok(css.length > 0);

  const jsResponse = await fetch(`${baseUrl}/js/signup.js`);
  const javascript = await jsResponse.text();

  assert.equal(jsResponse.status, 200);
  assert.match(jsResponse.headers.get("content-type"), /javascript|ecmascript/i);
  assert.ok(javascript.length > 0);

  const loginCssResponse = await fetch(`${baseUrl}/css/login.css`);
  assert.equal(loginCssResponse.status, 200);
  assert.match(loginCssResponse.headers.get("content-type"), /text\/css/);
  assert.ok((await loginCssResponse.text()).length > 0);

  const loginJsResponse = await fetch(`${baseUrl}/js/login.js`);
  assert.equal(loginJsResponse.status, 200);
  assert.match(
    loginJsResponse.headers.get("content-type"),
    /javascript|ecmascript/i
  );
  assert.ok((await loginJsResponse.text()).length > 0);
});

test("POST /user/signup creates a user with a hashed password", async () => {
  const email = makeEmail();
  const password = "ExamplePassword123";

  const response = await postSignup({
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

  const first = await postSignup(body);
  assert.equal(first.status, 201);

  const duplicate = await postSignup({
    ...body,
    name: "Second User",
    email: email.toUpperCase(),
  });
  const duplicateBody = await duplicate.json();

  assert.equal(duplicate.status, 409);
  assert.equal(duplicateBody.message, "Email already registered");
});

test("POST /user/signup reports missing fields", async () => {
  const response = await postSignup({});
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.message, "Name is required.");
});

test("POST /user/signup reports invalid email", async () => {
  const response = await postSignup({
    name: "Test User",
    email: "not-an-email",
    password: "ExamplePassword123",
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.message, "Enter a valid email address.");
});

test("POST /user/signup reports short password", async () => {
  const response = await postSignup({
    name: "Test User",
    email: makeEmail(),
    password: "short",
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.message, "Password must be at least 8 characters.");
});

test("POST /user/signup rejects excessively long password", async () => {
  // 73+ byte passwords exceed bcrypt's 72-byte input limit
  const longPassword = "a".repeat(100);
  const response = await postSignup({
    name: "Test User",
    email: makeEmail(),
    password: longPassword,
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.message, "Password is too long.");
});

test("POST /user/login returns 200 when credentials match", async () => {
  const email = makeEmail();
  const password = "ExamplePassword123";

  await postSignup({ name: "Login User", email, password });

  const response = await postLogin({
    email: email.toUpperCase(),
    password,
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.message, "User login sucessful");
  assert.deepEqual(Object.keys(body.user).sort(), ["email", "id", "name"]);
  assert.equal(body.user.email, email);
  assert.ok(!JSON.stringify(body).includes(password));
});

test("POST /user/login returns 401 when password is wrong", async () => {
  const email = makeEmail();

  await postSignup({ name: "Wrong Pass User", email, password: "CorrectPass123" });

  const response = await postLogin({ email, password: "WrongPass123" });
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.equal(body.message, "Invalid email or password.");
});

test("POST /user/login returns 401 for unregistered email (generic message)", async () => {
  const response = await postLogin({
    email: makeEmail(),
    password: "anypassword123",
  });
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.equal(body.message, "Invalid email or password.");
});

test("POST /user/login validates required fields", async () => {
  const missing = await postLogin({});
  const missingBody = await missing.json();

  assert.equal(missing.status, 400);
  assert.equal(missingBody.message, "Email is required.");

  const noPassword = await postLogin({ email: makeEmail() });
  const noPasswordBody = await noPassword.json();

  assert.equal(noPassword.status, 400);
  assert.equal(noPasswordBody.message, "Password is required.");
});

test("POST /user/login validates email format", async () => {
  const response = await postLogin({
    email: "bad-email",
    password: "longenough123",
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.message, "Enter a valid email address.");
});
