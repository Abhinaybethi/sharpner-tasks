# Expense Tracker — Signup/Login Frontend and Signup API

## Project overview

This repository contains the first three modules of the Sharpener Expense Tracker application:

1. An accessible, responsive signup screen built with HTML, CSS, and vanilla JavaScript.
2. An Express signup API that validates input, hashes the password with bcrypt, and stores the user through Sequelize.
3. A login screen that validates credentials, calls `POST /api/login`, shows loading/success/error states, and links new users to the signup page.

The login backend is intentionally **not implemented yet**; it belongs to the next assignment. The frontend already targets `/api/login` and handles a missing endpoint gracefully.

Authentication tokens, JWT, expense CRUD, payments, reports, and deployment are deferred to later assignments.

## Assignment requirements

Current assignment:

- Build the login page using JavaScript, HTML, and CSS.
- Take the email/password object on submit and call the corresponding backend API.
- Show a signup button at the bottom for new users.
- Keep the design consistent with the reference mobile application.
- Push the code to Git and report the commit ID.

Earlier completed assignments:

- Signup screen with client-side validation.
- Signup API with duplicate-user handling and database storage.

## Reference review

- The Google Play listing for **Day-to-day Expenses** was accessible and confirms the simple personal-finance direction of the application.
- No demo video URL was supplied for this assignment, so implementation follows the written requirements and the existing project design.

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
│   ├── login.html
│   ├── css/
│   │   ├── signup.css
│   │   └── login.css
│   └── js/
│       ├── signup.js
│       └── login.js
├── tests/
│   ├── app.test.js
│   ├── validation.test.js
│   └── login.test.js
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

See `.env.example`. Never commit real credentials.

`sequelize.sync()` creates the `users` table automatically for development. Production should use reviewed migrations instead.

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

Override the port with `process.env.PORT`.

## Pages

| Route | Purpose |
|---|---|
| `/` | Signup page |
| `/signup` | Signup page |
| `/login` | Login page |

Both pages share the same branding and card styling. Each page links to the other using a bottom signup/login button.

## Signup API

### `POST /api/signup`

Request:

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

Duplicate email — `409 Conflict`:

```json
{ "message": "User already exists" }
```

Other responses: `400` for validation or malformed JSON, `500` for unexpected errors.

## Login API contract (frontend ready, backend pending)

### `POST /api/login`

The login page sends:

```json
{
  "email": "abhinay@example.com",
  "password": "validpass123"
}
```

Expected future responses:

| Status | Frontend behavior |
|---|---|
| `200` | Shows “Login request accepted…” |
| `400` | Displays field errors returned by the API |
| `401` | Shows “Invalid email or password.” |
| `404` | Shows “Login service is not available yet.” |
| Network failure | Shows “Unable to reach the server. Please try again.” |

No backend login route is implemented in this assignment.

## Testing

```bash
npm test
```

The suite uses an isolated in-memory SQLite database and currently has **19 passing tests**. It checks:

- Page routes and static assets, including the login page.
- Signup API success, bcrypt hash storage, duplicate handling, validation, and malformed JSON.
- Login page validation helpers and the `/api/login` request contract in source.
- No browser storage or console logging in client scripts.

### Additional verification performed

- Browser loaded `/login` with CSS and JS assets and no console errors.
- Empty form, invalid email, and short password showed correct inline errors.
- Password toggle switched `password ↔ text` and updated `aria-pressed`/labels correctly.
- Tab order: email → password → show/hide button → Log in → Sign up.
- The Sign up button navigated to `/signup`, which links back to `/login`.
- With a stubbed successful API response, the form sent `POST /api/login` with `Content-Type: application/json` and showed the success state.
- With a stubbed `401`, it showed `Invalid email or password.`
- With the real not-yet-implemented endpoint, it showed `Login service is not available yet.` after receiving `404`.
- `localStorage`, `sessionStorage`, and cookies remained empty.
- Responsive check at 390px: mobile media query active, signup button full width, no horizontal overflow.
- Lighthouse: Accessibility 100, Best Practices 100, SEO 100, no failures.
- `npm audit --omit=dev`: 0 vulnerabilities.

### Limitations

- The login backend does not exist yet; only the frontend and API contract are delivered.
- No demo video URL was provided with this assignment.
- Screenshots were not captured because the available browser reported that its window was not visible. No image files are claimed.
- MySQL was not exercised locally because credentials were unavailable; MySQL configuration is implemented through environment variables.

## Current functionality

- Responsive green-and-white signup and login pages.
- Accessible labels, inline errors, live status regions, and keyboard navigation.
- Show/hide password controls on both pages.
- Signup form calls `POST /api/signup`.
- Login form calls `POST /api/login`.
- Cross-links between login and signup pages.
- Server-side signup validation with Sequelize, unique email, and bcrypt hashing.
- Public-only signup responses; no password or hash returned.
- Environment-driven SQLite/MySQL configuration.

## Future development roadmap

1. Implement the login API with bcrypt password comparison.
2. Issue JWT tokens and add protected routes.
3. Expense create/read/update/delete APIs.
4. Expense categories and monthly reports.
5. Premium membership flags.
6. Payment integration.
7. Production MySQL migrations and deployment.
8. AWS hosting and CI/CD.

## Key concepts for interviews

- **Form object creation:** the login handler builds `{ email, password }` and sends it as JSON.
- **`fetch()` with `async/await`:** the UI waits for the API response while showing a loading state.
- **Progressive integration:** the frontend targets an endpoint that will be implemented next, and handles `404` gracefully.
- **Two-layer validation:** browser feedback improves UX; the backend must validate again for security.
- **Accessibility:** labels, `aria-invalid`, live regions, visible focus, and natural tab order support keyboard and screen-reader users.
- **Reusable CSS:** the login page loads the shared signup stylesheet plus a small login-specific stylesheet.
- **No credential persistence:** credentials stay in memory only during the request.

## License

UNLICENSED — created for the Sharpener assignment.
