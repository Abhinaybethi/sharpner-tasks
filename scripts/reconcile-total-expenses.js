"use strict";

// Safe reconciliation check for users.total_expense.
//
// Default: read-only. Reports every user whose stored total differs from the
// sum of their expense rows and exits non-zero when drift is found.
//
// --fix: repairs the drifted totals with the same SQL aggregation used by the
// one-time startup backfill. Never deletes users or expenses.

require("dotenv").config();

const { sequelize } = require("../config/database");

const MISMATCH_QUERY = `
  SELECT u.id,
         u.name,
         u.total_expense AS stored_total,
         COALESCE(t.actual_total, 0) AS actual_total
    FROM users AS u
    LEFT JOIN (
      SELECT user_id,
             CAST(COALESCE(SUM(amount), 0) AS DECIMAL(18, 2)) AS actual_total
        FROM expenses
       GROUP BY user_id
    ) AS t ON t.user_id = u.id
   WHERE CAST(u.total_expense AS DECIMAL(18, 2))
         <> COALESCE(t.actual_total, 0)
   ORDER BY u.id ASC
`;

const BACKFILL_QUERY = `
  UPDATE users AS u
  LEFT JOIN (
    SELECT user_id,
           CAST(COALESCE(SUM(amount), 0) AS DECIMAL(18, 2)) AS actual_total
      FROM expenses
     GROUP BY user_id
  ) AS t ON t.user_id = u.id
     SET u.total_expense = COALESCE(t.actual_total, 0)
`;

async function main() {
  const shouldFix = process.argv.includes("--fix");

  try {
    const mismatches = await sequelize.query(MISMATCH_QUERY, {
      type: sequelize.QueryTypes.SELECT,
    });

    if (mismatches.length === 0) {
      console.log("total_expense is consistent with expenses for every user.");
      return;
    }

    console.log(`Found ${mismatches.length} inconsistent user total(s):`);
    for (const row of mismatches) {
      console.log(
        `  user ${row.id} (${row.name}): stored ${row.stored_total}, actual ${row.actual_total}`
      );
    }

    if (!shouldFix) {
      console.log("Re-run with --fix to repair these totals.");
      process.exitCode = 1;
      return;
    }

    await sequelize.query(BACKFILL_QUERY);
    console.log("Recomputed total_expense for all users from expenses.");
  } finally {
    await sequelize.close();
  }
}

void (async () => {
  try {
    await main();
  } catch (error) {
    console.error("Reconciliation failed:", error.name || "Error");
    process.exitCode = 1;
  }
})();
