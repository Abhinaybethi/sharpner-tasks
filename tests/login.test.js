"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  validateEmail,
  validatePassword,
  validateLogin,
  createLoginDraft,
} = require("../public/js/login");

test("login requires both email and password", () => {
  assert.deepEqual(validateLogin({ email: "", password: "" }), {
    email: "Enter your email address.",
    password: "Enter your password.",
  });
});

test("login validates email and password length", () => {
  assert.equal(
    validateEmail("bad-email"),
    "Enter a valid email address, such as you@example.com."
  );
  assert.equal(validateEmail("user@example.com"), "");
  assert.equal(
    validatePassword("short"),
    "Password must be at least 8 characters."
  );
  assert.equal(validatePassword("longenough"), "");
});

test("login creates a trimmed in-memory credentials object", () => {
  const values = {
    email: "  User@Example.com  ",
    password: "longenough123",
  };

  assert.deepEqual(validateLogin(values), { email: "", password: "" });
  assert.deepEqual(createLoginDraft(values), {
    email: "User@Example.com",
    password: "longenough123",
  });
});

test("login client calls the login API without using persistent storage", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "public", "js", "login.js"),
    "utf8"
  );

  assert.match(source, /const LOGIN_ENDPOINT = "\/user\/login"/);
  assert.match(source, /fetch\(LOGIN_ENDPOINT/);
  assert.doesNotMatch(source, /localStorage|sessionStorage|document\.cookie/);
  assert.doesNotMatch(source, /console\.(log|info|debug|warn|error)/);
});
