# Expense Tracker — Secure Signup and Login

## Project overview

This repository contains the secure signup and login modules of the Sharpener Expense Tracker application:

1. **Signup screen frontend** — HTML5, CSS3, vanilla JavaScript with client-side validation, show/hide password, and responsive design.
2. **Login screen frontend** — Matching login page with client-side validation, show/hide password, loading states, and a link back to signup.
3. **Secure signup backend API** — `POST /user/signup` with server-side validation, bcrypt password hashing (10 salt rounds), and MySQL storage via Sequelize ORM.
4. **Secure login backend API** — `POST /user/login` with bcrypt password comparison, generic authentication failure messages, and rate limiting.

Passwords are never stored in plaintext, never returned in API responses, never logged, and never written to browser storage.

## Assignment requirements

- Accept name, email, and password from the frontend signup form.
- Call the backend API (`POST /user/signup`) and store the user in MySQL.
- Validate all incoming fields on the server (name, email, password).
- Reject missing or invalid fields with HTTP 400.
- Trim the name and normalize the email (lowercase).
- Require a minimum password length of 8 characters.
- Reject passwords exceeding bcrypt's 72-byte input limit.
- Check whether the email already exists (HTTP 409).
- Hash the password asynchronously using bcrypt with 10 salt rounds.
- Store only the password hash in MySQL.
- Handle duplicate email database constraint errors safely.
- Never include passwords or password hashes in API responses.
- Accept email and password from the frontend login form.
- Call the backend API (`POST /user/login`) and verify credentials.
- Use the same generic error message for nonexistent accounts and incorrect passwords (HTTP 401).
- Apply rate limiting to authentication endpoints (HTTP 429).
- Redirect to the login page after successful registration.
- Provide a working login/signup navigation link between pages.
- Never store passwords in localStorage, sessionStorage, or cookies.
- Never print passwords in the browser console.
- Use `textContent` for safe DOM updates.

## Reference review

- The Google Play listing for **Day-to-day Expenses** was accessible and confirms the simple personal-finance direction of the application.
- Reference videos were not directly accessible in this environment. Implementation follows the written assignment requirements.

## Technology stack

- Node.js
- Express.js
- Sequelize ORM
- MySQL (`mysql2`) via environment variables
- bcryptjs for password hashing
- dotenv for environment configuration
- express-rate-limit for authentication rate limiting
- HTML5, CSS3, vanilla JavaScript
- Node's built-in test runner (`node:test`)

## Folder structure

```text
expense-tracker/
├── config/
│   └── database.js
├── controllers/
│   └── user.js
├── middleware/
│   └── rateLimiter.js
├── models/
│   └── user.js
├── routes/
│   └── user.js
├── public/
│   ├── signup.html
│   ├── login.html
│   ├── css/
│   │   ├── signup.css
│   │   └── login.css
│   └── js/
│       ├── signup.js
│       └── login.js
├── tests/
│   ├── app.test.js
│   ├── login.test.js
│   └── validation.test.js
├── .env.example
├── .gitignore
├── app.js
├── package.json
├── package-lock.json
└── README.md
```

The `.env` file (containing real credentials) is excluded from Git. A local `data/` folder is ignored if present.

## Installation

Requires Node.js 18 or newer and a MySQL server.

```bash
cd expense-tracker
npm install
```

## MySQL setup

1. Ensure MySQL is running locally.
2. Create the database:

```sql
CREATE DATABASE expense_tracker CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

3. Create a MySQL user (or use an existing one) with access to the `expense_tracker` database.

## Environment configuration

Copy `.env.example` to `.env` and fill in your MySQL credentials:

```bash
cp .env.example .env
```

Then edit `.env` with your values:

```env
PORT=3000
DB_HOST=localhost
DB_PORT=3306
DB_NAME=expense_tracker
DB_USER=your_mysql_user
DB_PASSWORD=your_mysql_password
```

Never commit `.env` — it is excluded from Git via `.gitignore`.

## Running the application

```bash
npm start
```

Open:

```text
http://localhost:3000/
http://localhost:3000/signup
http://localhost:3000/login
```

Override the port with `process.env.PORT`:

```powershell
$env:PORT = 4000
npm start
```

## API endpoints

### `POST /user/signup`

Request:

```json
{
  "name": "Test User",
  "email": "test@example.com",
  "password": "ExamplePassword123"
}
```

Success — `201 Created`:

```json
{
  "message": "User created successfully",
  "user": {
    "id": 1,
    "name": "Test User",
    "email": "test@example.com"
  }
}
```

Error responses:

| Status | Message | Cause |
|---|---|---|
| `400` | `Name is required.` | Missing or invalid name |
| `400` | `Name must be at most 100 characters.` | Name too long |
| `400` | `Email is required.` | Missing email |
| `400` | `Enter a valid email address.` | Invalid email format |
| `400` | `Email must be at most 255 characters.` | Email too long |
| `400` | `Password is required.` | Missing password |
| `400` | `Password must be at least 8 characters.` | Password too short |
| `400` | `Password is too long.` | Exceeds bcrypt 72-byte limit |
| `409` | `Email already registered` | Duplicate email |
| `429` | `Too many requests. Please try again later.` | Rate limited |
| `500` | `Unexpected server error.` | Server failure |

The password and password hash are never returned.

### `POST /user/login`

Request:

```json
{
  "email": "test@example.com",
  "password": "ExamplePassword123"
}
```

Success — `200 OK`:

```json
{
  "message": "User login sucessful",
  "user": {
    "id": 1,
    "name": "Test User",
    "email": "test@example.com"
  }
}
```

Error responses:

| Status | Message | Cause |
|---|---|---|
| `400` | `Email is required.` | Missing email |
| `400` | `Enter a valid email address.` | Invalid email format |
| `400` | `Password is required.` | Missing password |
| `401` | `Invalid email or password.` | Wrong password OR account not found (generic) |
| `429` | `Too many requests. Please try again later.` | Rate limited |
| `500` | `Unexpected server error.` | Server failure |

Both nonexistent accounts and incorrect passwords return the same `401` message to prevent account enumeration.

### Rate limiting

Authentication endpoints (`/user/signup`, `/user/login`) are limited to **10 requests per 15 minutes per IP address**.

## Database schema

Table: `users`

| Column | Type | Constraints |
|---|---|---|
| `id` | INTEGER | Primary key, auto-increment |
| `name` | VARCHAR(100) | NOT NULL |
| `email` | VARCHAR(255) | NOT NULL, UNIQUE |
| `password` | VARCHAR(255) | NOT NULL (bcrypt hash only) |
| `createdAt` | DATETIME | NOT NULL |
| `updatedAt` | DATETIME | NOT NULL |

Sequelize creates the table automatically on startup (`sequelize.sync()` without `force`). Destructive operations like `sync({ force: true })` are never used.

## Signup and login architecture

### Backend (MVC)

- **`config/database.js`** — Sequelize instance connected to MySQL via environment variables.
- **`models/user.js`** — Sequelize `User` model with `name`, `email`, `password` (hash only). Email is normalized to lowercase in a `beforeValidate` hook.
- **`middleware/rateLimiter.js`** — `express-rate-limit` middleware applied to auth routes.
- **`controllers/user.js`** — `signup()` and `login()` controller functions with server-side validation, bcrypt hashing/comparison, and generic error messages.
- **`routes/user.js`** — Express router mounting `POST /user/signup` and `POST /user/login` with rate limiting.
- **`app.js`** — Express application mounting `/user` API routes and static page routes.

### Frontend

- **`public/signup.html`** — Name, email, password inputs; show/hide toggle; client-side validation; form submission via Fetch API to `/user/signup`; redirects to `/login` on success; link to `/login`.
- **`public/js/signup.js`** — Validation, `fetch()` POST, loading state, duplicate-submission prevention, safe DOM updates via `textContent`, clears credentials from memory after request.
- **`public/login.html`** — Email, password inputs; show/hide toggle; login button; loading state; inline errors; link to `/signup`.
- **`public/js/login.js`** — Validation, `fetch()` POST to `/user/login`, loading state, generic error feedback for `401`/`404`, clears credentials from memory after request.
- **`public/css/signup.css`** — Shared green/white financial aesthetic, responsive card layout.
- **`public/css/login.css`** — Login-specific styling (auth switch button).

## Password security explanation

### Why plaintext passwords are dangerous

If an attacker gains access to the database, plaintext passwords are immediately usable. Users often reuse passwords across services, so a breach here could compromise their accounts elsewhere.

### Hashing vs encryption

- **Encryption** is reversible: you can decrypt ciphertext back to the original password if you have the key.
- **Hashing** is one-way: you cannot reverse a hash to recover the original password. To verify a password, you hash the candidate and compare it to the stored hash.

### What bcrypt does

bcrypt is a slow, adaptive password hashing function designed specifically for passwords. It combines the password with a random salt and runs it through multiple rounds of the Blowfish-based algorithm to produce a hash.

### What a salt is

A salt is random data added to each password before hashing. It ensures that two users with the same password get different hashes, defeating rainbow table and precomputed hash attacks.

### What salt rounds mean

Salt rounds (cost factor) determine how many iterations the algorithm performs. Higher rounds = slower hashing = more resistance to brute-force attacks. We use **10 salt rounds**, a good balance between security and performance.

### How bcrypt.compare works

`bcrypt.compare(candidate, storedHash)` extracts the salt from the stored hash, hashes the candidate with that salt, and compares the result to the stored hash. It returns `true` only if they match.

### Authentication vs authorization

- **Authentication** (this module): verifying who the user is (email + password check).
- **Authorization**: determining what the authenticated user is allowed to do (deferred to a future module with JWT/sessions).

### Why successful password verification alone does not establish a persistent session

This module verifies credentials but does not issue tokens, cookies, or sessions. A future assignment will add JWT authorization and protected routes.

### Why frontend validation alone is insufficient

Frontend validation improves user experience but can be bypassed by disabling JavaScript or calling the API directly. The backend validates every request independently.

### Why Sequelize is used

Sequelize is an ORM that maps JavaScript objects to database rows. It uses parameterized queries internally, which prevents SQL injection. It also provides model validation, hooks (e.g., email normalization), and database portability.

## Testing

```bash
npm test
```

The suite uses Node's built-in test runner. Integration tests require a running MySQL instance with credentials configured in `.env`.

### Test coverage

- Page routes and static assets
- Successful signup with bcrypt hash storage
- Duplicate email rejection
- Missing/invalid field validation
- Excessively long password rejection (bcrypt 72-byte limit)
- Successful login with matching credentials
- Wrong password rejection (generic 401)
- Unregistered email rejection (generic 401, same message as wrong password)
- Login validation (missing fields, invalid email)
- Frontend validation helpers
- No browser storage or console logging in client scripts

### Limitations

- Integration tests cannot run without MySQL credentials. Please configure `.env` with your local MySQL username and password, then run `npm test`.
- Screenshots were not captured because the available browser reported that its window was not visible. No image files are claimed.
- JWT and persistent sessions are not implemented (deferred to a future module).
- Production deployment will require HTTPS to protect credentials in transit.

## GitHub submission

- **Repository:** https://github.com/Abhinaybethi/sharpner-tasks.git
- **Branch:** `master`
- **Commit message:** `feat: implement secure signup and login with bcrypt`

## License

UNLICENSED — created for the Sharpener assignment.
