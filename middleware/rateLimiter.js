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

// Dedicated limiter for password-reset requests. These trigger an email, so
// they are capped separately and more strictly than ordinary authentication
// traffic.
const passwordResetLimiter = rateLimit({
  windowMs: positiveIntegerFromEnv(
    "PASSWORD_RESET_RATE_LIMIT_WINDOW_MS",
    DEFAULT_WINDOW_MS
  ),
  max: positiveIntegerFromEnv("PASSWORD_RESET_RATE_LIMIT_MAX", 5),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    message: "Too many password reset requests. Please try again later.",
  },
});

// Dedicated limiter for AI endpoints. These calls may trigger local model
// inference, so they are capped independently from authentication traffic.
const aiLimiter = rateLimit({
  windowMs: positiveIntegerFromEnv(
    "AI_RATE_LIMIT_WINDOW_MS",
    DEFAULT_WINDOW_MS
  ),
  max: positiveIntegerFromEnv("AI_RATE_LIMIT_MAX", 30),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    message: "Too many AI requests. Please try again later.",
  },
});

// Report generation uploads a CSV to S3, so it is capped per window to keep
// storage and provider costs bounded.
const reportLimiter = rateLimit({
  windowMs: positiveIntegerFromEnv(
    "REPORT_RATE_LIMIT_WINDOW_MS",
    DEFAULT_WINDOW_MS
  ),
  max: positiveIntegerFromEnv("REPORT_RATE_LIMIT_MAX", 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    message: "Too many report requests. Please try again later.",
  },
});

module.exports = {
  authLimiter,
  aiLimiter,
  passwordResetLimiter,
  reportLimiter,
};
