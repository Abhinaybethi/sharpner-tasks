"use strict";

const crypto = require("node:crypto");

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const CSRF_COOKIE_NAME = "csrf_token";
const CSRF_COOKIE_MAX_AGE = 7 * 24 * 60 * 60 * 1000; // 7 days

/**
 * CSRF protection for cookie-based authentication.
 *
 * Reads the CSRF token from the `csrf_token` cookie and requires the same
 * value in the `X-CSRF-Token` header on state-changing requests. This
 * prevents cross-site request forgery when the JWT cookie is sent by the
 * browser automatically.
 */
function csrfProtection(request, response, next) {
  if (!STATE_CHANGING_METHODS.has(request.method)) {
    return next();
  }

  const cookieToken = request.cookies && request.cookies[CSRF_COOKIE_NAME];
  const headerToken = request.headers["x-csrf-token"];

  if (!cookieToken || !headerToken || cookieToken !== headerToken) {
    return response.status(403).json({ message: "CSRF token mismatch." });
  }

  next();
}

function generateCsrfToken() {
  return crypto.randomBytes(24).toString("hex");
}

function csrfCookieOptions() {
  return {
    httpOnly: false, // The frontend must read this value to send the header.
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: CSRF_COOKIE_MAX_AGE,
    path: "/",
  };
}

/** Sets the CSRF cookie using the same options everywhere. */
function setCsrfCookie(response, token) {
  response.cookie(CSRF_COOKIE_NAME, token, csrfCookieOptions());
}

function clearCsrfCookie(response) {
  response.clearCookie(CSRF_COOKIE_NAME, { path: "/" });
}

module.exports = {
  csrfProtection,
  generateCsrfToken,
  csrfCookieOptions,
  setCsrfCookie,
  clearCsrfCookie,
  CSRF_COOKIE_NAME,
};
