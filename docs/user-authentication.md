# User Authentication and Expense Ownership

This document explains the security model used by the Expense Tracker. It is
written for a beginner preparing for an interview.

## 1. Why do we not directly send `userId` from the frontend to the backend?

The browser is controlled by the user. Anything sent from the frontend can be
changed with browser dev tools, a proxy, curl, or a custom script.

If the frontend sent `userId`, a malicious user could change:

```json
{ "amount": "250.00", "description": "Lunch", "category": "Food", "userId": 2 }
```

to another user's ID and create an expense under that account. The same problem
would let someone read or delete another user's expenses.

The backend must therefore treat every request body, query string, and custom
header as untrusted input. In this project, the server ignores a `userId` in
the request body and gets ownership only from the verified JWT:

```js
const { amount, description, category } = request.body || {};
const userId = request.user.id; // set by authenticate.js from the JWT
```

This prevents impersonation and unauthorized access. The frontend never sends
`userId` at all. See `controllers/expense.js` and `public/js/expense.js`.

## 2. What did we do to generate the token?

1. The user submits an email and password to `POST /user/login`.
2. The server looks up the user by normalized email.
3. `bcrypt.compare()` checks the submitted password against the stored bcrypt
   hash. The plaintext password is never stored.
4. Only after the password matches, `jwt.sign()` creates a token:

```js
const token = jwt.sign(
  { userId: user.id }, // payload: no password, hash, or email
  process.env.JWT_SECRET, // secret from .env
  { expiresIn: process.env.JWT_EXPIRES_IN, algorithm: "HS256" }
);
```

5. The payload contains only the database ID. It does not contain a password,
   password hash, or other sensitive data.
6. The secret is never hardcoded. `config/auth.js` rejects missing, short, or
   placeholder secrets before the server starts.
7. The token is placed in an `HttpOnly`, `SameSite=Lax` cookie. In production
   the cookie is also `Secure` and therefore HTTPS-only.
8. A separate random CSRF token is stored in a readable cookie so the frontend
   can copy it into the `X-CSRF-Token` header. `POST /api/csrf-token` returns
   the same value that it stores in the cookie.
9. The JWT expires. An expired token is rejected by the authentication
   middleware.

## 3. How do we actually use the token sent by the frontend in the backend?

The browser sends the `HttpOnly` cookie automatically with same-origin requests.
JavaScript cannot read the JWT, which reduces the impact of an XSS bug.

The reusable middleware in `middleware/authenticate.js`:

1. Reads `request.cookies.token`.
2. Rejects a missing token with HTTP 401.
3. Calls `jwt.verify()` with the secret and `algorithms: ["HS256"]`.
   `jwt.verify()` checks both the signature and expiration. We never use
   `jwt.decode()` for authentication because it does not verify anything.
4. Reads `userId` from the verified payload.
5. Loads that user from MySQL. A token for a deleted or nonexistent user is
   rejected with HTTP 401.
6. Attaches the user to `request.user`.
7. Calls `next()` only after all checks pass.

Every expense route uses this middleware:

```js
router.use(authenticate);
```

The controllers then enforce ownership in the SQL query itself:

```js
await Expense.findAll({ where: { userId: request.user.id } });

await Expense.destroy({
  where: { id: expenseId, userId: request.user.id },
});
```

This means a forged ID in the URL or body cannot change the owner used by the
database query.

## Authentication vs authorization

- **Authentication** answers: "Who are you?" Login, bcrypt verification, and JWT
  verification in `authenticate.js` are authentication.
- **Authorization** answers: "Are you allowed to do this?" Filtering expenses by
  `request.user.id` and requiring both expense ID and user ID for deletion are
  authorization.

A user can be authenticated but still not authorized to read another user's
rows.

## Sequelize one-to-many relationships

One user can have many expenses. Each expense belongs to exactly one user.
`models/expense.js` declares:

```js
User.hasMany(Expense, {
  foreignKey: { name: "userId", allowNull: false },
  as: "expenses",
});

Expense.belongsTo(User, {
  foreignKey: { name: "userId", allowNull: false },
  as: "user",
});
```

`hasMany` adds the "many" side. `belongsTo` adds the "one" side. The foreign key
is `userId`, stored as `user_id` because Sequelize uses underscored column names
in this project.

## Primary keys and foreign keys

- A **primary key** uniquely identifies a row. `users.id` and `expenses.id` are
  auto-increment integer primary keys.
- A **foreign key** points to a primary key in another table.
  `expenses.user_id` references `users.id`.
- The foreign key is `NOT NULL`, so an expense cannot be saved without an owner.
- `ON DELETE CASCADE` removes a user's expenses if the user row is deleted.
- There is an index on `expenses.user_id` so "get my expenses" queries are fast.

`sequelize.sync()` is used without `force`. It creates missing tables but does
not drop or recreate existing ones. Real data is never destroyed by the app.
The test suite uses a separate database, `expense_tracker_test`.

## CRUD operations

- **Create:** `POST /expense/add-expense`
- **Read:** `GET /expense/get-expenses`
- **Update:** not implemented in this assignment
- **Delete:** `DELETE /expense/delete-expense/:id`

## REST API methods

- `POST` creates something (signup, login, add expense).
- `GET` reads something (dashboard, current user, expenses).
- `DELETE` removes something (expense, cookies on logout).

REST uses the HTTP method plus the URL to describe the operation. The response
status code describes the result, for example `201` created, `400` validation
error, `401` not authenticated, `403` CSRF failure, `404` not found, and `409`
duplicate email.

## Why DECIMAL is preferred for money

`FLOAT` and `DOUBLE` store approximations in binary. Some decimal values cannot
be represented exactly, so repeated arithmetic can produce values such as
`0.30000000000000004`.

`DECIMAL(12,2)` stores an exact decimal with two places. The database schema uses
`DECIMAL(12,2)`, and the frontend calculates totals in integer paise:

```js
const totalPaise = expenses.reduce(
  (sum, expense) => sum + Math.round(Number(expense.amount) * 100),
  0
);
```

## Why expenses must be associated with `userId`

Without an owner, the application cannot tell whose expense a row is. Any user
could read or delete any row. The `user_id` foreign key gives every expense a
single owner and allows the backend to filter at the database level.

## How data persists after refreshing the browser

MySQL is the source of truth. The table is not the database. When the dashboard
loads or the page is refreshed, `public/js/expense.js` calls
`GET /expense/get-expenses`. The backend reads the cookie, verifies the JWT,
queries MySQL for rows with the authenticated `user_id`, and returns JSON. The
frontend then rebuilds the table.

`localStorage` is not used as the expense database.

## Why frontend authentication alone is insecure

Hiding the dashboard with CSS or JavaScript does not protect the data. A user
can call the API directly, edit JavaScript, or disable the browser checks.
Therefore:

- the protected HTML lives outside the public static directory;
- `/expense/dashboard` checks authentication on the server;
- every expense API checks authentication independently;
- every query filters by the user ID from the verified JWT.

The frontend is for usability. The backend is the security boundary.

## How cross-user data access is prevented

1. The JWT is signed and verified; the user cannot edit `userId` without
   invalidating the signature.
2. The middleware loads the real user from MySQL.
3. Reads use `where: { userId: request.user.id }`.
4. Deletes use `where: { id: expenseId, userId: request.user.id }`.
5. Cross-user deletes return the same `404 Expense not found.` as a missing
   expense, so the API does not reveal whether another user's row exists.

## JWT structure

A JWT has three base64url parts separated by dots:

```text
header.payload.signature
```

- **Header** describes the algorithm, for example `HS256`.
- **Payload** contains claims, here `{ userId, iat, exp }`.
- **Signature** is created from the header, payload, and secret.

The payload is encoded, not encrypted. Anyone holding the token can read it.
That is why it contains only a user ID and standard timestamps.

## JWT signing vs encryption

- **Signing** proves the token was created by someone who knows the secret and
  that it was not modified. It does not hide the contents.
- **Encryption** would hide the contents, but this project does not encrypt the
  JWT. Sensitive data should not be put in the payload in the first place.

`HS256` is a symmetric algorithm: the same secret signs and verifies. The secret
must stay on the server in `.env` and must never be committed to Git.

## Why JWT payloads should not contain sensitive information

The payload is readable by anyone who obtains the token. Storing a password,
password hash, email, payment data, or internal notes there would leak that
information. This project stores only the numeric user ID.

## Why deleting an expense requires both expense ID and user ID

If the server used only the expense ID, any authenticated user could delete any
row by guessing IDs. This is an insecure direct object reference. The query:

```js
Expense.destroy({ where: { id: expenseId, userId: request.user.id } });
```

makes ownership part of the delete condition. If either part does not match, the
deleted count is zero and the API returns 404.

## Insecure Direct Object Reference (IDOR)

IDOR happens when an application exposes an internal object identifier and does
not check whether the current user may access that object. For example,
`DELETE /expense/delete-expense/42` is dangerous if the server does not verify
that expense 42 belongs to the logged-in user.

This project prevents IDOR by scoping every read and delete query to
`request.user.id`.

## Broken Object Level Authorization (BOLA)

BOLA is the API version of the same problem: the API authenticates the caller but
fails to check object-level permission. The multi-user tests create User A and
User B and verify that neither can read or delete the other's expenses, even
when they know the real IDs.

## CSRF in this project

Because the JWT is sent automatically as a cookie, another site could try to
make the browser send a state-changing request. The CSRF middleware requires:

- a `csrf_token` cookie; and
- the matching `X-CSRF-Token` header.

An attacker's site cannot read the token or set the custom header for our
origin. `POST /expense/add-expense` and
`DELETE /expense/delete-expense/:id` both use this check. Login also issues a
fresh CSRF token, and `/api/csrf-token` rotates the cookie and returns the same
value.

## Videos

The task supplied YouTube links, but the text fetched from those pages contained
only titles and site metadata, not transcripts. The implementation therefore
follows the written requirements and the actual project code. No claim is made
that the videos were watched.
