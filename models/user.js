"use strict";

const { DataTypes } = require("sequelize");
const { sequelize } = require("../config/database");

const User = sequelize.define(
  "User",
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    name: {
      type: DataTypes.STRING(100),
      allowNull: false,
      validate: {
        notEmpty: { msg: "Name is required." },
        len: { args: [1, 100], msg: "Name must be at most 100 characters." },
      },
    },
    email: {
      type: DataTypes.STRING(255),
      allowNull: false,
      unique: {
        name: "users_email_unique",
        msg: "Email already registered",
      },
      validate: {
        isEmail: { msg: "Enter a valid email address." },
      },
    },
    password: {
      type: DataTypes.STRING(255),
      allowNull: false,
      validate: {
        notEmpty: { msg: "Password is required." },
      },
    },
    isPremium: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    premiumActivatedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    totalExpense: {
      type: DataTypes.DECIMAL(18, 2),
      allowNull: false,
      defaultValue: 0,
    },
    passwordVersion: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
      comment: "Incremented on every password change to invalidate existing JWT sessions.",
      field: "passwordVersion",
    },
  },
  {
    tableName: "users",
    timestamps: true,
    // The leaderboard index is created by the startup migration. Keeping it out
    // of the model avoids `sync()` trying to index a column that an older
    // database has not received yet.
    hooks: {
      beforeValidate(user) {
        if (typeof user.name === "string") {
          user.name = user.name.trim();
        }

        if (typeof user.email === "string") {
          user.email = user.email.trim().toLowerCase();
        }
      },
    },
  }
);

module.exports = User;
