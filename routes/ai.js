"use strict";

const express = require("express");
const { authenticate } = require("../middleware/authenticate");
const { csrfProtection } = require("../middleware/csrf");
const { aiLimiter } = require("../middleware/rateLimiter");
const { categorize, parseExpense, recordCorrection, insights, status } = require("../controllers/ai");

const router = express.Router();
const MAX_AI_BODY_BYTES = 8 * 1024;

// AI payloads are tiny (one description or one short sentence). Reject larger
// bodies before they reach model inference.
router.use((request, response, next) => {
  const contentLength = Number(request.headers["content-length"] || 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_AI_BODY_BYTES) {
    return response.status(413).json({ message: "AI request body is too large." });
  }
  return next();
});

router.use(authenticate);
router.use(aiLimiter);

router.get("/status", status);
router.get("/insights", insights);
router.post("/categorize", csrfProtection, categorize);
router.post("/parse-expense", csrfProtection, parseExpense);
router.post("/corrections", csrfProtection, recordCorrection);

module.exports = router;
