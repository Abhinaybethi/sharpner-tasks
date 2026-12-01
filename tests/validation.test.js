"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  validateName,
  validateEmail,
  validatePassword,
  validateSignup,
  createUserDraft,
} = require("../public/js/signup");

test("empty fields produce specific required messages", () => {
  assert.deepEqual(validateSignup({ name: "", email: "", password: "" }), {
    name: "Enter your full name.",
    email: "Enter your email address.",
    password: "Enter a password.",
  });
});

test("whitespace-only name is rejected", () => {
  assert.equal(validateName("     "), "Enter your full name.");
  assert.equal(validateName("  Abhinay Bethi  "), "");
});

test("invalid email formats are rejected", () => {
  assert.equal(
    validateEmail("not-an-email"),
    "Enter a valid email address, such as you@example.com."
  );
  assert.equal(
    validateEmail("name@example"),
    "Enter a valid email address, such as you@example.com."
  );
  assert.equal(validateEmail("name@example.com"), "");
});

test("passwords shorter than 8 characters are rejected", () => {
  assert.equal(validatePassword("short"), "Password must be at least 8 characters.");
  assert.equal(validatePassword("longenough"), "");
});

test("valid input passes validation and creates an in-memory draft", () => {
  const values = {
    name: "  Abhinay Bethi  ",
    email: " abhinay@example.com ",
    password: "longenough123",
  };

  assert.deepEqual(validateSignup(values), {
    name: "",
    email: "",
    password: "",
  });
  assert.deepEqual(createUserDraft(values), {
    name: "Abhinay Bethi",
    email: "abhinay@example.com",
    password: "longenough123",
  });
});

test("client code avoids persistent storage and console logging", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "public", "js", "signup.js"),
    "utf8"
  );

  assert.doesNotMatch(source, /localStorage|sessionStorage|document\.cookie/);
  assert.doesNotMatch(source, /console\.(log|info|debug|warn|error)/);
  assert.match(source, /fetch\(SIGNUP_ENDPOINT/);
  assert.match(source, /const SIGNUP_ENDPOINT = "\/user\/signup"/);
});
