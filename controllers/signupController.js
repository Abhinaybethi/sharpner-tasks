"use strict";

const { Sequelize } = require("sequelize");
const { validateSignupInput } = require("../utils/validation");
const { findUserByEmail, createUser } = require("../services/userService");

function toPublicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
  };
}

function toFieldErrors(error) {
  const errors = {};

  for (const item of error.errors || []) {
    errors[item.path] = item.message;
  }

  return errors;
}

async function signup(request, response) {
  const { values, errors } = validateSignupInput(request.body);

  if (Object.keys(errors).length > 0) {
    return response.status(400).json({
      message: "Validation failed",
      errors,
    });
  }

  try {
    const existingUser = await findUserByEmail(values.email);

    if (existingUser) {
      return response.status(409).json({ message: "User already exists" });
    }

    const user = await createUser(values);

    return response.status(201).json({
      message: "User created successfully",
      user: toPublicUser(user),
    });
  } catch (error) {
    if (error instanceof Sequelize.UniqueConstraintError) {
      return response.status(409).json({ message: "User already exists" });
    }

    if (error instanceof Sequelize.ValidationError) {
      return response.status(400).json({
        message: "Validation failed",
        errors: toFieldErrors(error),
      });
    }

    // Log only the error type: error details can contain submitted data.
    console.error("Signup request failed:", error.name);
    return response
      .status(500)
      .json({ message: "Unable to create account. Please try again." });
  }
}

module.exports = { signup };
