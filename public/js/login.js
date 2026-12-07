"use strict";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LOGIN_ENDPOINT = "/user/login";
const FORGOT_PASSWORD_ENDPOINT = "/password/forgotpassword";
// Reset password form action will use APP_BASE_URL injected by the server.
// The forgot-password email link is constructed on the backend using the
// APP_BASE_URL environment variable (e.g. http://localhost:3000/password/resetpassword/:requestId).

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

  // The reset page redirects here after a successful password change.
  const resetParam = new URLSearchParams(window.location.search).get("reset");
  if (resetParam === "success") {
    setStatus(
      "Your password has been reset. Log in with your new password.",
      "success"
    );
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
        // Both 401 and 404 use the same generic message so the frontend
        // does not reveal whether an account exists.
        let message =
          result.message || "Unable to log in. Please try again.";

        if (response.status === 401 || response.status === 404) {
          message = "Invalid email or password.";
        }

        setStatus(message, "error");
        status.focus();
        return;
      }

      form.reset();
      clearFieldErrors();

      // Successful login: redirect to the expense dashboard.
      window.location.href = "/expense/dashboard";
    } catch {
      setStatus("Unable to reach the server. Please try again.", "error");
      status.focus();
    } finally {
      // Credentials should not remain in memory after the request finishes.
      loginDraft = null;
      setFormBusy(false);
    }
  });

  // Forgot password form handling
  const forgotTrigger = document.getElementById("forgot-password-trigger");
  const forgotPanel = document.getElementById("forgot-password-panel");
  const forgotForm = document.getElementById("forgot-password-form");
  const forgotEmail = document.getElementById("forgot-email");
  const forgotEmailError = document.getElementById("forgot-email-error");
  const forgotSubmit = document.getElementById("forgot-submit");
  const forgotSubmitLabel = document.getElementById("forgot-submit-label");
  const forgotStatus = document.getElementById("forgot-status");
  const forgotBack = document.getElementById("forgot-password-back");
  const loginForm = document.getElementById("login-form");

  if (forgotTrigger && forgotPanel && forgotForm && forgotEmail) {
    function setForgotFieldError(message) {
      if (forgotEmailError) forgotEmailError.textContent = message;
      forgotEmail.setAttribute("aria-invalid", message ? "true" : "false");
    }

    function setForgotStatus(message, type) {
      if (!forgotStatus) return;

      if (!message) {
        forgotStatus.textContent = "";
        forgotStatus.hidden = true;
        delete forgotStatus.dataset.type;
        return;
      }

      forgotStatus.textContent = message;
      forgotStatus.dataset.type = type || "info";
      forgotStatus.hidden = false;
    }

    function setForgotBusy(isBusy) {
      forgotEmail.disabled = isBusy;
      if (forgotSubmit) {
        forgotSubmit.disabled = isBusy;
        forgotSubmit.classList.toggle("is-loading", isBusy);
      }
      if (forgotSubmitLabel) {
        forgotSubmitLabel.textContent = isBusy
          ? "Sending…"
          : "Send reset email";
      }
    }

    function setForgotMode(isOpen) {
      loginForm.hidden = isOpen;
      forgotPanel.hidden = !isOpen;
      forgotTrigger.hidden = isOpen;
      forgotTrigger.setAttribute("aria-expanded", String(isOpen));

      if (isOpen) {
        setForgotStatus("");
        setForgotFieldError("");
        if (!forgotEmail.value) {
          forgotEmail.value = "";
        }
        forgotEmail.focus();
      } else {
        setForgotStatus("");
        setForgotFieldError("");
        if (loginForm) loginForm.focus();
      }
    }

    async function sendForgotPasswordRequest(emailValue) {
      let response;

      try {
        response = await fetch(FORGOT_PASSWORD_ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: emailValue }),
        });
      } catch {
        throw new Error("Unable to reach the server.");
      }

      let data = {};
      try {
        data = await response.json();
      } catch {
        data = {};
      }

      if (!response.ok) {
        const error = new Error(
          (data && data.message) || "Reset request failed."
        );
        error.response = { data };
        throw error;
      }

      return { data };
    }

    forgotTrigger.addEventListener("click", () => setForgotMode(true));

    if (forgotBack) {
      forgotBack.addEventListener("click", () => setForgotMode(false));
    }

    forgotEmail.addEventListener("input", () => {
      setForgotStatus("");

      if (forgotEmail.getAttribute("aria-invalid") === "true") {
        setForgotFieldError(validateEmail(forgotEmail.value));
      }
    });

    forgotEmail.addEventListener("blur", () => {
      setForgotFieldError(validateEmail(forgotEmail.value));
    });

    forgotForm.addEventListener("submit", async (event) => {
      event.preventDefault();

      if (forgotSubmit && forgotSubmit.disabled) {
        return;
      }

      const emailValue = forgotEmail.value.trim();
      const errorMessage = validateEmail(emailValue);

      setForgotFieldError(errorMessage);

      if (errorMessage) {
        setForgotStatus("Please fix the highlighted field.", "error");
        forgotEmail.focus();
        return;
      }

      setForgotStatus("Sending reset email…", "info");
      setForgotBusy(true);

      try {
        const response = await sendForgotPasswordRequest(emailValue);
        const message =
          response &&
          response.data &&
          typeof response.data.message === "string" &&
          response.data.message
            ? response.data.message
            : "If an account with that email exists, a reset link has been sent.";

        setForgotStatus(message, "success");
        forgotForm.reset();
      } catch (error) {
        const response = error && error.response;
        const message =
          response &&
          response.data &&
          typeof response.data.message === "string" &&
          response.data.message
            ? response.data.message
            : "Unable to send the reset email. Please try again.";

        setForgotStatus(message, "error");
        if (forgotStatus) forgotStatus.focus();
      } finally {
        setForgotBusy(false);
      }
    });
  }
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
