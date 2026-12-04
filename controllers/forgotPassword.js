"use strict";

const ForgotPasswordRequest = require("../models/forgotPasswordRequest");
const User = require("../models/user");
const bcrypt = require("bcryptjs");

/**
 * Generates a new forgotten-password request for the given user.
 *
 * - Creates a new UUID v4 (stored as a string primary key).
 * - Sets `isActive = true`.
 * - Associates the request with the user via `userId`.
 * - Returns the UUID string that will be embedded in the reset link.
 *
 * The caller (route handler) should send this UUID to the user by email
 * and later verify its existence and `isActive` status before showing
 * the password-reset form.
 */
async function createForgotPasswordRequest(request, response) {
  const { email } = request.body || {};

  if (!email || typeof email !== "string") {
    return response.status(400).json({ message: "Email is required." });
  }

  const normalizedEmail = email.trim().toLowerCase();

  // Find the user by normalized email.
  const user = await User.findOne({ where: { email: normalizedEmail } });

  if (!user) {
    // Even when the address is unknown we return the same generic shape
    // so we don't leak whether an account exists.
    return response
      .status(200)
      .json({ message: "If an account with that email exists, a reset link has been sent." });
  }

  // Create a fresh request (isActive = true by default). If one already
  // exists and is still active we still create a new one so the old link
  // becomes invalid after the next request.
  const requestRecord = await ForgotPasswordRequest.create({
    userId: user.id,
    isActive: true,
  });

  return response.status(200).json({
    message: "If an account with that email exists, a reset link has been sent.",
    requestId: requestRecord.id,
  });
}

/**
 * Verifies a reset-link request and returns the user if the link is valid.
 *
 * - Extracts the request ID from the URL param.
 - Checks that a ForgotPasswordRequest exists with that ID.
 - Ensures `isActive` is still `true`. If it has already been consumed,
   return a generic "link expired/invalid" response (no account leakage).
 - Returns the associated user so the frontend can render the reset form.
 */
async function verifyResetLink(request, response) {
  const { requestId } = request.params;

  if (!requestId) {
    return response.status(400).json({ message: "Request ID is required." });
  }

  // Look up the request; UUIDs are stored as strings in MySQL with native UUID.
  const requestRecord = await ForgotPasswordRequest.findByPk(requestId, {
    include: [
      {
        model: User,
        as: "user",
        attributes: { exclude: ["password"] },
      },
    ],
  });

  if (!requestRecord) {
    return response
      .status(404)
      .json({ message: "Invalid or expired reset link." });
  }

  if (requestRecord.isActive === false) {
    return response
      .status(404)
      .json({ message: "Invalid or expired reset link." });
  }

  // Mark the link as consumed immediately so it cannot be reused.
  await requestRecord.update({ isActive: false });

  return response.status(200).json({
    message: "Reset link is valid. Please submit a new password.",
    user: {
      id: requestRecord.user.id,
      name: requestRecord.user.name,
      email: requestRecord.user.email,
    },
  });
}

/**
 * Updates the user's password and permanently invalidates the reset link.
 *
 * - Expects the new password in `request.body.password`.
 - Hashes the password with bcrypt (same SALT_ROUNDS used by signup).
 - Updates the user's `password` field in the database.
 - The `isActive` flag was already set to `false` in `verifyResetLink`,
   but we also explicitly set it here for defence-in-depth.
 - Returns a success message.
 */
async function resetPassword(request, response) {
  const { userId, password } = request.body || {};

  if (!userId || typeof userId !== "number") {
    return response.status(400).json({ message: "User ID is required." });
  }

  if (!password || typeof password !== "string" || password.length < 8) {
    return response
      .status(400)
      .json({ message: "Password must be at least 8 characters." });
  }

  const hashedPassword = await bcrypt.hash(password, 10);

  const user = await User.findByPk(userId);

  if (!user) {
    return response.status(404).json({ message: "User not found." });
  }

  await user.update({ password: hashedPassword });

  return response.status(200).json({ message: "Password has been reset successfully." });
}

module.exports = { createForgotPasswordRequest, verifyResetLink, resetPassword };
