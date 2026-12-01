"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const app = require("../app");

let server;
let baseUrl;

before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test("GET / serves the signup page", async () => {
  const response = await fetch(`${baseUrl}/`);
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/html/);
  assert.match(html, /<title>Sign Up \| Expense Tracker<\/title>/);
  assert.match(html, /id="signup-form"/);
  assert.match(html, /href="\/css\/signup\.css"/);
  assert.match(html, /src="\/js\/signup\.js" defer/);
});

test("GET /signup serves the same signup page", async () => {
  const response = await fetch(`${baseUrl}/signup`);
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(html, /id="signup-title"/);
  assert.match(html, /Create your account/);
});

test("CSS and JavaScript assets are served correctly", async () => {
  const cssResponse = await fetch(`${baseUrl}/css/signup.css`);
  const css = await cssResponse.text();

  assert.equal(cssResponse.status, 200);
  assert.match(cssResponse.headers.get("content-type"), /text\/css/);
  assert.ok(css.length > 0);

  const jsResponse = await fetch(`${baseUrl}/js/signup.js`);
  const javascript = await jsResponse.text();

  assert.equal(jsResponse.status, 200);
  assert.match(
    jsResponse.headers.get("content-type"),
    /javascript|ecmascript/i
  );
  assert.ok(javascript.length > 0);
});
