"use strict";

// Runs exactly five focused scenarios against an isolated local test database.
// The CI job must never connect to the production RDS instance.

const path = require("node:path");
const { spawnSync } = require("node:child_process");

const repoRoot = path.resolve(__dirname, "..", "..");
const localHosts = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function fail(message) {
  console.error(`Focused test safety check failed: ${message}`);
  process.exit(1);
}

// Local convenience only. In Jenkins the variables come from the
// expense-tracker-test-db credential. dotenv never overrides existing values.
try {
  require("dotenv").config({ path: path.join(repoRoot, ".env"), quiet: true });
} catch (error) {
  if (error.code !== "MODULE_NOT_FOUND") throw error;
}

const testDbHost = (process.env.TEST_DB_HOST || "127.0.0.1").trim();
const testDbPort = (process.env.TEST_DB_PORT || "3306").trim();
const testDbName = (process.env.TEST_DB_NAME || "").trim();
const testDbUser = (process.env.TEST_DB_USER || "").trim();
const testDbPassword = process.env.TEST_DB_PASSWORD;

if (!localHosts.has(testDbHost)) {
  fail(
    `TEST_DB_HOST must be local (${[...localHosts].join(", ")}), received "${testDbHost}". ` +
      "Tests must never run against production RDS."
  );
}

if (!testDbName) {
  fail("TEST_DB_NAME must name an isolated local test database.");
}

if (!/^[A-Za-z0-9_]+$/.test(testDbName)) {
  fail("TEST_DB_NAME may only contain letters, numbers and underscores.");
}

if (!testDbName.endsWith("_test")) {
  fail("TEST_DB_NAME must end with '_test' so an application database cannot be used by mistake.");
}

if (process.env.DB_NAME && testDbName === process.env.DB_NAME) {
  fail("TEST_DB_NAME must not equal DB_NAME.");
}

if (!testDbUser) {
  fail(
    "TEST_DB_USER is missing. Bind the Jenkins credential 'expense-tracker-test-db' " +
      "or set TEST_DB_USER locally."
  );
}

if (testDbPassword === undefined || testDbPassword === "") {
  fail(
    "TEST_DB_PASSWORD is missing. Bind the Jenkins credential 'expense-tracker-test-db' " +
      "or set TEST_DB_PASSWORD locally."
  );
}

const childEnv = {
  ...process.env,
  CI: "true",
  NODE_ENV: "test",

  // The application and sequelize-cli both read DB_*.
  // Keep the real application database name so the report test's
  // "TEST_DB_NAME must differ from DB_NAME" guard remains meaningful. The test
  // rewrites DB_NAME to TEST_DB_NAME before it loads the database module.
  DB_HOST: testDbHost,
  DB_PORT: testDbPort,
  DB_NAME: process.env.DB_NAME || "expense_tracker",
  DB_USER: testDbUser,
  DB_PASSWORD: testDbPassword,

  // Force the local test database to use plain TCP. An empty value also stops
  // dotenv inside the child process from re-enabling production RDS TLS.
  DB_SSL_CA: "",

  TEST_DB_HOST: testDbHost,
  TEST_DB_PORT: testDbPort,
  TEST_DB_NAME: testDbName,
  TEST_DB_USER: testDbUser,
  TEST_DB_PASSWORD: testDbPassword,

  JWT_SECRET:
    process.env.TEST_JWT_SECRET ||
    "test_only_jwt_secret_at_least_32_characters_long",
  JWT_EXPIRES_IN: "1h",

  AI_ENABLED: "false",
  AI_WARMUP_ON_START: "false",
  CASHFREE_ENVIRONMENT: "SANDBOX",
  CASHFREE_CLIENT_ID:
    process.env.TEST_CASHFREE_CLIENT_ID || "test_cashfree_client_id",
  CASHFREE_CLIENT_SECRET:
    process.env.TEST_CASHFREE_CLIENT_SECRET || "test_cashfree_client_secret",
  CASHFREE_CUSTOMER_PHONE: "9999999999",
  PREMIUM_PRICE: "499.00",
  PREMIUM_CURRENCY: "INR",
  AUTH_RATE_LIMIT_MAX: "10000",
  AI_RATE_LIMIT_MAX: "10000",
  REPORT_RATE_LIMIT_MAX: "10000",

  // The S3 round-trip test is opt-in and never part of CI.
  RUN_REAL_S3_TEST: "0",
};

const scenarios = [
  {
    name: "login validation",
    file: "tests/login.test.js",
    pattern: "^login validates email and password length$",
    testCount: 1,
  },
  {
    name: "signup validation",
    file: "tests/validation.test.js",
    pattern: "^empty fields produce specific required messages$",
    testCount: 1,
  },
  {
    name: "Cashfree sandbox configuration",
    file: "tests/payment-unit.test.js",
    pattern:
      "^payment configuration is sandbox-only and public output excludes secrets$",
    testCount: 1,
  },
  {
    name: "premium report Test 1 and Test 4",
    file: "tests/report-generation-focused.test.js",
    pattern: "^Test (1|4):",
    testCount: 2,
  },
];

console.log("Focused CI test configuration:");
console.log(`  database: ${testDbName} on ${testDbHost}:${testDbPort}`);
console.log(`  user:     ${testDbUser}`);
console.log(`  scenarios: ${scenarios.reduce((sum, item) => sum + item.testCount, 0)} test cases`);
console.log("");

let executed = 0;

for (const scenario of scenarios) {
  console.log(`==> ${scenario.name} (${scenario.file})`);
  const result = spawnSync(
    process.execPath,
    [
      "--test",
      "--test-concurrency=1",
      "--test-reporter=spec",
      "--test-name-pattern",
      scenario.pattern,
      scenario.file,
    ],
    {
      cwd: repoRoot,
      env: childEnv,
      stdio: "inherit",
      shell: false,
    }
  );

  if (result.error) {
    console.error(`Failed to start ${scenario.file}: ${result.error.message}`);
    process.exit(1);
  }

  if (result.status !== 0) {
    console.error(
      `Focused scenario failed: ${scenario.name} (exit ${result.status}). ` +
        "No deployment should run after a test failure."
    );
    process.exit(result.status || 1);
  }

  executed += scenario.testCount;
}

if (executed !== 5) {
  console.error(`Expected 5 focused test cases but executed ${executed}.`);
  process.exit(1);
}

console.log("");
console.log(
  "Focused CI passed: 5 test cases. The production database was not used."
);
