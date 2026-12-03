"use strict";

const express = require("express");
const { authenticate } = require("../middleware/authenticate");
const { csrfProtection } = require("../middleware/csrf");
const { requirePremium } = require("../middleware/requirePremium");
const {
  createPremiumOrder,
  getLeaderboard,
  getPremiumStatus,
  handleCashfreeWebhook,
  verifyPremiumOrder,
} = require("../controllers/premium");

const router = express.Router();

// Provider-to-server webhook. Cashfree cannot send a JWT or CSRF token; this
// route is authenticated by the raw-body HMAC signature instead.
router.post("/webhook", handleCashfreeWebhook);

router.use(authenticate);

router.get("/status", getPremiumStatus);
router.get("/leaderboard", requirePremium, getLeaderboard);
router.post("/orders", csrfProtection, createPremiumOrder);
router.post("/orders/:orderId/verify", csrfProtection, verifyPremiumOrder);

module.exports = router;
