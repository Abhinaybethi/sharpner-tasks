"use strict";

const { DataTypes } = require("sequelize");
const { sequelize } = require("../config/database");
const crypto = require("node:crypto");
const User = require("./user");

const ForgotPasswordRequest = sequelize.define(
  "ForgotPasswordRequest",
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    userId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: User,
        key: "id",
      },
      onDelete: "CASCADE",
      field: "userId",
    },
    tokenHash: {
      type: DataTypes.CHAR(64),
      allowNull: false,
      unique: {
        name: "forgot_password_requests_token_hash_unique",
        msg: "This reset token has already been used.",
      },
      comment: "SHA-256 hash of the one-time reset token (stored hashed, never plaintext).",
      field: "tokenHash",
    },
    expiresAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
      comment: "Token expiration timestamp. Requests older than 15 minutes are rejected.",
      field: "expiresAt",
    },
    isActive: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
      comment: "Set to false when token is consumed or expired.",
      field: "isActive",
    },
    createdAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
      field: "createdAt",
    },
    updatedAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
      field: "updatedAt",
    },
  },
  {
    tableName: "forgot_password_requests",
    timestamps: true,
    indexes: [
      {
        name: "forgot_password_requests_user_id",
        fields: ["userId"],
      },
      {
        name: "forgot_password_requests_expires_at",
        fields: ["expiresAt"],
      },
    ],
  }
);

// One-to-many (from User's perspective): a user can have many forgot password requests.
// Many-to-One: each request belongs to exactly one user.
User.hasMany(ForgotPasswordRequest, {
  foreignKey: { name: "userId", allowNull: false },
  as: "forgotPasswordRequests",
});

ForgotPasswordRequest.belongsTo(User, {
  foreignKey: { name: "userId", allowNull: false },
  as: "user",
});

/**
 * Returns the SHA-256 hex digest stored in the database for a plaintext reset
 * token. The plaintext token itself is never persisted or logged.
 */
function hashResetToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

/**
 * Constant-time comparison between a plaintext reset token and the stored
 * SHA-256 digest. Returns false for any malformed input instead of throwing.
 */
function resetTokenMatches(token, storedHash) {
  if (
    typeof token !== "string" ||
    token.length === 0 ||
    typeof storedHash !== "string" ||
    !/^[a-f0-9]{64}$/i.test(storedHash)
  ) {
    return false;
  }

  const candidate = Buffer.from(hashResetToken(token), "hex");
  const expected = Buffer.from(storedHash, "hex");

  if (candidate.length !== expected.length) {
    return false;
  }

  return crypto.timingSafeEqual(candidate, expected);
}

/**
 * Generates a cryptographically secure random token (256 bits) and returns
 * its SHA-256 hash. The plaintext token is only kept in memory and is never
 * stored in the database or logged.
 */
function generateResetToken() {
  // 32 bytes = 256 bits of entropy; base64 keeps the URL compact.
  const raw = crypto.randomBytes(32);
  const token = raw.toString("base64");
  const hash = hashResetToken(token);
  return { token, hash };
}

module.exports = {
  ForgotPasswordRequest,
  generateResetToken,
  hashResetToken,
  resetTokenMatches,
};
