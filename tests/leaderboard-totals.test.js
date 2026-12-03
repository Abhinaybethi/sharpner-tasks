"use strict";

// Exactly five focused tests for the transactional user expense totals and the
// precomputed leaderboard. Always runs against the isolated test database.
require("dotenv").config();
process.env.NODE_ENV = "test";
process.env.TEST_DB_NAME = process.env.TEST_DB_NAME || "expense_tracker_test";

if (process.env.TEST_DB_NAME === process.env.DB_NAME) {
  throw new Error(
    "TEST_DB_NAME must not be the same as DB_NAME. Configure a separate test database."
  );
}

process.env.DB_HOST = process.env.TEST_DB_HOST || "127.0.0.1";
process.env.DB_PORT = process.env.TEST_DB_PORT || "3306";
process.env.DB_NAME = process.env.TEST_DB_NAME;
process.env.DB_USER = process.env.TEST_DB_USER || "expense_test";
process.env.DB_PASSWORD = process.env.TEST_DB_PASSWORD || "";
process.env.JWT_SECRET =
  process.env.TEST_JWT_SECRET ||
  "test_only_jwt_secret_at_least_32_characters_long";
process.env.JWT_EXPIRES_IN = "1h";
process.env.AUTH_RATE_LIMIT_MAX = "10000";
process.env.CASHFREE_ENVIRONMENT = "SANDBOX";
process.env.CASHFREE_CLIENT_ID = "test_cashfree_client_id";
process.env.CASHFREE_CLIENT_SECRET = "test_cashfree_client_secret";
process.env.CASHFREE_CUSTOMER_PHONE = "9999999999";
process.env.PREMIUM_PRICE = "499.00";
process.env.PREMIUM_CURRENCY = "INR";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const mysql = require("mysql2/promise");

const app = require("../app");
const {
  sequelize,
  initializeDatabase,
  migrateExistingSchema,
} = require("../config/database");
const User = require("../models/user");

const TEST_DB_NAME = process.env.DB_NAME;
const baseUrl = { value: "" };
const runId = Date.now();
let server;
let emailCounter = 0;

async function ensureTestDatabase() {
  if (!/^[A-Za-z0-9_]+$/.test(TEST_DB_NAME)) {
    throw new Error(
      "TEST_DB_NAME may only contain letters, numbers and underscores."
    );
  }

  const connectionOptions = {
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    allowPublicKeyRetrieval: true,
  };

  try {
    const existing = await mysql.createConnection({
      ...connectionOptions,
      database: TEST_DB_NAME,
    });
    await existing.query("SELECT 1");
    await existing.end();
    return;
  } catch (error) {
    if (error.code !== "ER_BAD_DB_ERROR") throw error;
  }

  const admin = await mysql.createConnection(connectionOptions);
  try {
    await admin.query(
      `CREATE DATABASE IF NOT EXISTS \`${TEST_DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
  } finally {
    await admin.end();
  }
}

function createCookieJar() {
  const cookies = new Map();

  return {
    async fetchWithCookies(url, options = {}) {
      const cookieHeader = [...cookies.entries()]
        .map(([name, value]) => `${name}=${value}`)
        .join("; ");
      const headers = { ...(options.headers || {}) };

      if (!headers.Cookie && cookieHeader) {
        headers.Cookie = cookieHeader;
      }

      const response = await fetch(url, { ...options, headers });
      const setCookieHeaders =
        typeof response.headers.getSetCookie === "function"
          ? response.headers.getSetCookie()
          : [];

      for (const cookieHeaderValue of setCookieHeaders) {
        const pair = cookieHeaderValue.split(";")[0];
        const index = pair.indexOf("=");
        if (index > 0) {
          cookies.set(pair.slice(0, index), pair.slice(index + 1));
        }
      }

      return response;
    },
  };
}

function makeEmail(prefix) {
  emailCounter += 1;
  return `${prefix}.${runId}.${emailCounter}@example.com`;
}

async function createLoggedInUser(prefix) {
  const jar = createCookieJar();
  const email = makeEmail(prefix);
  const password = "LeaderboardTotals!2026";
  const name = `Totals ${prefix}`;

  const signupResponse = await jar.fetchWithCookies(
    `${baseUrl.value}/user/signup`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, email, password }),
    }
  );
  assert.equal(signupResponse.status, 201);

  const loginResponse = await jar.fetchWithCookies(
    `${baseUrl.value}/user/login`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    }
  );
  assert.equal(loginResponse.status, 200);

  const meResponse = await jar.fetchWithCookies(`${baseUrl.value}/api/me`);
  assert.equal(meResponse.status, 200);
  const me = await meResponse.json();

  return { jar, user: me.user, email, password };
}

async function getCsrfToken(jar) {
  const response = await jar.fetchWithCookies(
    `${baseUrl.value}/api/csrf-token`
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(body.csrfToken);
  return body.csrfToken;
}

async function addExpense(jar, body, csrfToken) {
  const token = csrfToken || (await getCsrfToken(jar));
  return jar.fetchWithCookies(`${baseUrl.value}/expense/add-expense`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-CSRF-Token": token,
    },
    body: JSON.stringify(body),
  });
}

async function deleteExpense(jar, id) {
  const csrfToken = await getCsrfToken(jar);
  return jar.fetchWithCookies(
    `${baseUrl.value}/expense/delete-expense/${id}`,
    { method: "DELETE", headers: { "X-CSRF-Token": csrfToken } }
  );
}

async function putExpense(jar, id, body) {
  const csrfToken = await getCsrfToken(jar);
  return jar.fetchWithCookies(
    `${baseUrl.value}/expense/update-expense/${id}`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify(body),
    }
  );
}

async function patchExpense(jar, id, body) {
  const csrfToken = await getCsrfToken(jar);
  return jar.fetchWithCookies(
    `${baseUrl.value}/expense/update-expense/${id}`,
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify(body),
    }
  );
}

async function getStoredTotal(userId) {
  const rows = await sequelize.query(
    `SELECT CAST(total_expense AS CHAR) AS total
       FROM users
      WHERE id = :userId`,
    {
      replacements: { userId },
      type: sequelize.QueryTypes.SELECT,
    }
  );
  return rows.length ? rows[0].total : null;
}

async function getActualExpenseTotal(userId) {
  const rows = await sequelize.query(
    `SELECT CAST(COALESCE(SUM(amount), 0) AS CHAR) AS total
       FROM expenses
      WHERE user_id = :userId`,
    {
      replacements: { userId },
      type: sequelize.QueryTypes.SELECT,
    }
  );
  return rows[0].total;
}

async function getStoredAmount(expenseId) {
  const rows = await sequelize.query(
    `SELECT CAST(amount AS CHAR) AS amount
       FROM expenses
      WHERE id = :expenseId`,
    {
      replacements: { expenseId },
      type: sequelize.QueryTypes.SELECT,
    }
  );
  return rows.length ? rows[0].amount : null;
}

before(async () => {
  await ensureTestDatabase();
  await initializeDatabase();
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl.value = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
  await sequelize.close();
});

test("migration backfills totalExpense from existing expenses without losing premium state", async () => {
  const { jar, user } = await createLoggedInUser("migration");

  assert.equal(
    (
      await addExpense(jar, {
        amount: "12.34",
        description: "Backfill expense one",
        category: "Food",
      })
    ).status,
    201
  );
  assert.equal(
    (
      await addExpense(jar, {
        amount: "7.66",
        description: "Backfill expense two",
        category: "Travel",
      })
    ).status,
    201
  );

  await User.update(
    { isPremium: true, premiumActivatedAt: new Date() },
    { where: { id: user.id } }
  );

  // Simulate a database created before the totalExpense migration.
  await sequelize.query("ALTER TABLE users DROP COLUMN total_expense");

  await migrateExistingSchema();

  assert.equal(await getStoredTotal(user.id), "20.00");
  assert.equal(await getActualExpenseTotal(user.id), "20.00");

  const migrated = await User.findByPk(user.id);
  assert.equal(migrated.isPremium, true);
  assert.ok(migrated.premiumActivatedAt instanceof Date);
  assert.equal(Number(migrated.totalExpense), 20);

  const indexes = await sequelize.getQueryInterface().showIndex("users");
  assert.ok(
    indexes.some((index) => index.name === "users_total_expense_idx"),
    "leaderboard sorting index must be restored by the migration"
  );
});

test("concurrent expense additions increment totalExpense exactly once each", async () => {
  const { jar, user } = await createLoggedInUser("concurrent");
  const csrfToken = await getCsrfToken(jar);

  const amounts = ["1.11", "2.22", "3.33", "4.44", "5.55", "6.66"];
  const responses = await Promise.all(
    amounts.map((amount, index) =>
      addExpense(
        jar,
        {
          amount,
          description: `Concurrent expense ${index + 1}`,
          category: "Food",
        },
        csrfToken
      )
    )
  );

  for (const response of responses) {
    assert.equal(response.status, 201);
  }

  assert.equal(await getStoredTotal(user.id), "23.31");
  assert.equal(await getActualExpenseTotal(user.id), "23.31");
});

test("deleting an expense decrements totalExpense once and blocked duplicates do not deduct again", async () => {
  const { jar, user } = await createLoggedInUser("delete");

  const first = await addExpense(jar, {
    amount: "10.25",
    description: "Delete me",
    category: "Shopping",
  });
  assert.equal(first.status, 201);
  const firstId = (await first.json()).expense.id;

  assert.equal(
    (
      await addExpense(jar, {
        amount: "4.75",
        description: "Keep me",
        category: "Utilities",
      })
    ).status,
    201
  );

  assert.equal(await getStoredTotal(user.id), "15.00");

  const deleted = await deleteExpense(jar, firstId);
  assert.equal(deleted.status, 200);
  assert.equal(await getStoredTotal(user.id), "4.75");
  assert.equal(await getActualExpenseTotal(user.id), "4.75");

  // A duplicate request must not decrement the total a second time.
  const duplicate = await deleteExpense(jar, firstId);
  assert.equal(duplicate.status, 404);
  assert.equal(await getStoredTotal(user.id), "4.75");
});

test("PUT and PATCH adjust totalExpense by the exact difference, enforce ownership and roll back on failure", async () => {
  const owner = await createLoggedInUser("put-owner");
  const other = await createLoggedInUser("put-other");

  const created = await addExpense(owner.jar, {
    amount: "20.00",
    description: "Editable expense",
    category: "Food",
  });
  assert.equal(created.status, 201);
  const expenseId = (await created.json()).expense.id;
  assert.equal(await getStoredTotal(owner.user.id), "20.00");

  // PUT changes the amount: total moves by the exact difference.
  const put = await putExpense(owner.jar, expenseId, {
    amount: "35.50",
    description: "PUT updated",
    category: "Travel",
  });
  assert.equal(put.status, 200);
  assert.equal(await getStoredTotal(owner.user.id), "35.50");

  // PATCH only description/category: total must not move.
  const descriptionPatch = await patchExpense(owner.jar, expenseId, {
    description: "PATCH description only",
    category: "Shopping",
  });
  assert.equal(descriptionPatch.status, 200);
  assert.equal(await getStoredTotal(owner.user.id), "35.50");

  // PATCH changes the amount: total moves by the exact difference.
  const amountPatch = await patchExpense(owner.jar, expenseId, {
    amount: "10.25",
  });
  assert.equal(amountPatch.status, 200);
  assert.equal(await getStoredTotal(owner.user.id), "10.25");

  // Another user's PUT must not find or mutate the expense.
  const forbidden = await putExpense(other.jar, expenseId, {
    amount: "1.00",
    description: "Should not apply",
    category: "Other",
  });
  assert.equal(forbidden.status, 404);
  assert.equal(await getStoredTotal(owner.user.id), "10.25");
  assert.equal(await getStoredAmount(expenseId), "10.25");

  // Force a real database failure inside the transaction: the total column
  // overflows when the difference is applied. The expense update must roll back.
  await sequelize.query(
    "UPDATE users SET total_expense = 9999999999999999.99 WHERE id = :userId",
    { replacements: { userId: owner.user.id } }
  );

  const failed = await putExpense(owner.jar, expenseId, {
    amount: "20.00",
    description: "Overflow should roll back",
    category: "Food",
  });
  assert.equal(failed.status, 500);

  assert.equal(await getStoredAmount(expenseId), "10.25");
  assert.equal(await getStoredTotal(owner.user.id), "9999999999999999.99");
});

test("leaderboard ranks by stored totalExpense using one users-table query with no JOIN, SUM or GROUP BY", async () => {
  const first = await createLoggedInUser("rank-first");
  const second = await createLoggedInUser("rank-second");
  const third = await createLoggedInUser("rank-third");

  for (const [account, amount] of [
    [first, "300.00"],
    [third, "300.00"],
    [second, "500.00"],
  ]) {
    assert.equal(
      (
        await addExpense(account.jar, {
          amount,
          description: `Ranking expense for ${account.user.id}`,
          category: "Food",
        })
      ).status,
      201
    );
  }

  await User.update(
    { isPremium: true, premiumActivatedAt: new Date() },
    { where: { id: first.user.id } }
  );

  const queries = [];
  const originalLogging = sequelize.options.logging;
  sequelize.options.logging = (sql) => queries.push(sql);

  let body;
  try {
    const response = await first.jar.fetchWithCookies(
      `${baseUrl.value}/api/premium/leaderboard`
    );
    assert.equal(response.status, 200);
    body = await response.json();
  } finally {
    sequelize.options.logging = originalLogging;
  }

  const leaderboardQueries = queries.filter((sql) =>
    /order\s+by[\s\S]*total_expense[\s\S]*desc/i.test(sql)
  );

  assert.equal(
    leaderboardQueries.length,
    1,
    "leaderboard must run exactly one users-table query"
  );

  const leaderboardSql = leaderboardQueries[0];
  assert.match(leaderboardSql, /from\s+`users`/i);
  assert.match(leaderboardSql, /`total_expense`/i);
  assert.doesNotMatch(leaderboardSql, /\bjoin\b/i);
  assert.doesNotMatch(leaderboardSql, /\bsum\s*\(/i);
  assert.doesNotMatch(leaderboardSql, /\bgroup\s+by\b/i);
  assert.doesNotMatch(leaderboardSql, /`email`|`password`/i);

  for (let index = 0; index < body.leaderboard.length - 1; index += 1) {
    assert.ok(
      body.leaderboard[index].totalAmount >=
        body.leaderboard[index + 1].totalAmount,
      "leaderboard must be sorted by totalAmount descending"
    );
  }

  const byUserId = new Map(
    body.leaderboard.map((entry) => [entry.userId, entry])
  );

  assert.equal(byUserId.get(first.user.id).totalAmount, 300);
  assert.equal(byUserId.get(second.user.id).totalAmount, 500);
  assert.equal(byUserId.get(third.user.id).totalAmount, 300);

  assert.ok(
    byUserId.get(second.user.id).rank < byUserId.get(first.user.id).rank
  );
  // Equal totals fall back to ascending id, and `first` was created first.
  assert.ok(
    byUserId.get(first.user.id).rank < byUserId.get(third.user.id).rank
  );

  for (const entry of body.leaderboard) {
    assert.deepEqual(Object.keys(entry).sort(), [
      "name",
      "rank",
      "totalAmount",
      "userId",
    ]);
  }
});
