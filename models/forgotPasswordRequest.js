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
        fields: ["userId"],
      },
      {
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
 * Generates a cryptographically secure random token (256 bits) and returns
 * its SHA-256 hash. The plaintext token is only kept in memory and is never
 * stored in the database or logged.
 */
function generateResetToken() {
  // 32 bytes = 256 bits of entropy, RFC 4122 v4 compatible format.
  const raw = crypto.randomBytes(32);
  const token = raw.toString("base64"); // 44 chars base64, URL-safe when trimmed
  const hash = crypto.createHash("sha256").update(token).digest("hex"); // 64 chars
  return { token, hash };
}

module.exports = { ForgotPasswordRequest, generateResetToken };
