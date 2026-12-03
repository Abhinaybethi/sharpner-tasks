"use strict";

require("dotenv").config();
const { Sequelize, DataTypes } = require("sequelize");

const sequelize = new Sequelize(
  process.env.DB_NAME || "expense_tracker",
  process.env.DB_USER || "expense_app",
  process.env.DB_PASSWORD || "",
  {
    host: process.env.DB_HOST || "localhost",
    port: Number(process.env.DB_PORT || 3306),
    dialect: "mysql",
    logging: false,
    dialectOptions: {
      authPlugins: 'caching_sha2_password',
      allowPublicKeyRetrieval: true,
    },
    define: { underscored: true },
  }
);

async function addColumnIfMissing(tableName, columnName, definition) {
  const queryInterface = sequelize.getQueryInterface();
  const description = await queryInterface.describeTable(tableName);

  if (!description[columnName]) {
    await queryInterface.addColumn(tableName, columnName, definition);
  }
}

/**
 * Non-destructive startup migration for databases that already contain the
 * users table. `sequelize.sync()` creates missing tables but does not add new
 * columns to existing tables, so premium fields are added explicitly.
 */
async function migrateExistingSchema() {
  await addColumnIfMissing("users", "is_premium", {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  });

  await addColumnIfMissing("users", "premium_activated_at", {
    type: DataTypes.DATE,
    allowNull: true,
  });
}

async function initializeDatabase() {
  await sequelize.authenticate();

  // Import models here to avoid circular dependencies. Paths are relative to
  // this config directory, so the models live one level up.
  // This establishes Sequelize associations (User.hasMany(Expense/Order), etc.).
  require("../models/user");
  require("../models/expense");
  require("../models/order");

  await sequelize.sync();
  await migrateExistingSchema();
}

module.exports = { sequelize, initializeDatabase, migrateExistingSchema };
