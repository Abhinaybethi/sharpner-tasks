"use strict";

const crypto = require("node:crypto");

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * CSRF protection for cookie-based authentication.
 *
 * Reads the CSRF token from the `csrf_token` cookie (set during login or
 * dashboard page load) and requires it as the `X-CSRF-Token` header on
 * state-changing requests. This prevents cross-site request forgery when
 * the JWT is stored in an HttpOnly cookie that is automatically sent by
 * the browser.
 */
function csrfProtection(request, response, next) {
  if (!STATE_CHANGING_METHODS.has(request.method)) {
    return next();
  }

  const cookieToken = request.cookies && request.cookies.csrf_token;
  const headerToken = request.headers["x-csrf-token"];

  if (!cookieToken || !headerToken || cookieToken !== headerToken) {
    return response.status(403).json({ message: "CSRF token mismatch." });
  }

  next();
}

/**
 * Generates a random CSRF token.
 */
function generateCsrfToken() {
  return crypto.randomBytes(24).toString("hex");
}

module.exports = { csrfProtection, generateCsrfToken };
