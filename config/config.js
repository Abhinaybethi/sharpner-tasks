"use strict";

// sequelize-cli configuration.
//
// Every connection setting comes from the environment (the same `.env` file
// the application uses), so no database credential is ever stored in the
// repository. The `test` environment points at the isolated QA database and is
// only used by the focused migration tests.

require("dotenv").config();

const base = {
  dialect: "mysql",
  host: process.env.DB_HOST || "localhost",
  port: Number(process.env.DB_PORT || 3306),
  username: process.env.DB_USER || "",
  password: process.env.DB_PASSWORD || "",
  logging: false,
  dialectOptions: {
      ...(process.env.DB_SSL_CA ? {
        ssl: {
          ca: require("fs").readFileSync(process.env.DB_SSL_CA),
          rejectUnauthorized: true,
          verifyIdentity: true,
        },
      } : {}),
    authPlugins: "caching_sha2_password",
    allowPublicKeyRetrieval: true,
  },
  define: { underscored: true },
};

// The isolated QA database is only ever used for tests. It is validated when
// it is actually selected, so a rollback can never be aimed at the
// application database by accident.
function testConfig() {
  const database = process.env.TEST_DB_NAME;

  if (!database) {
    throw new Error("TEST_DB_NAME must be configured for the test environment.");
  }
  if (database === process.env.DB_NAME) {
    throw new Error("TEST_DB_NAME must not be the same as DB_NAME.");
  }

  return {
    ...base,
    host: process.env.TEST_DB_HOST || base.host,
    port: Number(process.env.TEST_DB_PORT || base.port),
    username: process.env.TEST_DB_USER || base.username,
    password: process.env.TEST_DB_PASSWORD || base.password,
    database,
  };
}

module.exports = {
  development: {
    ...base,
    database: process.env.DB_NAME || "expense_tracker",
  },
  get test() {
    return testConfig();
  },
  production: {
    ...base,
    database: process.env.DB_NAME || "expense_tracker",
  },
};
