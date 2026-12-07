"use strict";

const jwt = require("jsonwebtoken");
const { getJwtConfig, JWT_ALGORITHM } = require("../config/auth");
const User = require("../models/user");

function unauthorized(response) {
  return response.status(401).json({ message: "Authentication required." });
}

/**
 * Reusable authentication middleware for the existing cookie-based JWT
 * transport. It extracts the token from the HttpOnly cookie, verifies the
 * signature and expiration with jwt.verify(), restricts the algorithm,
 * resolves the user from MySQL, and attaches it as request.user.
 *
 * It never trusts a userId supplied in req.body, req.query or headers.
 */
async function authenticate(request, response, next) {
  const token = request.cookies && request.cookies.token;

  if (!token) {
    return unauthorized(response);
  }

  let decoded;
  try {
    const { secret } = getJwtConfig();

    // jwt.verify() checks the signature and expiration. jwt.decode() is
    // never used because it does not verify either.
    decoded = jwt.verify(token, secret, {
      algorithms: [JWT_ALGORITHM],
    });
  } catch (error) {
    // Expired, malformed, tampered, or incorrectly signed tokens all return
    // the same generic 401 response. No token or secret is logged.
    return unauthorized(response);
  }

  const userId = Number(decoded && decoded.userId);
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    return unauthorized(response);
  }

  try {
    const user = await User.findByPk(userId, {
      // `totalExpense` is the authoritative stored total that the leaderboard
      // already uses. It is selected here so the paginated dashboard can show
      // the complete total without loading every expense into the browser.
      attributes: [
        "id",
        "name",
        "email",
        "isPremium",
        "passwordVersion",
        "totalExpense",
      ],
    });

    if (!user) {
      return unauthorized(response);
    }

    // A password reset increments passwordVersion. Tokens issued before the
    // reset still carry the previous value and must stop working immediately.
    const tokenVersion = Number(decoded.passwordVersion || 0);
    const currentVersion = Number(user.passwordVersion || 0);
    if (tokenVersion !== currentVersion) {
      return unauthorized(response);
    }

    request.user = user;
    return next();
  } catch (error) {
    console.error("Authentication lookup failed:", error.name);
    return response.status(500).json({ message: "Unexpected server error." });
  }
}

module.exports = { authenticate };
