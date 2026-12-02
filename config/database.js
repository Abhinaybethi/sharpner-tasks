"use strict";

require("dotenv").config();
const { Sequelize } = require("sequelize");

const sequelize = new Sequelize(
  process.env.DB_NAME || "expense_tracker",
  process.env.DB_USER || "root",
  process.env.DB_PASSWORD || "",
  {
    host: process.env.DB_HOST || "localhost",
    port: Number(process.env.DB_PORT || 3306),
    dialect: "mysql",
    logging: false,
    define: { underscored: true },
  }
);

async function initializeDatabase() {
  await sequelize.authenticate();

  // Import models here to avoid circular dependencies. Paths are relative to
  // this config directory, so the models live one level up.
  // This establishes Sequelize associations (User.hasMany(Expense), etc.).
  require("../models/user");
  require("../models/expense");

  await sequelize.sync();
}

module.exports = { sequelize, initializeDatabase };
