"use strict";

const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;
const REDIRECT_DELAY_MS = 1600;

function parseResetContext(pathname, search) {
  const match = String(pathname || "").match(
    /^\/password\/reset\/([^/]+)\/?$/
  );
  const params = new URLSearchParams(String(search || ""));

  return {
    requestId: match ? decodeURIComponent(match[1]) : "",
    token: params.get("token") || "",
  };
}

function validatePassword(value) {
  const password = String(value ?? "");

  if (!password) {
    return "Enter your new password.";
  }

  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  }

  if (password.length > MAX_PASSWORD_LENGTH) {
    return `Password must be at most ${MAX_PASSWORD_LENGTH} characters.`;
  }

  return "";
}

function validateConfirmation(password, confirmation) {
  const value = String(confirmation ?? "");

  if (!value) {
    return "Re-enter your new password.";
  }

  if (value !== String(password ?? "")) {
    return "Passwords do not match.";
  }

  return "";
}

function initializeResetPage() {
  const panels = {
    loading: document.getElementById("reset-loading"),
    invalid: document.getElementById("reset-invalid"),
    form: document.getElementById("reset-form-panel"),
    success: document.getElementById("reset-success"),
  };
  const form = document.getElementById("reset-form");

  if (!form || !panels.loading || !panels.invalid || !panels.form) {
    return;
  }

  const passwordInput = document.getElementById("reset-password");
  const confirmInput = document.getElementById("reset-confirm-password");
  const passwordError = document.getElementById("reset-password-error");
  const confirmError = document.getElementById(
    "reset-confirm-password-error"
  );
  const status = document.getElementById("reset-status");
  const submitButton = document.getElementById("reset-submit");
  const submitLabel = document.getElementById("reset-submit-label");
  const passwordToggle = document.getElementById("reset-password-toggle");
  const accountHint = document.getElementById("reset-account-hint");
  const invalidMessage = document.getElementById("reset-invalid-message");

  const context = parseResetContext(
    window.location.pathname,
    window.location.search
  );
  let busy = false;
  let redirectTimer = null;

  function showPanel(name) {
    Object.entries(panels).forEach(([panelName, panel]) => {
      if (panel) panel.hidden = panelName !== name;
    });
  }

  function setStatus(message, type) {
    if (!status) return;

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

  function setFieldError(input, element, message) {
    if (element) element.textContent = message;
    if (input) {
      input.setAttribute("aria-invalid", message ? "true" : "false");
    }
  }

  function clearFieldErrors() {
    setFieldError(passwordInput, passwordError, "");
    setFieldError(confirmInput, confirmError, "");
  }

  function setBusy(isBusy) {
    busy = isBusy;
    [passwordInput, confirmInput, passwordToggle].forEach((element) => {
      if (element) element.disabled = isBusy;
    });

    if (submitButton) {
      submitButton.disabled = isBusy;
      submitButton.classList.toggle("is-loading", isBusy);
    }

    if (submitLabel) {
      submitLabel.textContent = isBusy ? "Resetting…" : "Reset password";
    }
  }

  function showInvalid(message) {
    if (invalidMessage) {
      invalidMessage.textContent =
        message || "Invalid or expired reset link.";
    }
    showPanel("invalid");
    if (invalidMessage) {
      invalidMessage.focus();
    }
  }

  passwordToggle?.addEventListener("click", () => {
    const shouldShow = passwordInput.type === "password";

    passwordInput.type = shouldShow ? "text" : "password";
    confirmInput.type = shouldShow ? "text" : "password";
    passwordToggle.textContent = shouldShow ? "Hide" : "Show";
    passwordToggle.setAttribute("aria-pressed", String(shouldShow));
    passwordToggle.setAttribute(
      "aria-label",
      shouldShow ? "Hide passwords" : "Show passwords"
    );
    passwordInput.focus();
  });

  [passwordInput, confirmInput].forEach((input) => {
    input.addEventListener("input", () => {
      setStatus("");

      if (input === passwordInput) {
        if (passwordInput.getAttribute("aria-invalid") === "true") {
          setFieldError(
            passwordInput,
            passwordError,
            validatePassword(passwordInput.value)
          );
        }

        if (
          confirmInput.value ||
          confirmInput.getAttribute("aria-invalid") === "true"
        ) {
          setFieldError(
            confirmInput,
            confirmError,
            validateConfirmation(passwordInput.value, confirmInput.value)
          );
        }
      } else if (input.getAttribute("aria-invalid") === "true") {
        setFieldError(
          confirmInput,
          confirmError,
          validateConfirmation(passwordInput.value, confirmInput.value)
        );
      }
    });

    input.addEventListener("blur", () => {
      if (input === passwordInput) {
        setFieldError(
          passwordInput,
          passwordError,
          validatePassword(passwordInput.value)
        );
      } else {
        setFieldError(
          confirmInput,
          confirmError,
          validateConfirmation(passwordInput.value, confirmInput.value)
        );
      }
    });
  });

  async function validateLink() {
    if (!context.requestId || !context.token) {
      showInvalid(
        "This reset link is incomplete. Request a new link from the login page."
      );
      return;
    }

    try {
      const response = await fetch(
        `/password/resetpassword/${encodeURIComponent(
          context.requestId
        )}?token=${encodeURIComponent(context.token)}`,
        {
          method: "GET",
          headers: { Accept: "application/json" },
          cache: "no-store",
        }
      );
      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        showInvalid(data.message);
        return;
      }

      if (accountHint && data.user && data.user.email) {
        accountHint.textContent = `Resetting the password for ${data.user.email}.`;
      }

      showPanel("form");
      passwordInput.focus();
    } catch {
      showInvalid("Unable to reach the server. Please check your connection.");
    }
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();

    if (busy) return;

    const password = passwordInput.value;
    const confirmPassword = confirmInput.value;
    const passwordMessage = validatePassword(password);
    const confirmMessage = validateConfirmation(password, confirmPassword);

    setFieldError(passwordInput, passwordError, passwordMessage);
    setFieldError(confirmInput, confirmError, confirmMessage);

    if (passwordMessage || confirmMessage) {
      setStatus("Please fix the highlighted fields.", "error");
      (passwordMessage ? passwordInput : confirmInput).focus();
      return;
    }

    setStatus("Updating your password…", "info");
    setBusy(true);

    try {
      const response = await fetch(
        `/password/resetpassword/${encodeURIComponent(context.requestId)}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            token: context.token,
            password,
            confirmPassword,
          }),
        }
      );
      const data = await response.json().catch(() => ({}));

      if (response.ok) {
        form.reset();
        clearFieldErrors();
        setStatus("");
        showPanel("success");
        const successMessage = document.getElementById(
          "reset-success-message"
        );
        if (successMessage) successMessage.focus();

        redirectTimer = window.setTimeout(() => {
          window.location.replace("/login?reset=success");
        }, REDIRECT_DELAY_MS);
        return;
      }

      if (response.status === 404) {
        showInvalid(data.message);
        return;
      }

      setStatus(
        data.message || "Unable to reset your password. Please try again.",
        "error"
      );
      status.focus();
    } catch {
      setStatus(
        "Unable to reach the server. Please check your connection.",
        "error"
      );
      status.focus();
    } finally {
      setBusy(false);
    }
  });

  window.addEventListener("pagehide", () => {
    if (redirectTimer) window.clearTimeout(redirectTimer);
  });

  void validateLink();
}

if (typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", initializeResetPage);
}

// Node.js can import the pure helpers in focused tests without a DOM.
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    parseResetContext,
    validatePassword,
    validateConfirmation,
  };
}
