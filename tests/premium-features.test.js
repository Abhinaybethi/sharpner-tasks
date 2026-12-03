"use strict";

// Focused coverage for the persistent premium headline and premium leaderboard.
// This file always runs against the isolated test database.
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

// Deterministic Sandbox configuration. Provider calls are stubbed below.
process.env.CASHFREE_ENVIRONMENT = "SANDBOX";
process.env.CASHFREE_CLIENT_ID = "test_cashfree_client_id";
process.env.CASHFREE_CLIENT_SECRET = "test_cashfree_client_secret";
process.env.CASHFREE_CUSTOMER_PHONE = "9999999999";
process.env.PREMIUM_PRICE = "499.00";
process.env.PREMIUM_CURRENCY = "INR";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const mysql = require("mysql2/promise");

const app = require("../app");
const { sequelize, initializeDatabase } = require("../config/database");
const User = require("../models/user");
const cashfreeService = require("../services/cashfree");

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
  const password = "PremiumFeature!2026";
  const name = `Premium ${prefix}`;

  const signupResponse = await jar.fetchWithCookies(`${baseUrl.value}/user/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, email, password }),
  });
  assert.equal(signupResponse.status, 201);

  const loginResponse = await jar.fetchWithCookies(`${baseUrl.value}/user/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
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

async function addExpense(jar, body) {
  const csrfToken = await getCsrfToken(jar);
  return jar.fetchWithCookies(`${baseUrl.value}/expense/add-expense`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-CSRF-Token": csrfToken,
    },
    body: JSON.stringify(body),
  });
}

async function createPremiumOrder(jar) {
  const csrfToken = await getCsrfToken(jar);
  return jar.fetchWithCookies(`${baseUrl.value}/api/premium/orders`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-CSRF-Token": csrfToken,
    },
    body: JSON.stringify({}),
  });
}

async function verifyPremiumOrder(jar, orderId) {
  const csrfToken = await getCsrfToken(jar);
  return jar.fetchWithCookies(
    `${baseUrl.value}/api/premium/orders/${orderId}/verify`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({}),
    }
  );
}

async function withCashfreeStubs(stubs, callback) {
  const originals = {};

  for (const [name, implementation] of Object.entries(stubs)) {
    originals[name] = cashfreeService[name];
    cashfreeService[name] = implementation;
  }

  try {
    return await callback();
  } finally {
    for (const [name, implementation] of Object.entries(originals)) {
      cashfreeService[name] = implementation;
    }
  }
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

test("leaderboard requires authentication and an active premium membership", async () => {
  const unauthenticated = await fetch(
    `${baseUrl.value}/api/premium/leaderboard`
  );
  assert.equal(unauthenticated.status, 401);

  const { jar } = await createLoggedInUser("leaderboard-free");
  const response = await jar.fetchWithCookies(
    `${baseUrl.value}/api/premium/leaderboard`
  );
  assert.equal(response.status, 403);
  assert.equal(
    (await response.json()).message,
    "Premium membership required."
  );
});

test("a verified purchase activates premium and unlocks the leaderboard", async () => {
  const { jar, user } = await createLoggedInUser("premium-purchase");

  const created = await withCashfreeStubs(
    {
      createOrder: async () => ({
        cashfreeOrderId: `cf_order_${runId}`,
        paymentSessionId: `session_${runId}`,
        providerOrderStatus: "ACTIVE",
      }),
    },
    () => createPremiumOrder(jar)
  );

  assert.equal(created.status, 201);
  const createdBody = await created.json();
  assert.equal(createdBody.order.status, "PENDING");

  const verified = await withCashfreeStubs(
    {
      fetchPayments: async (merchantOrderId) => [
        {
          cf_payment_id: `cf_payment_${runId}`,
          order_id: merchantOrderId,
          payment_status: "SUCCESS",
          payment_amount: 499,
          payment_currency: "INR",
          payment_message: "Payment successful",
        },
      ],
    },
    () => verifyPremiumOrder(jar, createdBody.order.id)
  );

  assert.equal(verified.status, 200);
  const verifiedBody = await verified.json();
  assert.equal(verifiedBody.status, "SUCCESSFUL");
  assert.equal(verifiedBody.isPremium, true);

  const stored = await User.findByPk(user.id);
  assert.equal(stored.isPremium, true);
  assert.ok(stored.premiumActivatedAt instanceof Date);

  const statusResponse = await jar.fetchWithCookies(
    `${baseUrl.value}/api/premium/status`
  );
  assert.equal((await statusResponse.json()).isPremium, true);

  const meResponse = await jar.fetchWithCookies(`${baseUrl.value}/api/me`);
  assert.equal((await meResponse.json()).user.isPremium, true);

  const added = await addExpense(jar, {
    amount: "125.00",
    description: "Premium purchase verification expense",
    category: "Food",
  });
  assert.equal(added.status, 201);

  const leaderboardResponse = await jar.fetchWithCookies(
    `${baseUrl.value}/api/premium/leaderboard`
  );
  assert.equal(leaderboardResponse.status, 200);
  const leaderboardBody = await leaderboardResponse.json();
  assert.ok(
    leaderboardBody.leaderboard.some((entry) => entry.userId === user.id)
  );
});

test("leaderboard ranks users by total spending with safe fields", async () => {
  const first = await createLoggedInUser("rank-first");
  const second = await createLoggedInUser("rank-second");
  const third = await createLoggedInUser("rank-third");

  assert.equal(
    (
      await addExpense(first.jar, {
        amount: "100.00",
        description: "First small expense",
        category: "Food",
      })
    ).status,
    201
  );
  assert.equal(
    (
      await addExpense(first.jar, {
        amount: "50.00",
        description: "First extra expense",
        category: "Travel",
      })
    ).status,
    201
  );
  assert.equal(
    (
      await addExpense(second.jar, {
        amount: "200.00",
        description: "Second top expense",
        category: "Shopping",
      })
    ).status,
    201
  );
  assert.equal(
    (
      await addExpense(third.jar, {
        amount: "75.00",
        description: "Third expense",
        category: "Utilities",
      })
    ).status,
    201
  );

  await User.update(
    { isPremium: true, premiumActivatedAt: new Date() },
    { where: { id: first.user.id } }
  );

  const response = await first.jar.fetchWithCookies(
    `${baseUrl.value}/api/premium/leaderboard`
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(Array.isArray(body.leaderboard));

  const byUserId = new Map(
    body.leaderboard.map((entry) => [entry.userId, entry])
  );

  assert.ok(byUserId.has(first.user.id));
  assert.ok(byUserId.has(second.user.id));
  assert.ok(byUserId.has(third.user.id));

  assert.equal(byUserId.get(first.user.id).totalAmount, 150);
  assert.equal(byUserId.get(second.user.id).totalAmount, 200);
  assert.equal(byUserId.get(third.user.id).totalAmount, 75);

  assert.ok(
    byUserId.get(second.user.id).rank < byUserId.get(first.user.id).rank
  );
  assert.ok(
    byUserId.get(first.user.id).rank < byUserId.get(third.user.id).rank
  );

  body.leaderboard.forEach((entry, index) => {
    assert.equal(entry.rank, index + 1);
    assert.deepEqual(Object.keys(entry).sort(), [
      "name",
      "rank",
      "totalAmount",
      "userId",
    ]);
    assert.equal(typeof entry.name, "string");
    assert.equal(typeof entry.totalAmount, "number");
    assert.ok(!Object.hasOwn(entry, "email"));
    assert.ok(!Object.hasOwn(entry, "password"));
  });
});

test("leaderboard uses one grouped eager-loaded join instead of N+1 queries", async () => {
  const { jar, user } = await createLoggedInUser("leaderboard-join");

  await User.update(
    { isPremium: true, premiumActivatedAt: new Date() },
    { where: { id: user.id } }
  );

  const added = await addExpense(jar, {
    amount: "42.00",
    description: "Leaderboard join verification expense",
    category: "Food",
  });
  assert.equal(added.status, 201);

  const queries = [];
  const originalLogging = sequelize.options.logging;
  sequelize.options.logging = (sql) => queries.push(sql);

  try {
    const response = await jar.fetchWithCookies(
      `${baseUrl.value}/api/premium/leaderboard`
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.ok(body.leaderboard.some((entry) => entry.userId === user.id));
  } finally {
    sequelize.options.logging = originalLogging;
  }

  // Authentication uses one user lookup. The leaderboard itself must add only
  // one aggregate query, regardless of how many users or expenses exist.
  const expenseQueries = queries.filter((sql) =>
    /join\s+`expenses`/i.test(sql)
  );

  assert.equal(expenseQueries.length, 1);
  assert.match(expenseQueries[0], /sum\(`expenses`\.`amount`\)/i);
  assert.match(expenseQueries[0], /group by/i);
  assert.match(expenseQueries[0], /order by totalamount desc/i);
  assert.doesNotMatch(expenseQueries[0], /`email`|`password`/i);
});

test("premium state survives a fresh login and grants leaderboard access", async () => {
  const { user, email, password } = await createLoggedInUser(
    "premium-relogin"
  );

  await User.update(
    { isPremium: true, premiumActivatedAt: new Date() },
    { where: { id: user.id } }
  );

  const freshJar = createCookieJar();
  const loginResponse = await freshJar.fetchWithCookies(
    `${baseUrl.value}/user/login`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    }
  );
  assert.equal(loginResponse.status, 200);

  const meResponse = await freshJar.fetchWithCookies(
    `${baseUrl.value}/api/me`
  );
  assert.equal((await meResponse.json()).user.isPremium, true);

  const statusResponse = await freshJar.fetchWithCookies(
    `${baseUrl.value}/api/premium/status`
  );
  assert.equal((await statusResponse.json()).isPremium, true);

  const leaderboardResponse = await freshJar.fetchWithCookies(
    `${baseUrl.value}/api/premium/leaderboard`
  );
  assert.equal(leaderboardResponse.status, 200);
});

test("dashboard shows the persistent headline and premium-only leaderboard UI", () => {
  const html = fs.readFileSync(
    path.join(__dirname, "..", "views", "expense.html"),
    "utf8"
  );
  const script = fs.readFileSync(
    path.join(__dirname, "..", "public", "js", "expense.js"),
    "utf8"
  );

  assert.match(html, /id="premium-headline"[^>]*hidden/);
  assert.match(html, /You are a premium user now/);
  assert.match(html, /id="leaderboard-button"[^>]*hidden/);
  assert.match(html, /id="leaderboard-panel"[^>]*hidden/);
  assert.match(html, /id="leaderboard-body"/);
  assert.match(html, /<th>Rank<\/th>/);
  assert.match(html, /<th>User<\/th>/);
  assert.match(html, /<th>Total spent<\/th>/);

  assert.match(
    script,
    /PREMIUM_LEADERBOARD_ENDPOINT = "\/api\/premium\/leaderboard"/
  );
  assert.match(script, /setPremiumHeadline\(isPremium\)/);
  assert.match(
    script,
    /data\.user\.isPremium === true[\s\S]*setPremiumHeadline\(true\)/
  );
  assert.match(script, /await fetchCurrentUser\(\)/);
  assert.match(script, /await fetchPremiumStatus\(\)/);
  assert.match(script, /fetchLeaderboard\(\)/);
  assert.match(script, /is-current-user/);
  assert.match(script, /leaderboardButton\.addEventListener\("click", fetchLeaderboard\)/);
});
