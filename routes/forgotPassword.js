"use strict";

const express = require("express");
const {
  createForgotPasswordRequest,
  verifyResetLink,
  resetPassword,
} = require("../controllers/forgotPassword");

const router = express.Router();

// Public, unauthenticated route. This is called when the user enters their
// email in the forgot-password form. The response always returns the same
// generic message to prevent account enumeration.
router.post("/forgotpassword", createForgotPasswordRequest);

// Public, unauthenticated route. The request ID is part of the URL:
//   GET /password/resetpassword/:requestId
// The route verifies that the request exists, is still active, and returns
// the user data so the frontend can render the password-reset form.
router.get("/resetpassword/:requestId", verifyResetLink);

// Public, unauthenticated route. The user submits a new password through
// this endpoint after clicking the reset link. The link ID is verified
// in `verifyResetLink` (which already marks it inactive), and then the
// password is updated.
router.post("/resetpassword/:requestId", resetPassword);

module.exports = router;
