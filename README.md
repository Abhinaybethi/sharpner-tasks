# Expense Tracker — Authenticated Daily Expenses

A beginner-friendly Expense Tracker built with Node.js, Express, MySQL,
Sequelize, vanilla JavaScript, HTML5, and CSS3. Users can sign up, log in, add
daily expenses, view only their own expenses, and delete their own records.

This is an incremental Sharpener assignment. Authentication is JWT-based and
uses an `HttpOnly` cookie plus CSRF protection. Expense ownership is enforced in
the database queries, not in the browser.

## Project overview

- Signup form with client and server validation.
- Login with bcrypt password verification and a signed JWT.
- Protected expense dashboard served outside the public static directory.
- Add, list, and delete expenses through authenticated REST APIs.
- MySQL is the source of truth; refreshing the browser reloads expenses.
- Responsive dashboard for mobile, tablet, and desktop.
- Automated backend, multi-user security, and frontend source tests.

Detailed theory answers are in
[`docs/user-authentication.md`](docs/user-authentication.md).

## Technology stack

- Node.js 18+
- Express.js
- Sequelize ORM
- MySQL and `mysql2`
- bcryptjs for password hashing
- jsonwebtoken for JWT authentication
- dotenv for environment configuration
- express-rate-limit for login/signup rate limiting
- cookie-parser for cookie handling
- HTML5, CSS3, vanilla JavaScript, and the Fetch API
- Node's built-in test runner (`node:test`)

No frontend framework, Docker, MongoDB, AWS, or paid API is used.

## Folder structure

```text
expense-tracker/
├── config/
│   ├── auth.js
│   └── database.js
├── controllers/
│   ├── expense.js
│   └── user.js
├── docs/
│   └── user-authentication.md
├── middleware/
│   ├── authenticate.js
│   ├── csrf.js
│   └── rateLimiter.js
├── models/
│   ├── expense.js
│   └── user.js
├── routes/
│   ├── expense.js
│   └── user.js
├── views/
│   └── expense.html
├── public/
│   ├── signup.html
│   ├── login.html
│   ├── css/
│   │   ├── signup.css
│   │   ├── login.css
│   │   └── expense.css
│   └── js/
│       ├── signup.js
│       ├── login.js
│       └── expense.js
├── tests/
│   ├── app.test.js
│   ├── expense-frontend.test.js
│   ├── login.test.js
│   └── validation.test.js
├── .env.example
├── .gitignore
├── app.js
├── package.json
└── README.md
```

## Installation

```bash
cd expense-tracker
npm install
```

## MySQL setup

1. Start MySQL locally.
2. Create the development database:

```sql
CREATE DATABASE expense_tracker
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;
```

3. Make sure your MySQL user can create and use the test database
   `expense_tracker_test`. Tests create it if it does not exist.

The application uses `sequelize.sync()` without `force`. This creates missing
tables and indexes but does not drop or recreate existing tables. Never add
`force: true` when working with real data.

## Environment variables

Copy `.env.example` to `.env` and edit the values locally:

```bash
cp .env.example .env
```

```env
PORT=3000
DB_HOST=localhost
DB_PORT=3306
DB_NAME=expense_tracker
DB_USER=your_mysql_user
DB_PASSWORD=your_mysql_password
JWT_SECRET=replace_with_a_random_secret_at_least_32_characters
JWT_EXPIRES_IN=1h
```

- `.env` is ignored by Git and must never be committed.
- `JWT_SECRET` must be unique, at least 32 characters long, and must not be a
  placeholder. The server refuses to start otherwise.
- Generate a secret with Node.js if needed:

```bash
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
```

- `NODE_ENV=production` makes the auth cookies `Secure`; production must use
  HTTPS.
- Integration tests use `TEST_DB_NAME` (default: `expense_tracker_test`) and do
  not touch the development database.
- `AUTH_RATE_LIMIT_MAX` and `AUTH_RATE_LIMIT_WINDOW_MS` override the login,
  signup, and logout limiter. Defaults are 10 requests per 15 minutes; the test
  suite raises the maximum so it does not block itself.

## Running the application

```bash
npm start
```

Open:

| Page | URL |
|---|---|
| Signup | `http://localhost:3000/` or `http://localhost:3000/signup` |
| Login | `http://localhost:3000/login` |
| Protected dashboard | `http://localhost:3000/expense/dashboard` |

After signup, the frontend redirects to `/login`. After login, it redirects to
the dashboard. An unauthenticated dashboard request receives HTTP 401.

## API endpoints

### Authentication

#### `POST /user/signup`

```json
{
  "name": "Test User",
  "email": "test@example.com",
  "password": "ExamplePassword123"
}
```

Responses:

- `201` user created
- `400` validation failure
- `409` `Email already registered`
- `429` too many requests
- `500` safe generic server error

#### `POST /user/login`

```json
{
  "email": "test@example.com",
  "password": "ExamplePassword123"
}
```

On success (`200`), sets:

- `token`: `HttpOnly`, `SameSite=Lax` JWT cookie.
- `csrf_token`: readable CSRF cookie.

Both incorrect passwords and unknown emails return the same
`401 Invalid email or password.` message.

#### `POST /user/logout`

Clears both authentication cookies and returns `200`.

### Authenticated helpers

#### `GET /api/me`

Returns the authenticated user's public profile (`id`, `name`, `email`).

#### `GET /api/csrf-token`

Returns a new CSRF token and stores the same value in the `csrf_token` cookie.
Use the returned value in the `X-CSRF-Token` header.

### Expenses

All expense endpoints require the JWT cookie.

#### `POST /expense/add-expense`

Headers:

```text
Content-Type: application/json
X-CSRF-Token: <token from /api/csrf-token or login cookie>
```

Body:

```json
{
  "amount": "250.00",
  "description": "Lunch",
  "category": "Food"
}
```

Ownership comes only from `request.user.id`. If a request includes `userId`, it
is ignored. Success is `201` with the newly created expense. Validation failures
are `400`; missing/invalid authentication is `401`; CSRF failure is `403`.

Allowed categories: `Food`, `Petrol`, `Salary`, `Shopping`, `Travel`,
`Utilities`, `Entertainment`, `Healthcare`, `Education`, `Rent`, `Other`.
`Salary` is treated as an expense category for this assignment, not income.

Amount rules:

- greater than zero
- at most two decimal places
- at most `9999999999.99`
- stored as `DECIMAL(12,2)`

Description rules: required after trimming, at most 255 characters.

#### `GET /expense/get-expenses`

Returns only the authenticated user's expenses, newest first. A user with no
expenses receives `{ "expenses": [] }`.

#### `DELETE /expense/delete-expense/:id`

Requires `X-CSRF-Token`. Deletes only when both the expense ID and the
authenticated user ID match. Returns the same `404 Expense not found.` for a
missing expense and for another user's expense.

## Database schema

### `users`

| Column | Type | Constraints |
|---|---|---|
| `id` | INTEGER | Primary key, auto-increment |
| `name` | VARCHAR(100) | NOT NULL |
| `email` | VARCHAR(255) | NOT NULL, UNIQUE |
| `password` | VARCHAR(255) | NOT NULL, bcrypt hash only |
| `created_at` | DATETIME | NOT NULL |
| `updated_at` | DATETIME | NOT NULL |

### `expenses`

| Column | Type | Constraints |
|---|---|---|
| `id` | INTEGER | Primary key, auto-increment |
| `amount` | DECIMAL(12,2) | NOT NULL, positive |
| `description` | VARCHAR(255) | NOT NULL |
| `category` | VARCHAR(50) | NOT NULL |
| `user_id` | INTEGER | NOT NULL, FK → `users.id`, indexed |
| `created_at` | DATETIME | NOT NULL |
| `updated_at` | DATETIME | NOT NULL |

Relationships:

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

- One user has many expenses.
- Every expense belongs to exactly one user.
- `expenses.user_id` references `users.id`.
- `ON DELETE CASCADE` removes expenses if a user is deleted.
- Existing expense rows are never assigned to arbitrary users. The test suite
  checks for unowned rows instead of inventing an owner.

## Authentication architecture

1. Signup hashes the password with bcrypt (10 salt rounds). Only the hash is
   stored.
2. Login loads the user by normalized email and calls `bcrypt.compare()`.
3. After a successful comparison, `jwt.sign()` creates a token containing only
   `{ userId }` plus standard timestamps.
4. The token is sent in an `HttpOnly`, `SameSite=Lax` cookie. In production the
   cookie is `Secure`.
5. CSRF protection uses a `csrf_token` cookie and a matching `X-CSRF-Token`
   header on state-changing expense requests.
6. `middleware/authenticate.js` extracts the cookie, calls `jwt.verify()` with
   `algorithms: ["HS256"]`, checks expiration, loads the user from MySQL, and
   attaches it to `request.user`.
7. Missing, malformed, expired, tampered, incorrectly signed, or
   nonexistent-user tokens all receive HTTP 401.
8. Logout clears the cookies.
9. `config/auth.js` validates that `JWT_SECRET` is present, long enough, and not
   a known placeholder before the server starts.

The protected HTML is in `views/expense.html`, outside `public/`. The dashboard
route is registered before static middleware, so fetching the HTML file directly
cannot bypass authentication.

## Expense management flow

1. The user logs in and is redirected to `/expense/dashboard`.
2. The dashboard fetches `/api/me` for the greeting, rotates the CSRF token, and
   calls `GET /expense/get-expenses`.
3. Expenses are rendered with safe `textContent` DOM nodes. No user-generated
   description is inserted with `innerHTML`.
4. Adding an expense sends only `{ amount, description, category }`. The server
   derives `userId` from the JWT.
5. A confirmed expense is added to the existing table immediately; the form
   resets and totals update.
6. Deleting asks for confirmation, waits for the backend, then removes the row.
7. Totals are calculated in integer paise to avoid floating-point drift.
8. A `401` shows a session-expired message and redirects to login.

## Security controls

- bcrypt password hashing; no plaintext passwords or hashes in API responses.
- JWT signed and verified with an environment secret and `HS256`.
- Token expiration is enforced.
- Tokens stored in `HttpOnly` cookies, not `localStorage`.
- CSRF header/cookie verification for add/delete.
- Rate limiting on signup/login/logout.
- Server-side validation for every expense field.
- Explicit allowlist of request fields; no spreading `request.body` into models.
- Ownership enforced in `SELECT` and `DELETE` queries.
- Same 404 for missing and cross-user expenses.
- Parameterized Sequelize queries protect against SQL injection.
- Safe DOM rendering protects against XSS in descriptions.
- Generic 500 responses avoid leaking stack traces or SQL errors.
- `.env` is ignored; `.env.example` contains only placeholders.

## Testing

### Frontend/source tests (no MySQL)

```bash
node --test tests/login.test.js tests/validation.test.js tests/expense-frontend.test.js
```

### Full suite (requires MySQL credentials in `.env`)

```bash
npm test
```

The integration suite:

- creates/uses an isolated `expense_tracker_test` database;
- uses unique emails per run;
- never issues `DROP DATABASE`, `sync({ force: true })`, or deletes real user
  data.

Coverage includes:

- signup, login, wrong password, missing/invalid/expired/tampered/wrongly signed
  JWTs, nonexistent-user tokens;
- protected dashboard and direct static-file bypass attempts;
- logout and CSRF enforcement;
- add/get/delete expense validation;
- database schema, DECIMAL precision, foreign key, and index checks;
- two-user isolation, cross-user read/delete denial, forged `userId` rejection;
- persistence after a refresh-style re-fetch and an HTTP server restart.

### Screenshots

No screenshots are committed. The available browser environment reported that
its window was not visible, so no images are claimed.

### Videos

The supplied YouTube links returned only titles/site metadata when fetched. The
implementation follows the written requirements and the project code; no claim
is made that the videos were watched.

## Known limitations

- This assignment does not implement expense editing, reports, leaderboards,
  premium memberships, payment gateways, or AWS deployment.
- Login/successful authentication is cookie-based. A full production deployment
  must use HTTPS and set `NODE_ENV=production` so cookies are `Secure`.
- Rate limiting is in-memory per process; a multi-instance deployment would need
  a shared store such as Redis.
- CSRF protection is implemented for expense mutations. Logout is not a
  data-reading operation but could also be CSRF-protected in a future revision.
- The integration tests require a local MySQL account with permission to use the
  test database. Without credentials, only frontend/source tests can run.
- The test suite restarts the HTTP server in-process for persistence testing. It
  does not restart the operating-system process.

## GitHub repository

- Repository: <https://github.com/Abhinaybethi/sharpner-tasks.git>
- Branch: `master`

## License

UNLICENSED — created for the Sharpener assignment.
