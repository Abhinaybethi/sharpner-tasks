"use strict";

require("dotenv").config();

const express = require("express");
const path = require("path");
const cookieParser = require("cookie-parser");
const userRoutes = require("./routes/user");
const expenseRoutes = require("./routes/expense");
const { authenticate } = require("./middleware/authenticate");
const { generateCsrfToken } = require("./middleware/csrf");
const { initializeDatabase } = require("./config/database");

const app = express();
const publicDirectory = path.join(__dirname, "public");
const viewsDirectory = path.join(__dirname, "views");

app.use(express.json({ limit: "10kb" }));
app.use(cookieParser());

// CSRF token endpoint for cookie-based authenticated forms.
app.get("/api/csrf-token", authenticate, (request, response) => {
  response.json({ csrfToken: generateCsrfToken() });
});

// API routes are mounted before static files so /user/* and /expense/* are
// handled by Express.
app.use("/user", userRoutes);
app.use("/expense", expenseRoutes);

// Public page routes (unauthenticated).
app.get(["/", "/signup"], (request, response) => {
  response.sendFile(path.join(publicDirectory, "signup.html"));
});

app.get("/login", (request, response) => {
  response.sendFile(path.join(publicDirectory, "login.html"));
});

// Protected dashboard route. The HTML is served from views/ (outside the
// publicly served static directory) so static middleware cannot bypass the
// authentication check by exposing the file directly.
app.get("/expense/dashboard", authenticate, (request, response) => {
  response.sendFile(path.join(viewsDirectory, "expense.html"));
});

// Public static assets (CSS, JS, images).
app.use(express.static(publicDirectory));

app.use((request, response) => {
  response.status(404).json({ message: "Route not found" });
});

app.use((error, request, response, next) => {
  if (error.type === "entity.parse.failed") {
    return response.status(400).json({ message: "Invalid JSON body." });
  }

  console.error("Unhandled request error:", error.name);
  return response.status(500).json({ message: "Unexpected server error." });
});

async function startServer(port = process.env.PORT || 3000) {
  await initializeDatabase();

  return app.listen(port, () => {
    console.log(`Expense Tracker is running at http://localhost:${port}/signup`);
  });
}

if (require.main === module) {
  startServer().catch((error) => {
    console.error("Server startup failed:", error.name);
    process.exit(1);
  });
}

module.exports = app;
module.exports.startServer = startServer;
module.exports.initializeDatabase = initializeDatabase;
