"use strict";

const rateLimit = require("express-rate-limit");

const DEFAULT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const DEFAULT_MAX_REQUESTS = 10;

function positiveIntegerFromEnv(name, fallback) {
  const value = Number.parseInt(process.env[name], 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

// Production defaults remain strict. The test suite sets
// AUTH_RATE_LIMIT_MAX high enough to exercise many users from one IP.
const authLimiter = rateLimit({
  windowMs: positiveIntegerFromEnv(
    "AUTH_RATE_LIMIT_WINDOW_MS",
    DEFAULT_WINDOW_MS
  ),
  max: positiveIntegerFromEnv("AUTH_RATE_LIMIT_MAX", DEFAULT_MAX_REQUESTS),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    message: "Too many requests. Please try again later.",
  },
});

module.exports = { authLimiter };
