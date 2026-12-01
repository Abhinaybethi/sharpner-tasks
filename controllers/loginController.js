"use strict";

const { validateLoginInput } = require("../utils/validation");
const { findUserByEmail, verifyPassword } = require("../services/userService");

function toPublicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
  };
}

async function login(request, response) {
  const { values, errors } = validateLoginInput(request.body);

  if (Object.keys(errors).length > 0) {
    return response.status(400).json({
      message: "Validation failed",
      errors,
    });
  }

  try {
    const user = await findUserByEmail(values.email);

    if (!user) {
      return response.status(404).json({ message: "User not found" });
    }

    const passwordMatches = await verifyPassword(
      values.password,
      user.passwordHash
    );

    if (!passwordMatches) {
      return response.status(401).json({ message: "User not authorized" });
    }

    return response.status(200).json({
      message: "User login sucessful",
      user: toPublicUser(user),
    });
  } catch (error) {
    // Log only the error type: request bodies may contain sensitive data.
    console.error("Login request failed:", error.name);
    return response
      .status(500)
      .json({ message: "Unable to log in. Please try again." });
  }
}

module.exports = { login };
