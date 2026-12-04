"use strict";

const axios = require("axios");
const { getMailConfig } = require("../config/mail");

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

class MailServiceError extends Error {
  constructor(message) {
    super(message);
    this.name = "MailServiceError";
  }
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Masks an address for server logs: "user@example.com" -> "u***@example.com". */
function maskEmail(email) {
  const value = String(email || "");
  const atIndex = value.indexOf("@");
  if (atIndex <= 0) return "***";
  return `${value[0]}***${value.slice(atIndex)}`;
}

function buildPasswordResetEmail({ name }) {
  const safeName = escapeHtml(String(name || "").trim() || "there");
  const subject = "Reset your Expense Tracker password";

  const textContent = [
    `Hi ${String(name || "").trim() || "there"},`,
    "",
    "We received a request to reset the password for your Expense Tracker account.",
    "This is a dummy reset email sent by the forgot-password flow.",
    "",
    "If you did not request a password reset, you can safely ignore this email.",
    "Your password has not been changed.",
    "",
    "— Expense Tracker",
  ].join("\n");

  const htmlContent = `
    <div style="font-family:Segoe UI,Arial,sans-serif;line-height:1.6;color:#0b2545">
      <h2 style="margin:0 0 16px">Reset your Expense Tracker password</h2>
      <p>Hi ${safeName},</p>
      <p>
        We received a request to reset the password for your Expense Tracker
        account. This is a dummy reset email sent by the forgot-password flow.
      </p>
      <p>
        If you did not request a password reset, you can safely ignore this
        email. Your password has not been changed.
      </p>
      <p style="margin-top:24px">— Expense Tracker</p>
    </div>
  `.trim();

  return { subject, textContent, htmlContent };
}

/**
 * Sends the forgot-password notification through Brevo's transactional email
 * API. Fails with a safe error when the provider rejects the request; the API
 * key is never included in the thrown message.
 */
async function sendPasswordResetEmail({ to, name }) {
  const recipient = String(to || "").trim().toLowerCase();

  if (!recipient || !EMAIL_PATTERN.test(recipient)) {
    throw new MailServiceError("Invalid recipient email address.");
  }

  const config = getMailConfig();
  const { subject, textContent, htmlContent } = buildPasswordResetEmail({ name });

  if (config.transport === "console") {
    // Local/demo transport: no external request, no real delivery. The
    // address is masked so personal data is not written to the log.
    console.warn(
      `[mail:console] Password reset email for ${maskEmail(
        recipient
      )} was not delivered. Set BREVO_API_KEY and MAIL_FROM_EMAIL to send real email.`
    );
    return { delivered: false, transport: "console" };
  }

  if (config.transport !== "brevo") {
    throw new MailServiceError(
      `Unsupported MAIL_TRANSPORT "${config.transport}". Use "brevo" or "console".`
    );
  }

  if (!config.apiKey || !config.fromEmail) {
    throw new MailServiceError(
      "Email service is not configured. Set BREVO_API_KEY and MAIL_FROM_EMAIL."
    );
  }

  try {
    const response = await axios.post(
      config.apiUrl,
      {
        sender: { email: config.fromEmail, name: config.fromName },
        to: [{ email: recipient, name: String(name || "").trim() || recipient }],
        subject,
        htmlContent,
        textContent,
      },
      {
        headers: {
          accept: "application/json",
          "api-key": config.apiKey,
          "content-type": "application/json",
        },
        timeout: config.timeoutMs,
      }
    );

    return {
      delivered: true,
      transport: "brevo",
      messageId: response.data && response.data.messageId,
    };
  } catch (error) {
    const status = error.response && error.response.status;
    const providerData = error.response && error.response.data;
    const providerMessage =
      providerData && (providerData.message || providerData.code || providerData.error);

    throw new MailServiceError(
      `Email provider rejected the request${status ? ` (${status})` : ""}${
        providerMessage ? `: ${providerMessage}` : "."
      }`
    );
  }
}

module.exports = {
  MailServiceError,
  sendPasswordResetEmail,
  buildPasswordResetEmail,
  maskEmail,
};
