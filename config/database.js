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
      ...(process.env.DB_SSL_CA ? {
        ssl: {
          ca: require("fs").readFileSync(process.env.DB_SSL_CA),
          rejectUnauthorized: true,
          verifyIdentity: true,
        },
      } : {}),
      authPlugins: 'caching_sha2_password',
      allowPublicKeyRetrieval: true,
    },
    define: { underscored: true },
  }
);

const TOTAL_EXPENSE_COLUMN = "total_expense";
const TOTAL_EXPENSE_INDEX = "users_total_expense_idx";
// Composite index that matches the paginated expense query exactly:
// owner filter plus the deterministic `created_at DESC, id DESC` ordering.
const EXPENSE_PAGINATION_INDEX = "expenses_user_created_at_id";

async function addColumnIfMissing(tableName, columnName, definition) {
  const queryInterface = sequelize.getQueryInterface();
  const description = await queryInterface.describeTable(tableName);

  if (!description[columnName]) {
    await queryInterface.addColumn(tableName, columnName, definition);
    return true;
  }

  return false;
}

async function addIndexIfMissing(tableName, indexName, fields) {
  const queryInterface = sequelize.getQueryInterface();
  const indexes = await queryInterface.showIndex(tableName);

  if (!indexes.some((index) => index.name === indexName)) {
    await queryInterface.addIndex(tableName, fields, { name: indexName });
  }
}

async function backfillUserTotalExpenses() {
  await sequelize.query(`
    UPDATE users AS u
    LEFT JOIN (
      SELECT user_id,
             CAST(COALESCE(SUM(amount), 0) AS DECIMAL(18, 2)) AS total_amount
        FROM expenses
       GROUP BY user_id
    ) AS totals ON totals.user_id = u.id
       SET u.total_expense = COALESCE(totals.total_amount, 0)
  `);
}

/**
 * Non-destructive startup migration for databases that already contain the
 * users table. `sequelize.sync()` creates missing tables but does not add new
 * columns to an existing table, so premium and leaderboard fields are added
 * explicitly. `initializeDatabase()` completes before the HTTP server starts
 * listening, so no expense writes can race the one-time backfill.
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

  const totalExpenseAdded = await addColumnIfMissing(
    "users",
    TOTAL_EXPENSE_COLUMN,
    {
      type: DataTypes.DECIMAL(18, 2),
      allowNull: false,
      defaultValue: 0,
    }
  );

  // Older databases predate session invalidation. Add the version column
  // non-destructively so password resets can invalidate old JWTs.
  await addColumnIfMissing("users", "passwordVersion", {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0,
  });

  await addIndexIfMissing("users", TOTAL_EXPENSE_INDEX, [
    TOTAL_EXPENSE_COLUMN,
  ]);

  // The paginated expense table filters on `user_id` and orders by
  // `created_at DESC, id DESC`. With only the single-column indexes MySQL
  // reports "Using filesort" and has to sort every row of the owner before it
  // can return the page. This composite index answers the filter and the
  // ordering from a single key. It is added non-destructively; no column or
  // row is touched.
  await addIndexIfMissing("expenses", EXPENSE_PAGINATION_INDEX, [
    "user_id",
    "created_at",
    "id",
  ]);

  if (totalExpenseAdded) {
    await backfillUserTotalExpenses();
  }
}

async function initializeDatabase() {
  await sequelize.authenticate();

  // Import models here to avoid circular dependencies. Paths are relative to
  // this config directory, so the models live one level up.
  // This establishes Sequelize associations (User.hasMany(Expense/Order), etc.).
  require("../models/user");
  require("../models/expense");
  require("../models/order");
  require("../models/aiCorrection");
  require("../models/forgotPasswordRequest");
  require("../models/downloadedReport");

  await sequelize.sync();
  await migrateExistingSchema();
}

module.exports = { sequelize, initializeDatabase, migrateExistingSchema };
