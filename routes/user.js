"use strict";

const express = require("express");
const { authLimiter } = require("../middleware/rateLimiter");
const { signup, login, logout } = require("../controllers/user");

const router = express.Router();

router.post("/signup", authLimiter, signup);
router.post("/login", authLimiter, login);
router.post("/logout", authLimiter, logout);

module.exports = router;
