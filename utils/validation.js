"use strict";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function validateEmailValue(email, errors) {
  if (!email) {
    errors.email = "Email is required.";
  } else if (!EMAIL_PATTERN.test(email)) {
    errors.email = "Enter a valid email address.";
  } else if (email.length > 255) {
    errors.email = "Email must be at most 255 characters.";
  }
}

function validateSignupInput(body = {}) {
  const values = {
    name: typeof body.name === "string" ? body.name.trim() : "",
    email: normalizeEmail(body.email),
    password: typeof body.password === "string" ? body.password : "",
  };

  const errors = {};

  if (!values.name) {
    errors.name = "Name is required.";
  } else if (values.name.length > 100) {
    errors.name = "Name must be at most 100 characters.";
  }

  validateEmailValue(values.email, errors);

  if (!values.password) {
    errors.password = "Password is required.";
  } else if (values.password.length < 8) {
    errors.password = "Password must be at least 8 characters.";
  }

  return { values, errors };
}

function validateLoginInput(body = {}) {
  const values = {
    email: normalizeEmail(body.email),
    password: typeof body.password === "string" ? body.password : "",
  };

  const errors = {};

  validateEmailValue(values.email, errors);

  if (!values.password) {
    errors.password = "Password is required.";
  }

  return { values, errors };
}

module.exports = { validateSignupInput, validateLoginInput };
