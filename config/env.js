"use strict";

const REQUIRED_ENV_VARS = [
  "DB_HOST",
  "DB_PORT",
  "DB_NAME",
  "DB_USER",
  "DB_PASSWORD",
  "JWT_SECRET",
];

function isBlank(value) {
  return value === undefined || value === null || String(value).trim() === "";
}

/**
 * Validates required environment configuration without exposing secret values.
 * It reports missing names only so operators know what to set.
 */
function validateRuntimeConfig() {
  const missing = REQUIRED_ENV_VARS.filter((name) => isBlank(process.env[name]));

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment configuration: ${missing.join(", ")}`
    );
  }

  const portValue = process.env.PORT;
  if (!isBlank(portValue)) {
    const port = Number(portValue);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error("PORT must be an integer between 1 and 65535.");
    }
  }

  return true;
}

module.exports = { validateRuntimeConfig, REQUIRED_ENV_VARS };
