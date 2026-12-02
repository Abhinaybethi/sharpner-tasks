"use strict";

/**
 * Reusable authorization guard for features that are available only to
 * premium members. Authentication must run first.
 */
function requirePremium(request, response, next) {
  if (!request.user) {
    return response.status(401).json({ message: "Authentication required." });
  }

  if (request.user.isPremium !== true) {
    return response.status(403).json({ message: "Premium membership required." });
  }

  return next();
}

module.exports = { requirePremium };
