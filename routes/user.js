"use strict";

const express = require("express");
const { authLimiter } = require("../middleware/rateLimiter");
const { authenticate } = require("../middleware/authenticate");
const { signup, login, logout, getProfile } = require("../controllers/user");

const router = express.Router();

router.post("/signup", authLimiter, signup);
router.post("/login", authLimiter, login);
router.post("/logout", authLimiter, logout);
router.get("/profile", authenticate, getProfile);

module.exports = router;
