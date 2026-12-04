"use strict";

const express = require("express");
const { passwordResetLimiter } = require("../middleware/rateLimiter");
const { forgotPassword } = require("../controllers/password");

const router = express.Router();

// Public, unauthenticated route. The CSRF guard is intentionally not applied
// because this endpoint does not read or change authenticated session state.
router.post("/forgotpassword", passwordResetLimiter, forgotPassword);

module.exports = router;
