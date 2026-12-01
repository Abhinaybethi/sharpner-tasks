"use strict";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VALIDATION_DELAY_MS = 600;

/**
 * The module keeps a plain object ready for a future backend module.
 * It lives in memory only: it is never written to browser storage, logs or files.
 */
let userDraft = null;

function validateName(value) {
  const name = String(value ?? "").trim();

  if (!name) {
    return "Enter your full name.";
  }

  return "";
}

function validateEmail(value) {
  const email = String(value ?? "").trim();

  if (!email) {
    return "Enter your email address.";
  }

  if (!EMAIL_PATTERN.test(email)) {
    return "Enter a valid email address, such as you@example.com.";
  }

  return "";
}

function validatePassword(value) {
  const password = String(value ?? "");

  if (!password) {
    return "Enter a password.";
  }

  if (password.length < 8) {
    return "Password must be at least 8 characters.";
  }

  return "";
}

function validateSignup(values) {
  return {
    name: validateName(values.name),
    email: validateEmail(values.email),
    password: validatePassword(values.password),
  };
}

function createUserDraft(values) {
  return {
    name: String(values.name ?? "").trim(),
    email: String(values.email ?? "").trim(),
    password: String(values.password ?? ""),
  };
}

function initializeSignupForm() {
  const form = document.getElementById("signup-form");

  if (!form) {
    return;
  }

  const fields = {
    name: document.getElementById("full-name"),
    email: document.getElementById("email"),
    password: document.getElementById("password"),
  };

  const errorElements = {
    name: document.getElementById("name-error"),
    email: document.getElementById("email-error"),
    password: document.getElementById("password-error"),
  };

  const validators = {
    name: validateName,
    email: validateEmail,
    password: validatePassword,
  };

  const status = document.getElementById("form-status");
  const submitButton = document.getElementById("signup-submit");
  const submitLabel = document.getElementById("submit-label");
  const passwordToggle = document.getElementById("password-toggle");

  let validationTimer = null;

  function setFieldError(fieldName, message) {
    const input = fields[fieldName];
    const error = errorElements[fieldName];

    error.textContent = message;
    input.setAttribute("aria-invalid", message ? "true" : "false");
  }

  function clearFieldErrors() {
    Object.keys(fields).forEach((fieldName) => setFieldError(fieldName, ""));
  }

  function setStatus(message, type) {
    if (!message) {
      status.textContent = "";
      status.hidden = true;
      delete status.dataset.type;
      return;
    }

    status.textContent = message;
    status.dataset.type = type || "info";
    status.hidden = false;
  }

  function setFormBusy(isBusy) {
    fields.name.disabled = isBusy;
    fields.email.disabled = isBusy;
    fields.password.disabled = isBusy;
    passwordToggle.disabled = isBusy;
    submitButton.disabled = isBusy;
    submitButton.classList.toggle("is-loading", isBusy);
    submitLabel.textContent = isBusy ? "Checking…" : "Create account";
  }

  Object.entries(fields).forEach(([fieldName, input]) => {
    input.addEventListener("input", () => {
      setStatus("");

      // Once a field has been marked invalid, correct it live as the user types.
      if (input.getAttribute("aria-invalid") === "true") {
        setFieldError(fieldName, validators[fieldName](input.value));
      }
    });

    input.addEventListener("blur", () => {
      setFieldError(fieldName, validators[fieldName](input.value));
    });
  });

  passwordToggle.addEventListener("click", () => {
    const shouldShowPassword = fields.password.type === "password";

    fields.password.type = shouldShowPassword ? "text" : "password";
    passwordToggle.textContent = shouldShowPassword ? "Hide" : "Show";
    passwordToggle.setAttribute("aria-pressed", String(shouldShowPassword));
    passwordToggle.setAttribute(
      "aria-label",
      shouldShowPassword ? "Hide password" : "Show password"
    );

    // Keep keyboard focus beside the field the user is editing.
    fields.password.focus();
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();

    if (submitButton.disabled) {
      return;
    }

    const values = {
      name: fields.name.value,
      email: fields.email.value,
      password: fields.password.value,
    };

    const errors = validateSignup(values);
    let firstInvalidField = null;

    Object.keys(fields).forEach((fieldName) => {
      setFieldError(fieldName, errors[fieldName]);

      if (errors[fieldName] && !firstInvalidField) {
        firstInvalidField = fields[fieldName];
      }
    });

    if (firstInvalidField) {
      setStatus("Please fix the highlighted fields.", "error");
      firstInvalidField.focus();
      return;
    }

    setStatus("Checking your details…", "info");
    setFormBusy(true);

    validationTimer = window.setTimeout(() => {
      userDraft = createUserDraft(values);

      setFormBusy(false);
      form.reset();
      clearFieldErrors();
      setStatus(
        "Validation passed. No account has been created yet; backend integration will be added in a future module.",
        "success"
      );
      status.focus();
      validationTimer = null;
    }, VALIDATION_DELAY_MS);
  });
}

if (typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", initializeSignupForm);
}

// Node.js can import the pure validation helpers in tests without a DOM.
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    validateName,
    validateEmail,
    validatePassword,
    validateSignup,
    createUserDraft,
  };
}
