"use strict";

const {
  ForgotPasswordRequest,
  generateResetToken,
  resetTokenMatches,
} = require("../models/forgotPasswordRequest");
const User = require("../models/user");
const bcrypt = require("bcryptjs");
const { sequelize } = require("../config/database");
const mailService = require("../services/mailService");

const MAX_PASSWORD_LENGTH = 128;
const DEFAULT_PASSWORD_MIN_LENGTH = 8;
const RESET_LINK_TTL_MINUTES = 15;
const MAX_EMAIL_LENGTH = 255;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// The same response is used for known and unknown addresses so this endpoint
// cannot be used to enumerate accounts.
const GENERIC_RESET_MESSAGE =
  "If an account with that email exists, a reset link has been sent.";
const INVALID_LINK_MESSAGE = "Invalid or expired reset link.";

function isUuid(value) {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

function readToken(source) {
  const value = source && source.token;
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Resolves the externally reachable base URL used in reset emails.
 * APP_BASE_URL wins; otherwise the request host is used so local development
 * works without extra configuration.
 */
function resolveBaseUrl(request) {
  const configured = String(process.env.APP_BASE_URL || "")
    .trim()
    .replace(/\/+$/, "");

  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return configured;
      }
    } catch {
      // Fall through to the request host.
    }
  }

  const forwardedProto = String(request.get("x-forwarded-proto") || "")
    .split(",")[0]
    .trim();
  const protocol = forwardedProto || request.protocol || "http";
  const host =
    request.get("host") || `localhost:${process.env.PORT || 3000}`;

  return `${protocol}://${host}`;
}

function buildResetUrl(request, requestId, token) {
  const baseUrl = resolveBaseUrl(request);
  return `${baseUrl}/password/reset/${encodeURIComponent(
    requestId
  )}?token=${encodeURIComponent(token)}`;
}

/**
 * Creates a new forgotten-password request for the given user.
 *
 * - Generates a cryptographically secure random token (256 bits).
 * - Computes the SHA-256 hash and stores only the hash in the database.
 * - Sets expiresAt to 15 minutes from now.
 * - Emails a one-time link containing the request id and plaintext token.
 * - Always returns the same generic response, whether or not the account
 *   exists or the email provider is reachable.
 */
async function createForgotPasswordRequest(request, response) {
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

  const user = await User.findOne({ where: { email: normalizedEmail } });

  if (!user) {
    // Do not reveal whether the address belongs to an account.
    return response.status(200).json({ message: GENERIC_RESET_MESSAGE });
  }

  const { token, hash: tokenHash } = generateResetToken();
  const expiresAt = new Date(
    Date.now() + RESET_LINK_TTL_MINUTES * 60 * 1000
  );

  const requestRecord = await ForgotPasswordRequest.create({
    userId: user.id,
    tokenHash,
    expiresAt,
    isActive: true,
  });

  const resetUrl = buildResetUrl(request, requestRecord.id, token);

  try {
    await mailService.sendPasswordResetEmail({
      to: user.email,
      name: user.name,
      resetUrl,
      expiresInMinutes: RESET_LINK_TTL_MINUTES,
    });
  } catch (error) {
    // Delivery failures must not change the response shape. The error is
    // sanitized by the mail service and never contains the token or API key.
    console.error(
      "Password reset email delivery failed:",
      error.name,
      error.message
    );
  }

  return response.status(200).json({ message: GENERIC_RESET_MESSAGE });
}

/**
 * Verifies a reset link without consuming it.
 *
 * Validates, in order:
 *   1. Request id is a well-formed UUID and exists.
 *   2. Supplied plaintext token matches the stored SHA-256 hash.
 *   3. Token has not expired.
 *   4. Token is still active.
 *
 * The token is NOT marked inactive here. That happens only after a successful
 * password update.
 */
async function verifyResetLink(request, response) {
  response.set("Cache-Control", "no-store");

  const { requestId } = request.params;
  const token = readToken(request.query);

  if (!isUuid(requestId)) {
    return response.status(404).json({ message: INVALID_LINK_MESSAGE });
  }

  if (!token) {
    return response.status(404).json({ message: INVALID_LINK_MESSAGE });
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
    return response.status(404).json({ message: INVALID_LINK_MESSAGE });
  }

  // Token hash check first: a request id alone must never authorize a reset.
  if (!resetTokenMatches(token, requestRecord.tokenHash)) {
    return response.status(404).json({ message: INVALID_LINK_MESSAGE });
  }

  if (new Date() > requestRecord.expiresAt) {
    return response.status(404).json({ message: INVALID_LINK_MESSAGE });
  }

  if (requestRecord.isActive === false) {
    return response.status(404).json({ message: INVALID_LINK_MESSAGE });
  }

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
 *   1. Validate request id, token hash, expiration, and active status.
 *   2. Validate the new password and confirmation.
 *   3. Hash the password using bcrypt.
 *   4. Lock the reset request and user records (SELECT ... FOR UPDATE).
 *   5. Update the user's password hash.
 *   6. Invalidate the used token and any other outstanding tokens.
 *   7. Increment passwordVersion to invalidate existing JWT sessions.
 *   8. Commit only if every statement succeeds; otherwise roll back.
 */
async function resetPassword(request, response) {
  response.set("Cache-Control", "no-store");

  const { requestId } = request.params || {};
  const body = request.body || {};
  const { password, confirmPassword } = body;
  const token = readToken(body) || readToken(request.query);

  if (!isUuid(requestId) || !token) {
    return response.status(404).json({ message: INVALID_LINK_MESSAGE });
  }

  if (
    !password ||
    typeof password !== "string" ||
    password.length < DEFAULT_PASSWORD_MIN_LENGTH ||
    password.length > MAX_PASSWORD_LENGTH
  ) {
    return response.status(400).json({
      message: `Password must be between ${DEFAULT_PASSWORD_MIN_LENGTH} and ${MAX_PASSWORD_LENGTH} characters.`,
    });
  }

  // The browser form always sends confirmPassword. API clients that omit it
  // remain compatible; when present it must match exactly.
  if (
    confirmPassword !== undefined &&
    (typeof confirmPassword !== "string" || confirmPassword !== password)
  ) {
    return response
      .status(400)
      .json({ message: "Passwords do not match." });
  }

  const transaction = await sequelize.transaction();

  try {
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
      return response.status(404).json({ message: INVALID_LINK_MESSAGE });
    }

    // The request id is public (it travels in the URL); the token is the
    // secret. Without a matching SHA-256 hash the reset is rejected.
    if (!resetTokenMatches(token, requestRecord.tokenHash)) {
      await transaction.rollback();
      return response.status(404).json({ message: INVALID_LINK_MESSAGE });
    }

    if (new Date() > requestRecord.expiresAt) {
      await transaction.rollback();
      return response.status(404).json({ message: INVALID_LINK_MESSAGE });
    }

    if (requestRecord.isActive === false) {
      await transaction.rollback();
      return response.status(404).json({ message: INVALID_LINK_MESSAGE });
    }

    const user = requestRecord.user;

    if (!user) {
      await transaction.rollback();
      return response.status(404).json({ message: INVALID_LINK_MESSAGE });
    }

    const saltRounds = process.env.BCRYPT_SALT_ROUNDS
      ? Number.parseInt(process.env.BCRYPT_SALT_ROUNDS, 10)
      : 10;
    const hashedPassword = await bcrypt.hash(password, saltRounds);

    await user.update({ password: hashedPassword }, { transaction });

    // Consume this token and invalidate every other outstanding token so a
    // single reset cannot be replayed or raced.
    await requestRecord.update({ isActive: false }, { transaction });

    await ForgotPasswordRequest.destroy({
      where: {
        userId: user.id,
        id: { [sequelize.Sequelize.Op.ne]: requestRecord.id },
        isActive: true,
      },
      transaction,
    });

    // Increment passwordVersion to invalidate all existing JWT sessions.
    await user.update(
      { passwordVersion: (user.passwordVersion || 0) + 1 },
      { transaction }
    );

    await transaction.commit();

    return response.status(200).json({
      message: "Password has been reset successfully.",
      redirect: "/login",
    });
  } catch (error) {
    if (!transaction.finished) {
      try {
        await transaction.rollback();
      } catch {
        // Ignore rollback failures; the original error is more useful.
      }
    }

    console.error(
      "Password reset request failed:",
      error.name,
      error.message
    );
    // Never expose raw tokens, passwords, or provider details.
    return response.status(500).json({ message: "Unexpected server error." });
  }
}

module.exports = {
  createForgotPasswordRequest,
  verifyResetLink,
  resetPassword,
  resolveBaseUrl,
  buildResetUrl,
};
