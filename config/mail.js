"use strict";

const DEFAULT_BREVO_API_URL = "https://api.brevo.com/v3/smtp/email";
const DEFAULT_TIMEOUT_MS = 10000;

function positiveIntegerFromEnv(name, fallback) {
  const value = Number.parseInt(process.env[name], 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * Reads the transactional-email configuration.
 *
 * Brevo (formerly Sendinblue) is used through its v3 HTTP API. The API key is
 * read only from the environment and is never logged or returned to a client.
 *
 * When no key is configured the "console" transport is used, which keeps the
 * forgot-password flow demonstrable on a local machine without sending a real
 * email. Delivery becomes active as soon as a key and verified sender are set.
 */
function getMailConfig() {
  const apiKey =
    process.env.BREVO_API_KEY || process.env.SENDINBLUE_API_KEY || "";
  const explicitTransport = String(
    process.env.MAIL_TRANSPORT || ""
  ).trim().toLowerCase();

  return {
    apiKey,
    fromEmail: String(
      process.env.MAIL_FROM_EMAIL || process.env.BREVO_FROM_EMAIL || ""
    )
      .trim()
      .toLowerCase(),
    fromName: String(process.env.MAIL_FROM_NAME || "Expense Tracker").trim(),
    transport:
      explicitTransport || (apiKey ? "brevo" : "console"),
    apiUrl: String(process.env.BREVO_API_URL || DEFAULT_BREVO_API_URL).trim(),
    timeoutMs: positiveIntegerFromEnv("MAIL_TIMEOUT_MS", DEFAULT_TIMEOUT_MS),
  };
}

function isMailConfigured() {
  const config = getMailConfig();
  return Boolean(config.apiKey && config.fromEmail);
}

module.exports = { getMailConfig, isMailConfigured };
