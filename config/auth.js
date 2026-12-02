"use strict";

const JWT_ALGORITHM = "HS256";
const PLACEHOLDER_SECRETS = new Set([
  "your_jwt_secret_change_in_production",
  "your_jwt_secret_change_me",
  "secret",
  "changeme",
]);
const MIN_SECRET_LENGTH = 32;

/**
 * Returns validated JWT configuration.
 *
 * The secret is read only from the environment. It is never logged or
 * returned in an API response.
 */
function getJwtConfig() {
  const secret = process.env.JWT_SECRET;

  if (!secret) {
    throw new Error("JWT_SECRET is required. Set it in the local .env file.");
  }

  if (
    PLACEHOLDER_SECRETS.has(secret) ||
    secret.length < MIN_SECRET_LENGTH
  ) {
    throw new Error(
      `JWT_SECRET must be a unique value of at least ${MIN_SECRET_LENGTH} characters.`
    );
  }

  return {
    secret,
    expiresIn: process.env.JWT_EXPIRES_IN || "1h",
    algorithm: JWT_ALGORITHM,
  };
}

/** Fails fast before the HTTP server starts. */
function validateAuthConfig() {
  getJwtConfig();
  return true;
}

module.exports = { getJwtConfig, validateAuthConfig, JWT_ALGORITHM };
