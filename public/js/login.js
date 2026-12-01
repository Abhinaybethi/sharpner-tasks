"use strict";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LOGIN_ENDPOINT = "/api/login";

/** Short-lived credentials prepared for the login API. */
let loginDraft = null;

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
    return "Enter your password.";
  }

  if (password.length < 8) {
    return "Password must be at least 8 characters.";
  }

  return "";
}

function validateLogin(values) {
  return {
    email: validateEmail(values.email),
    password: validatePassword(values.password),
  };
}

function createLoginDraft(values) {
  return {
    email: String(values.email ?? "").trim(),
    password: String(values.password ?? ""),
  };
}

function initializeLoginForm() {
  const form = document.getElementById("login-form");

  if (!form) {
    return;
  }

  const fields = {
    email: document.getElementById("login-email"),
    password: document.getElementById("login-password"),
  };

  const errorElements = {
    email: document.getElementById("login-email-error"),
    password: document.getElementById("login-password-error"),
  };

  const validators = {
    email: validateEmail,
    password: validatePassword,
  };

  const status = document.getElementById("login-status");
  const submitButton = document.getElementById("login-submit");
  const submitLabel = document.getElementById("login-submit-label");
  const passwordToggle = document.getElementById("login-password-toggle");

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
    fields.email.disabled = isBusy;
    fields.password.disabled = isBusy;
    passwordToggle.disabled = isBusy;
    submitButton.disabled = isBusy;
    submitButton.classList.toggle("is-loading", isBusy);
    submitLabel.textContent = isBusy ? "Logging in…" : "Log in";
  }

  Object.entries(fields).forEach(([fieldName, input]) => {
    input.addEventListener("input", () => {
      setStatus("");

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

    fields.password.focus();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();

    if (submitButton.disabled) {
      return;
    }

    const values = {
      email: fields.email.value,
      password: fields.password.value,
    };

    const errors = validateLogin(values);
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

    loginDraft = createLoginDraft(values);
    setStatus("Signing you in…", "info");
    setFormBusy(true);

    try {
      const response = await fetch(LOGIN_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(loginDraft),
      });

      const result = await response.json().catch(() => ({}));

      if (!response.ok) {
        if (result.errors) {
          Object.keys(fields).forEach((fieldName) => {
            if (result.errors[fieldName]) {
              setFieldError(fieldName, result.errors[fieldName]);
            }
          });
        }

        let message = result.message || "Unable to log in. Please try again.";

        // A 404 from Express means the API route has not been deployed yet.
        // A 404 with "User not found" is a real login result from the backend.
        if (response.status === 404 && message === "Route not found") {
          message = "Login service is not available yet.";
        }

        setStatus(message, "error");
        status.focus();
        return;
      }

      form.reset();
      clearFieldErrors();
      setStatus(
        result.message || "Login request accepted.",
        "success"
      );
      status.focus();
    } catch {
      setStatus("Unable to reach the server. Please try again.", "error");
      status.focus();
    } finally {
      // Credentials should not remain in memory after the request finishes.
      loginDraft = null;
      setFormBusy(false);
    }
  });
}

if (typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", initializeLoginForm);
}

// Node.js can import the pure validation helpers in tests without a DOM.
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    validateEmail,
    validatePassword,
    validateLogin,
    createLoginDraft,
  };
}
