"use strict";

// Force an isolated in-memory database before any module reads configuration.
process.env.DB_DIALECT = "sqlite";
process.env.DB_STORAGE = ":memory:";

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

function postSignup(body, rawBody) {
  return fetch(`${baseUrl}/api/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: rawBody !== undefined ? rawBody : JSON.stringify(body),
  });
}

function postLogin(body) {
  return fetch(`${baseUrl}/api/login`, {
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

test("POST /api/signup creates a user with a hashed password", async () => {
  const email = makeEmail();
  const password = "validpass123";

  const response = await postSignup({
    name: "  Abhinay Bethi  ",
    email: email.toUpperCase(),
    password,
  });
  const body = await response.json();

  assert.equal(response.status, 201);
  assert.equal(body.message, "User created successfully");
  assert.deepEqual(Object.keys(body.user).sort(), ["email", "id", "name"]);
  assert.equal(body.user.name, "Abhinay Bethi");
  assert.equal(body.user.email, email);
  assert.ok(!JSON.stringify(body).includes(password));

  const storedUser = await User.findOne({ where: { email } });
  assert.ok(storedUser);
  assert.notEqual(storedUser.passwordHash, password);
  assert.equal(await bcrypt.compare(password, storedUser.passwordHash), true);
});

test("POST /api/signup rejects duplicate email with User already exists", async () => {
  const email = makeEmail();
  const body = {
    name: "First User",
    email,
    password: "validpass123",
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
  assert.equal(duplicateBody.message, "User already exists");
});

test("POST /api/signup reports missing fields", async () => {
  const response = await postSignup({});
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.message, "Validation failed");
  assert.equal(body.errors.name, "Name is required.");
  assert.equal(body.errors.email, "Email is required.");
  assert.equal(body.errors.password, "Password is required.");
});

test("POST /api/signup reports invalid email and short password", async () => {
  const response = await postSignup({
    name: "Test User",
    email: "not-an-email",
    password: "short",
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.errors.email, "Enter a valid email address.");
  assert.equal(body.errors.password, "Password must be at least 8 characters.");
});

test("POST /api/signup rejects malformed JSON", async () => {
  const response = await postSignup(null, '{"name":');
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.message, "Invalid JSON body.");
});

test("POST /api/login returns 200 when email and password match", async () => {
  const email = makeEmail();
  const password = "loginpass123";

  const signup = await postSignup({
    name: "Login User",
    email,
    password,
  });
  assert.equal(signup.status, 201);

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

test("POST /api/login returns 401 when password is wrong", async () => {
  const email = makeEmail();

  await postSignup({ name: "Wrong Pass User", email, password: "correctpass123" });

  const response = await postLogin({ email, password: "wrongpass123" });
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.equal(body.message, "User not authorized");
});

test("POST /api/login returns 404 when user does not exist", async () => {
  const response = await postLogin({
    email: makeEmail(),
    password: "anypassword123",
  });
  const body = await response.json();

  assert.equal(response.status, 404);
  assert.equal(body.message, "User not found");
});

test("POST /api/login validates required fields and email format", async () => {
  const missing = await postLogin({});
  const missingBody = await missing.json();

  assert.equal(missing.status, 400);
  assert.equal(missingBody.message, "Validation failed");
  assert.equal(missingBody.errors.email, "Email is required.");
  assert.equal(missingBody.errors.password, "Password is required.");

  const invalid = await postLogin({
    email: "bad-email",
    password: "longenough123",
  });
  const invalidBody = await invalid.json();

  assert.equal(invalid.status, 400);
  assert.equal(invalidBody.errors.email, "Enter a valid email address.");
});
