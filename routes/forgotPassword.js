"use strict";

const express = require("express");
const { passwordResetLimiter } = require("../middleware/rateLimiter");
const {
  createForgotPasswordRequest,
  verifyResetLink,
  resetPassword,
} = require("../controllers/forgotPassword");

const router = express.Router();

// Public, unauthenticated route. This is called when the user enters their
// email in the forgot-password form. The response always returns the same
// generic message to prevent account enumeration. The dedicated limiter caps
// how many reset requests one client can trigger.
router.post("/forgotpassword", passwordResetLimiter, createForgotPasswordRequest);

// GET /forgotpassword/resetpassword/:requestId
// Validates the token existence, expiration, and active status without
// consuming it. The frontend uses this to display the password-reset form.
// Never mark the token as inactive during GET.
router.get("/resetpassword/:requestId", verifyResetLink);

// POST /forgotpassword/resetpassword/:requestId
// Performs the actual password reset. This endpoint:
//   - Validates token existence, expiration, and active status
 //   - Validates the new password
 //   - Hashes the password using bcrypt
 //   - Uses a managed Sequelize transaction
 //   - Locks the reset request and user records
 //   - Updates the password and invalidates the token atomically
 //   - Invalidates other outstanding reset tokens for that user
 //   - Increments passwordVersion to invalidate existing JWT sessions
router.post("/resetpassword/:requestId", resetPassword);

module.exports = router;
