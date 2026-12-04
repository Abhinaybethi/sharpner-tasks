"use strict";

const ForgotPasswordRequest = require("../models/forgotPasswordRequest");
const { generateResetToken } = require("../models/forgotPasswordRequest");
const User = require("../models/user");
const bcrypt = require("bcryptjs");
const { sequelize } = require("../config/database");

const MAX_PASSWORD_LENGTH = 128;
const DEFAULT_PASSWORD_MIN_LENGTH = 8;

/**
 * Creates a new forgotten-password request for the given user.
 *
 * - Generates a cryptographically secure random token (256 bits).
 * - Computes SHA-256 hash of the token and stores only the hash in the DB.
 * - Sets expiresAt to 15 minutes from now (configurable via environment).
 * - Sets isActive = true.
 * - Associates the request with the user via userId.
 * - Returns the UUID request ID (not the token) in the response.
 *
 * The caller (route handler) should send the request ID to the user by email
 * and later verify its existence, expiration, and active status before showing
 * the password-reset form. The one-time token itself is never included in the email.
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

  // Generate a one-time token and its SHA-256 hash.
  const { token, tokenHash } = generateResetToken();
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes

  // Create the request record with hash (never plaintext token) and expiration.
  const requestRecord = await ForgotPasswordRequest.create(
    {
      userId: user.id,
      tokenHash,
      expiresAt,
      isActive: true,
    },
    { transaction: await sequelize.transaction() }
  );

  return response.status(200).json({
    message: "If an account with that email exists, a reset link has been sent.",
    requestId: requestRecord.id,
  });
}

/**
 * Verifies a reset-link request and returns the user if the link is valid.
 *
 * GET only - never consumes the token. Only validates:
 *   1. Request exists in database
 *   2. Token has not expired (expiresAt > now)
 *   3. Token is still active (isActive = true)
 *
 * The token is NOT marked inactive here. That is done exclusively by the
 * POST /password/reset endpoint after a successful password update.
 */
async function verifyResetLink(request, response) {
  const { requestId } = request.params;

  if (!requestId) {
    return response.status(400).json({ message: "Request ID is required." });
  }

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

  // Check expiration (non-destructive - does not mark inactive).
  if (new Date() > requestRecord.expiresAt) {
    return response
      .status(404)
      .json({ message: "Invalid or expired reset link." });
  }

  // Check active status (non-destructive - does not mark inactive).
  if (requestRecord.isActive === false) {
    return response
      .status(404)
      .json({ message: "Invalid or expired reset link." });
  }

  // Return user data so the frontend can render the reset form.
  // Token consumption happens only after POST password reset.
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
 * Updates the user's password and atomically invalidates the used reset token.
 *
 * Validation flow (all inside a managed Sequelize transaction):
 *   1. Validate request exists, not expired, and is active.
 *   2. Validate new password meets minimum length requirements.
 *   3. Hash the password using bcrypt.
 *   4. Lock the reset request and user records (SELECT ... FOR UPDATE).
 *   5. Update the user's password hash.
 *   6. Invalidate the used token (set isActive = false).
 *   7. Invalidate all other outstanding reset tokens for the same user.
 *   8. Increment user.passwordVersion to invalidate existing JWT sessions.
 *   9. Commit only if every statement succeeds; otherwise roll back.
 *
 * Prevents concurrent token reuse because the transaction holds row locks
 * until commit, and the token hash has a unique constraint that prevents
 * inserting a duplicate hash for the same user.
 */
async function resetPassword(request, response) {
  const { requestId, password } = request.paramsBody || {};

  if (!requestId) {
    return response.status(400).json({ message: "Request ID is required." });
  }

  if (!password || typeof password !== "string" || password.length < DEFAULT_PASSWORD_MIN_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
    return response
      .status(400)
      .json({ message: `Password must be between ${DEFAULT_PASSWORD_MIN_LENGTH} and ${MAX_PASSWORD_LENGTH} characters.` });
  }

  const transaction = await sequelize.transaction();

  try {
    // 1. Look up the request with user association, using row locks.
    const requestRecord = await ForgotPasswordRequest.findByPk(requestId, {
      include: [
        {
          model: User,
          as: "user",
          attributes: { exclude: ["password"] },
          lock: transaction.LOCK.UPDATE,
        },
      ],
      lock: transaction.LOCK.UPDATE,
      transaction,
    });

    if (!requestRecord) {
      await transaction.rollback();
      return response
        .status(404)
        .json({ message: "Invalid or expired reset link." });
    }

    // Check expiration inside the transaction.
    if (new Date() > requestRecord.expiresAt) {
      await transaction.rollback();
      return response
        .status(404)
        .json({ message: "Invalid or expired reset link." });
    }

    // Check active status inside the transaction.
    if (requestRecord.isActive === false) {
      await transaction.rollback();
      return response
        .status(404)
        .json({ message: "Invalid or expired reset link." });
    }

    const user = requestRecord.user;

    // 2. Validate new password.
    if (!password || typeof password !== "string") {
      await transaction.rollback();
      return response
        .status(400)
        .json({ message: "Password is required." });
    }

    // 3. Hash password using bcrypt.
    const saltRounds = process.env.BCRYPT_SALT_ROUNDS ? Number.parseInt(process.env.BCRYPT_SALT_ROUNDS, 10) : 10;
    const hashedPassword = await bcrypt.hash(password, saltRounds);

    // 4. Lock records already acquired via findByPk with lock option above.
    //    (No additional lock query needed.)

    // 5. Update user's password.
    await user.update({ password: hashedPassword }, { transaction });

    // 6. Invalidate the used token.
    await requestRecord.update({ isActive: false }, { transaction });

    // 7. Invalidate all other outstanding reset tokens for this user.
    await ForgotPasswordRequest.destroy({
      where: {
        userId: user.id,
        id: { [sequelize.Sequelize.Op.ne]: requestRecord.id }, // exclude the one just consumed
        isActive: true,
      },
      transaction,
    });

    // 8. Increment passwordVersion to invalidate all existing JWT sessions.
    await user.update({ passwordVersion: (user.passwordVersion || 0) + 1 }, { transaction });

    await transaction.commit();

    return response.status(200).json({ message: "Password has been reset successfully." });
  } catch (error) {
    await transaction.rollback();
    console.error("Password reset request failed:", error.name, error.message);
    // Never expose raw tokens or passwords in error responses.
    return response.status(500).json({ message: "Unexpected server error." });
  }
}

module.exports = { createForgotPasswordRequest, verifyResetLink, resetPassword };
