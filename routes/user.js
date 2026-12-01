"use strict";

const express = require("express");
const { authLimiter } = require("../middleware/rateLimiter");
const { signup, login } = require("../controllers/user");

const router = express.Router();

router.post("/signup", authLimiter, signup);
router.post("/login", authLimiter, login);

module.exports = router;
