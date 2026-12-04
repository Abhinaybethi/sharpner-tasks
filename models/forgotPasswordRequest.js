"use strict";

const { DataTypes } = require("sequelize");
const { sequelize } = require("../config/database");
const User = require("./user");

// UUID v4 generator is provided by the `uuid` package (already a dependency).
const uuid = require("uuid");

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
    },
    isActive: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    },
  },
  {
    tableName: "forgot_password_requests",
    timestamps: true,
    // Ensure the UUID column stores a standard v4 string and not a binary blob.
    underscored: false,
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

module.exports = ForgotPasswordRequest;
