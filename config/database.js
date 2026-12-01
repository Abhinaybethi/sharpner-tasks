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
  await sequelize.sync();
}

module.exports = { sequelize, initializeDatabase };
