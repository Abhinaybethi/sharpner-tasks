"use strict";

// Focused regression coverage for the Edit Expense workflow only.
// The test process always points at the isolated test database.
require("dotenv").config();
process.env.NODE_ENV = "test";
process.env.DB_HOST = process.env.TEST_DB_HOST || "127.0.0.1";
process.env.DB_PORT = process.env.TEST_DB_PORT || "3306";
process.env.DB_NAME = process.env.TEST_DB_NAME || "expense_tracker_test";
process.env.DB_USER = process.env.TEST_DB_USER || "expense_test";
process.env.DB_PASSWORD = process.env.TEST_DB_PASSWORD || "";
process.env.JWT_SECRET =
  process.env.TEST_JWT_SECRET ||
  "test_only_jwt_secret_at_least_32_characters_long";
process.env.JWT_EXPIRES_IN = "1h";
process.env.AUTH_RATE_LIMIT_MAX = "10000";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const mysql = require("mysql2/promise");

const app = require("../app");
const { sequelize, initializeDatabase } = require("../config/database");
const Expense = require("../models/expense");

const TEST_DB_NAME = process.env.DB_NAME;
const baseUrl = { value: "" };
let server;
let emailCounter = 0;
const runId = Date.now();

async function ensureTestDatabase() {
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
    async fetch(url, options = {}) {
      const cookieHeader = [...cookies.entries()]
        .map(([name, value]) => `${name}=${value}`)
        .join("; ");
      const headers = { ...(options.headers || {}) };
      if (!headers.Cookie && cookieHeader) headers.Cookie = cookieHeader;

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
  const password = "FocusedEdit!2026";

  const signupResponse = await jar.fetch(`${baseUrl.value}/user/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: `Edit ${prefix}`, email, password }),
  });
  assert.equal(signupResponse.status, 201);

  const loginResponse = await jar.fetch(`${baseUrl.value}/user/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(loginResponse.status, 200);

  return jar;
}

async function getCsrfToken(jar) {
  const response = await jar.fetch(`${baseUrl.value}/api/csrf-token`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(body.csrfToken);
  return body.csrfToken;
}

async function addExpense(jar, body) {
  const csrfToken = await getCsrfToken(jar);
  return jar.fetch(`${baseUrl.value}/expense/add-expense`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-CSRF-Token": csrfToken,
    },
    body: JSON.stringify(body),
  });
}

async function updateExpense(jar, id, method, body) {
  const csrfToken = await getCsrfToken(jar);
  return jar.fetch(`${baseUrl.value}/expense/update-expense/${id}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-CSRF-Token": csrfToken,
    },
    body: JSON.stringify(body),
  });
}

async function getExpenses(jar) {
  const response = await jar.fetch(`${baseUrl.value}/expense/get-expenses`);
  assert.equal(response.status, 200);
  return response.json();
}

function createFakeDom() {
  class FakeClassList {
    constructor() {
      this.values = new Set();
    }
    add(...names) {
      names.forEach((name) => this.values.add(name));
    }
    remove(...names) {
      names.forEach((name) => this.values.delete(name));
    }
    contains(name) {
      return this.values.has(name);
    }
    toggle(name, force) {
      const next = force === undefined ? !this.values.has(name) : Boolean(force);
      if (next) this.values.add(name);
      else this.values.delete(name);
      return next;
    }
  }

  function textNode(text) {
    return {
      nodeType: 3,
      children: [],
      textContent: String(text),
    };
  }

  class FakeElement {
    constructor(tagName) {
      this.tagName = String(tagName).toUpperCase();
      this.children = [];
      this.attributes = {};
      this.classList = new FakeClassList();
      this.dataset = {};
      this.listeners = {};
      this.hidden = false;
      this.disabled = false;
      this.value = "";
      this._textContent = "";
    }

    get textContent() {
      return (
        this._textContent +
        this.children.map((child) => child.textContent || "").join("")
      );
    }

    set textContent(value) {
      this._textContent = String(value);
      this.children = [];
    }

    append(...nodes) {
      nodes.forEach((node) => this.appendChild(node));
    }

    appendChild(node) {
      this.children.push(node);
      return node;
    }

    replaceChildren(...nodes) {
      this.children = nodes;
    }

    setAttribute(name, value) {
      this.attributes[name] = String(value);
    }

    getAttribute(name) {
      return this.attributes[name] ?? null;
    }

    addEventListener(type, handler) {
      if (!this.listeners[type]) this.listeners[type] = [];
      this.listeners[type].push(handler);
    }

    click() {
      (this.listeners.click || []).forEach((handler) => handler());
    }

    focus() {}

    scrollIntoView() {}

    reset() {
      const clear = (node) => {
        if (node.tagName === "INPUT" || node.tagName === "SELECT") {
          node.value = "";
        }
        node.children.forEach(clear);
      };
      clear(this);
    }
  }

  const elements = new Map();
  const document = {
    getElementById(id) {
      if (!elements.has(id)) {
        const tagName =
          id === "expense-form"
            ? "form"
            : id === "expense-table-body"
              ? "tbody"
              : "div";
        elements.set(id, new FakeElement(tagName));
      }
      return elements.get(id);
    },
    createElement(tagName) {
      return new FakeElement(tagName);
    },
    createTextNode(text) {
      return textNode(text);
    },
    addEventListener() {},
  };

  return { document, elements };
}

function loadExpenseFrontend() {
  const fake = createFakeDom();
  global.document = fake.document;
  delete require.cache[require.resolve("../public/js/expense")];
  const frontend = require("../public/js/expense");
  return { frontend, fake };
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

test("Test 1: Edit button is visible and opens the prepopulated form", () => {
  const { frontend, fake } = loadExpenseFrontend();
  const expense = {
    id: 101,
    amount: 250,
    description: "cafe",
    category: "Food",
    date: "2026-12-03T00:00:00.000Z",
  };

  frontend.renderExpenseTable([expense]);

  const tableBody = fake.document.getElementById("expense-table-body");
  const row = tableBody.children[0];
  const actionsCell = row.children[4];
  const actionButtons = actionsCell.children[0];
  const editButton = actionButtons.children[0];
  const deleteButton = actionButtons.children[1];

  assert.equal(editButton.className, "edit-button");
  assert.equal(editButton.textContent.trim(), "✎ Edit");
  assert.equal(editButton.getAttribute("aria-label"), "Edit cafe");
  assert.equal(deleteButton.className, "delete-button");
  assert.equal(
    fake.document.getElementById("expense-table-body").children.length,
    1
  );

  editButton.click();

  assert.equal(
    fake.document.getElementById("add-expense-title").textContent,
    "Edit expense"
  );
  assert.equal(fake.document.getElementById("expense-amount").value, 250);
  assert.equal(
    fake.document.getElementById("expense-description").value,
    "cafe"
  );
  assert.equal(fake.document.getElementById("expense-category").value, "Food");
  assert.equal(
    fake.document.getElementById("expense-submit-label").textContent,
    "Save Changes"
  );
  assert.equal(fake.document.getElementById("edit-cancel").hidden, false);

  const html = fs.readFileSync(
    path.join(__dirname, "..", "views", "expense.html"),
    "utf8"
  );
  assert.match(html, /<th>Actions<\/th>/);
});

test("Test 2: PUT updates every editable field without creating a duplicate", async () => {
  const jar = await createLoggedInUser("put-all");
  const created = await addExpense(jar, {
    amount: "250.00",
    description: "cafe",
    category: "Food",
  });
  assert.equal(created.status, 201);
  const createdBody = await created.json();

  const response = await updateExpense(jar, createdBody.expense.id, "PUT", {
    amount: "350.00",
    description: "Cafe with friends",
    category: "Travel",
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.expense.amount, 350);
  assert.equal(body.expense.description, "Cafe with friends");
  assert.equal(body.expense.category, "Travel");

  const refreshed = await getExpenses(jar);
  assert.equal(refreshed.expenses.length, 1);
  assert.equal(refreshed.expenses[0].amount, 350);
  assert.equal(refreshed.expenses[0].description, "Cafe with friends");
  assert.equal(refreshed.expenses[0].category, "Travel");
});

test("Test 3: PATCH updates one field and preserves the others", async () => {
  const jar = await createLoggedInUser("patch-one");
  const created = await addExpense(jar, {
    amount: "100.00",
    description: "Original description",
    category: "Shopping",
  });
  assert.equal(created.status, 201);
  const createdBody = await created.json();

  const response = await updateExpense(jar, createdBody.expense.id, "PATCH", {
    amount: "125.50",
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.expense.amount, 125.5);
  assert.equal(body.expense.description, "Original description");
  assert.equal(body.expense.category, "Shopping");

  const refreshed = await getExpenses(jar);
  const saved = refreshed.expenses.find(
    (expense) => expense.id === createdBody.expense.id
  );
  assert.equal(saved.amount, 125.5);
  assert.equal(saved.description, "Original description");
  assert.equal(saved.category, "Shopping");
});

test("Test 4: a user cannot edit another user's expense", async () => {
  const owner = await createLoggedInUser("owner");
  const otherUser = await createLoggedInUser("other");
  const created = await addExpense(owner, {
    amount: "90.00",
    description: "Owner only",
    category: "Utilities",
  });
  assert.equal(created.status, 201);
  const createdBody = await created.json();

  const putResponse = await updateExpense(
    otherUser,
    createdBody.expense.id,
    "PUT",
    {
      amount: "1.00",
      description: "Hijacked",
      category: "Other",
    }
  );
  assert.equal(putResponse.status, 404);

  const patchResponse = await updateExpense(
    otherUser,
    createdBody.expense.id,
    "PATCH",
    { amount: "2.00" }
  );
  assert.equal(patchResponse.status, 404);

  const ownerExpenses = await getExpenses(owner);
  const unchanged = ownerExpenses.expenses.find(
    (expense) => expense.id === createdBody.expense.id
  );
  assert.equal(unchanged.amount, 90);
  assert.equal(unchanged.description, "Owner only");
  assert.equal(unchanged.category, "Utilities");
});

test("Test 5: updated expense persists and the total is recalculated", async () => {
  const jar = await createLoggedInUser("persist");
  const first = await addExpense(jar, {
    amount: "250.00",
    description: "cafe",
    category: "Food",
  });
  const second = await addExpense(jar, {
    amount: "100.00",
    description: "Train",
    category: "Travel",
  });
  const firstBody = await first.json();
  assert.equal(second.status, 201);

  const updateResponse = await updateExpense(
    jar,
    firstBody.expense.id,
    "PUT",
    {
      amount: "350.00",
      description: "Cafe with friends",
      category: "Food",
    }
  );
  assert.equal(updateResponse.status, 200);

  // Simulate a page refresh: re-fetch through the API and read MySQL directly.
  const refreshed = await getExpenses(jar);
  assert.equal(refreshed.expenses.length, 2);
  const updated = refreshed.expenses.find(
    (expense) => expense.id === firstBody.expense.id
  );
  assert.equal(updated.amount, 350);
  assert.equal(updated.description, "Cafe with friends");

  const stored = await Expense.findByPk(firstBody.expense.id);
  assert.equal(Number(stored.amount), 350);
  assert.equal(stored.description, "Cafe with friends");

  // The server summary describes **all** expenses of the authenticated user,
  // never only the rows that happen to be on the current page.
  const dbTotal = await Expense.sum("amount", {
    where: { userId: stored.userId },
  });
  assert.equal(Number(refreshed.summary.totalAmount), Number(dbTotal));
  assert.equal(Number(refreshed.summary.expenseTotal), Number(dbTotal));
  assert.equal(refreshed.summary.expenseCount, 2);

  const { frontend, fake } = loadExpenseFrontend();

  // Rendering the table alone must not touch the dashboard totals: one page of
  // rows is not the whole dataset.
  frontend.renderExpenseTable(refreshed.expenses);
  assert.equal(fake.document.getElementById("total-amount").textContent, "");
  assert.equal(
    fake.document.getElementById("transaction-count").textContent,
    ""
  );

  // The server summary is what drives the displayed total and the count.
  frontend.renderSummary(refreshed.summary);
  assert.equal(
    fake.document.getElementById("total-amount").textContent,
    "₹450.00"
  );
  assert.equal(
    fake.document.getElementById("transaction-count").textContent,
    "2"
  );
});
