"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { Sequelize } = require("sequelize");

const dialect = process.env.DB_DIALECT || "sqlite";

function createSequelize() {
  if (dialect === "mysql") {
    return new Sequelize(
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
  }

  const storage =
    process.env.DB_STORAGE ||
    path.join(__dirname, "..", "data", "expense-tracker.sqlite");

  if (storage !== ":memory:") {
    fs.mkdirSync(path.dirname(storage), { recursive: true });
  }

  return new Sequelize({
    dialect: "sqlite",
    storage,
    logging: false,
    define: { underscored: true },
  });
}

const sequelize = createSequelize();

async function initializeDatabase() {
  await sequelize.authenticate();
  await sequelize.sync();
}

module.exports = { sequelize, initializeDatabase, dialect };
