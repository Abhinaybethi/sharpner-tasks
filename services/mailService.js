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

function normalizeResetUrl(resetUrl) {
  const value = String(resetUrl || "").trim();

  if (!/^https?:\/\/[^\s]+$/i.test(value)) {
    throw new MailServiceError("A valid password reset URL is required.");
  }

  return value;
}

function buildPasswordResetEmail({ name, resetUrl, expiresInMinutes = 15 }) {
  const safeName = escapeHtml(String(name || "").trim() || "there");
  const safeResetUrl = escapeHtml(normalizeResetUrl(resetUrl));
  const expiryMinutes = Number.isFinite(Number(expiresInMinutes))
    ? Math.max(1, Number(expiresInMinutes))
    : 15;
  const subject = "Reset your Expense Tracker password";

  const textContent = [
    `Hi ${String(name || "").trim() || "there"},`,
    "",
    "We received a request to reset the password for your Expense Tracker account.",
    "Open the link below to choose a new password:",
    "",
    normalizeResetUrl(resetUrl),
    "",
    `This link expires in ${expiryMinutes} minutes and can be used only once.`,
    "If you did not request a password reset, you can safely ignore this email.",
    "Your password has not been changed.",
    "",
    "— Expense Tracker",
  ].join("\n");

  const htmlContent = `
    <div style="margin:0;padding:0;background:#f3f9ff">
      <div style="max-width:560px;margin:0 auto;padding:32px 20px;font-family:Segoe UI,Arial,sans-serif;line-height:1.6;color:#071a33">
        <div style="padding:28px 30px;border:1px solid #dde9f7;border-radius:22px;background:#ffffff">
          <p style="margin:0 0 6px;color:#007de9;font-size:12px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase">
            Expense Tracker
          </p>
          <h2 style="margin:0 0 16px;font-size:24px;line-height:1.2;color:#071a33">
            Reset your password
          </h2>
          <p style="margin:0 0 14px">Hi ${safeName},</p>
          <p style="margin:0 0 22px">
            We received a request to reset the password for your Expense Tracker
            account. Choose a new password using the button below.
          </p>
          <p style="margin:0 0 24px">
            <a href="${safeResetUrl}"
               style="display:inline-block;padding:13px 22px;border-radius:12px;background:linear-gradient(135deg,#0034eb,#007de9 60%,#02eac0);color:#ffffff;font-size:15px;font-weight:700;text-decoration:none">
              Reset my password
            </a>
          </p>
          <p style="margin:0 0 8px;color:#5c7290;font-size:13px">
            If the button does not work, copy and paste this link into your browser:
          </p>
          <p style="margin:0 0 22px;word-break:break-all;font-size:13px">
            <a href="${safeResetUrl}" style="color:#007de9">${safeResetUrl}</a>
          </p>
          <p style="margin:0 0 14px;padding:12px 14px;border-radius:10px;background:#eaf4ff;color:#22395c;font-size:13px">
            This link expires in ${expiryMinutes} minutes and can be used only once.
          </p>
          <p style="margin:0;color:#5c7290;font-size:13px">
            If you did not request a password reset, you can safely ignore this
            email. Your password has not been changed.
          </p>
        </div>
        <p style="margin:18px 0 0;text-align:center;color:#5c7290;font-size:12px">
          Private by design. Your data stays yours.
        </p>
      </div>
    </div>
  `.trim();

  return { subject, textContent, htmlContent };
}

/**
 * Sends the forgot-password notification through Brevo's transactional email
 * API. Fails with a safe error when the provider rejects the request; the API
 * key and the reset token are never included in the thrown message or logs.
 */
async function sendPasswordResetEmail({ to, name, resetUrl, expiresInMinutes }) {
  const recipient = String(to || "").trim().toLowerCase();

  if (!recipient || !EMAIL_PATTERN.test(recipient)) {
    throw new MailServiceError("Invalid recipient email address.");
  }

  const config = getMailConfig();
  const { subject, textContent, htmlContent } = buildPasswordResetEmail({
    name,
    resetUrl,
    expiresInMinutes,
  });

  if (config.transport === "console") {
    // Local/demo transport: no external request, no real delivery. The
    // address is masked and the reset URL (which contains the one-time token)
    // is never written to the log.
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
