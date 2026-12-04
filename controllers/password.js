"use strict";

const User = require("../models/user");
const mailService = require("../services/mailService");

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL_LENGTH = 255;

// The same message is returned whether or not the address belongs to an
// account. This prevents attackers from using this endpoint to discover which
// email addresses are registered.
const GENERIC_RESET_MESSAGE =
  "If an account with that email exists, a password reset email has been sent. Please check your inbox.";

async function forgotPassword(request, response) {
  const { email } = request.body || {};

  if (!email || typeof email !== "string") {
    return response.status(400).json({ message: "Email is required." });
  }

  const normalizedEmail = email.trim().toLowerCase();

  if (
    !EMAIL_PATTERN.test(normalizedEmail) ||
    normalizedEmail.length > MAX_EMAIL_LENGTH
  ) {
    return response
      .status(400)
      .json({ message: "Enter a valid email address." });
  }

  try {
    const user = await User.findOne({ where: { email: normalizedEmail } });

    if (user) {
      try {
        await mailService.sendPasswordResetEmail({
          to: user.email,
          name: user.name,
        });
      } catch (error) {
        // Delivery problems are logged server-side but never exposed to the
        // client for a known address, otherwise the response would reveal
        // whether the account exists.
        console.error("Password reset email failed:", error.name);
      }
    }

    return response.status(200).json({ message: GENERIC_RESET_MESSAGE });
  } catch (error) {
    console.error("Forgot password request failed:", error.name);
    return response.status(500).json({ message: "Unexpected server error." });
  }
}

module.exports = { forgotPassword, GENERIC_RESET_MESSAGE };
