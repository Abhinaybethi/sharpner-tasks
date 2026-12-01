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
        msg: "User already exists",
      },
      validate: {
        isEmail: { msg: "Enter a valid email address." },
      },
    },
    passwordHash: {
      type: DataTypes.STRING(255),
      allowNull: false,
      field: "password_hash",
    },
  },
  {
    tableName: "users",
    timestamps: true,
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
