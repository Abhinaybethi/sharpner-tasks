# Expense Tracker — Signup Screen and Backend API

## Project overview

This repository contains the first two modules of the Sharpener Expense Tracker application:

1. An accessible, responsive signup screen built with HTML, CSS, and vanilla JavaScript.
2. An Express signup API that validates input, hashes the password with bcrypt, and stores the user through Sequelize.

The frontend collects a full name, email address, and password, then calls `POST /api/signup`. The API validates the request again on the server, rejects duplicate emails with `User already exists`, hashes the password before storage, and returns only public user fields.

Authentication, JWT, expense CRUD, payments, reports, and deployment are intentionally deferred to later assignments.

## Assignment requirements

- Accept name, email, and password from the frontend.
- Call the backend API from the signup form.
- Store the user in a database.
- Validate input on both client and server.
- Handle cases such as missing fields, invalid email, short password, malformed JSON, and duplicate users.
- Show `User already exists` when the email is already registered.
- Keep passwords out of browser storage, logs, responses, and source files.
- Push the code to Git and report the commit ID.

## Reference review

- The Google Play listing for **Day-to-day Expenses** was accessible and confirms the simple personal-finance direction of the application.
- No new demo video URL was supplied with this assignment. The earlier Sharpener signup frontend embed was not viewable in this environment, so implementation follows the written requirements.

## Technology stack

- Node.js
- Express.js
- Sequelize ORM
- MySQL (`mysql2`) via environment variables
- SQLite (`sqlite3`) as the zero-config local/test database
- bcryptjs for password hashing
- HTML5, CSS3, vanilla JavaScript
- Node’s built-in test runner (`node:test`)

## Folder structure

```text
expense-tracker/
├── config/
│   └── database.js
├── controllers/
│   └── signupController.js
├── models/
│   └── user.js
├── routes/
│   └── signup.js
├── services/
│   └── userService.js
├── utils/
│   └── validation.js
├── public/
│   ├── signup.html
│   ├── css/
│   │   └── signup.css
│   └── js/
│       └── signup.js
├── tests/
│   ├── app.test.js
│   └── validation.test.js
├── .env.example
├── .gitignore
├── app.js
├── package.json
├── package-lock.json
└── README.md
```

A local `data/` folder is created automatically for SQLite and is ignored by Git.

## Installation

Requires Node.js 18 or newer.

```bash
cd expense-tracker
npm install
```

## Database configuration

SQLite is the default so the project runs without setup:

```text
DB_DIALECT=sqlite
DB_STORAGE=./data/expense-tracker.sqlite
```

To use MySQL, set these environment variables before starting the app:

```text
DB_DIALECT=mysql
DB_HOST=localhost
DB_PORT=3306
DB_NAME=expense_tracker
DB_USER=your_user
DB_PASSWORD=your_password
```

See `.env.example`. The app does not require a `.env` file; set variables in your shell or deployment platform. Never commit real credentials.

`sequelize.sync()` creates the `users` table automatically for development. Production should use reviewed migrations instead.

## Running the application

```bash
npm start
```

Open:

```text
http://localhost:3000/
http://localhost:3000/signup
```

Override the port with `process.env.PORT`:

```powershell
$env:PORT = 4000
npm start
```

## Signup API

### `POST /api/signup`

Request body:

```json
{
  "name": "Abhinay Bethi",
  "email": "abhinay@example.com",
  "password": "validpass123"
}
```

Successful response — `201 Created`:

```json
{
  "message": "User created successfully",
  "user": {
    "id": 1,
    "name": "Abhinay Bethi",
    "email": "abhinay@example.com"
  }
}
```

The password and password hash are never returned.

Error responses:

| Status | Response | Cause |
|---|---|---|
| `400` | `{ "message": "Validation failed", "errors": { ... } }` | Missing/invalid fields |
| `400` | `{ "message": "Invalid JSON body." }` | Malformed JSON |
| `409` | `{ "message": "User already exists" }` | Duplicate email |
| `500` | `{ "message": "Unable to create account. Please try again." }` | Unexpected database/server error |

Example using `curl`:

```bash
curl -X POST http://localhost:3000/api/signup ^
  -H "Content-Type: application/json" ^
  -d "{\"name\":\"Abhinay Bethi\",\"email\":\"abhinay@example.com\",\"password\":\"validpass123\"}"
```

Postman can be used with the same method, URL, header, and JSON body.

## Testing

```bash
npm test
```

The suite uses an isolated in-memory SQLite database and currently has **14 passing tests**. It checks:

- Page routes and static assets.
- Successful signup and bcrypt hash storage.
- Duplicate email handling, including case differences.
- Missing fields, invalid email, short password, and malformed JSON.
- No password or hash in the API response.
- Frontend validation helpers and absence of browser storage/console logging.

### Additional verification performed

- Browser submission created a user and returned `201`.
- Re-submitting the same email returned `409` and displayed `User already exists` in both the status region and the email field error.
- A direct database check confirmed the stored value was a bcrypt hash, not plaintext, and matched the submitted password.
- Browser console had no application JavaScript errors. The only console entry was the intentional browser network log for the `409` duplicate test.
- `localStorage`, `sessionStorage`, and cookies remained empty.
- Server log contained only startup output; no form data or passwords were logged.
- Lighthouse: Accessibility 100, Best Practices 100, SEO 100, no failures.
- `npm audit --omit=dev`: 0 vulnerabilities.

### Limitations

- The MySQL service was available locally, but no usable credentials were provided in this environment. Local verification therefore used SQLite; MySQL connection is configured and ready through environment variables.
- Screenshots were not captured because the available browser reported that its window was not visible. No image files are claimed.
- Postman was optional; equivalent HTTP requests were verified through automated tests and the browser.

## Current functionality

- Responsive green-and-white signup page with accessible labels and keyboard navigation.
- Client-side validation before the API call.
- Show/hide password control.
- `fetch()` call to `POST /api/signup` with loading, success, duplicate, and network-error states.
- Server-side validation independent of the browser.
- Sequelize `User` model with unique, normalized email.
- bcrypt password hashing with 12 salt rounds.
- Public-only user responses.
- Environment-driven SQLite/MySQL configuration.

## Future development roadmap

1. Login API and password verification.
2. JWT issuance and protected routes.
3. Expense create/read/update/delete APIs.
4. Expense categories and monthly reports.
5. Premium membership flags.
6. Payment integration.
7. Production MySQL migrations and deployment.
8. AWS hosting and CI/CD.

## Key concepts for interviews

- **Two-layer validation:** the browser gives fast feedback, but the server must validate again because clients can be bypassed.
- **Sequelize model:** describes the `users` table and enforces constraints such as unique email.
- **bcrypt hashing:** stores a salted one-way hash instead of the original password.
- **Unique constraint:** protects against duplicate emails and catches race conditions even if two requests arrive together.
- **HTTP status codes:** `201` for creation, `400` for bad input, `409` for conflict, `500` for unexpected failures.
- **`express.json()`:** parses JSON request bodies; its parse errors are handled with a clear `400` response.
- **Environment configuration:** database settings come from `process.env`, keeping secrets out of source code.
- **Safe logging and responses:** error handlers log only error types and responses exclude credentials.

## License

UNLICENSED — created for the Sharpener assignment.
