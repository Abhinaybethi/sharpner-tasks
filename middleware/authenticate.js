"use strict";

const jwt = require("jsonwebtoken");
const User = require("../models/user");

/**
 * Authentication middleware for cookie-based JWT sessions.
 *
 * Extracts the JWT from the HttpOnly authentication cookie, verifies its
 * signature and expiration, resolves the authenticated user from the
 * database, and attaches the user to `request.user`.
 *
 * Returns HTTP 401 for missing, malformed, invalid or expired tokens.
 */
async function authenticate(request, response, next) {
  const token = request.cookies && request.cookies.token;

  if (!token) {
    return response.status(401).json({ message: "Authentication required." });
  }

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch (error) {
    // Token is expired, malformed, or signed with a different secret.
    return response.status(401).json({ message: "Authentication required." });
  }

  if (!decoded || !decoded.userId) {
    return response.status(401).json({ message: "Authentication required." });
  }

  try {
    const user = await User.findByPk(decoded.userId);

    if (!user) {
      return response.status(401).json({ message: "Authentication required." });
    }

    request.user = user;
    next();
  } catch (error) {
    console.error("Authentication lookup failed:", error.name);
    return response.status(500).json({ message: "Unexpected server error." });
  }
}

module.exports = { authenticate };
