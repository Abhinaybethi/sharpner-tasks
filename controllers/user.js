"use strict";

const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { Sequelize } = require("sequelize");
const { getJwtConfig } = require("../config/auth");
const {
  generateCsrfToken,
  setCsrfCookie,
  clearCsrfCookie,
} = require("../middleware/csrf");
const User = require("../models/user");
const { sequelize } = require("../config/database");

const SALT_ROUNDS = 10;
const BCRYPT_MAX_PASSWORD_BYTES = 72;

function toPublicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
  };
}

function toProfileUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    isPremium: user.isPremium === true,
  };
}

function getProfile(request, response) {
  return response.json({ user: toProfileUser(request.user) });
}

function setAuthCookies(response, user) {
  // Validates the secret without ever logging it.
  const { secret, expiresIn, algorithm } = getJwtConfig();

  const token = jwt.sign(
    { userId: user.id, passwordVersion: Number(user.passwordVersion || 0) },
    secret,
    {
      expiresIn,
      algorithm,
    }
  );

  const isSecure = process.env.NODE_ENV === "production";

  response.cookie("token", token, {
    httpOnly: true,
    sameSite: "lax",
    secure: isSecure,
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
    path: "/",
  });

  setCsrfCookie(response, generateCsrfToken());
}

function clearAuthCookies(response) {
  response.clearCookie("token", { path: "/" });
  clearCsrfCookie(response);
}

async function signup(request, response) {
  const { name, email, password } = request.body || {};

  if (!name || typeof name !== "string") {
    return response.status(400).json({ message: "Name is required." });
  }

  const trimmedName = name.trim();
  if (!trimmedName) {
    return response.status(400).json({ message: "Name is required." });
  }
  if (trimmedName.length > 100) {
    return response.status(400).json({
      message: "Name must be at most 100 characters.",
    });
  }

  if (!email || typeof email !== "string") {
    return response.status(400).json({ message: "Email is required." });
  }

  const normalizedEmail = email.trim().toLowerCase();
  const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailPattern.test(normalizedEmail)) {
    return response.status(400).json({ message: "Enter a valid email address." });
  }
  if (normalizedEmail.length > 255) {
    return response.status(400).json({
      message: "Email must be at most 255 characters.",
    });
  }

  if (!password || typeof password !== "string") {
    return response.status(400).json({ message: "Password is required." });
  }

  if (password.length < 8) {
    return response.status(400).json({
      message: "Password must be at least 8 characters.",
    });
  }

  const passwordBytes = Buffer.byteLength(password, "utf8");
  if (passwordBytes > BCRYPT_MAX_PASSWORD_BYTES) {
    return response.status(400).json({ message: "Password is too long." });
  }

  try {
    // Password hashing is CPU-bound, so it runs before the short transaction
    // rather than keeping a database lock open during bcrypt.
    const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);

    const user = await sequelize.transaction(async (transaction) => {
      const existingUser = await User.findOne({
        where: { email: normalizedEmail },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (existingUser) {
        const error = new Error("Email already registered");
        error.statusCode = 409;
        throw error;
      }

      // Explicit fields only; never spread request.body into the model.
      return User.create(
        {
          name: trimmedName,
          email: normalizedEmail,
          password: passwordHash,
        },
        { transaction }
      );
    });

    return response.status(201).json({
      message: "User created successfully",
      user: toPublicUser(user),
    });
  } catch (error) {
    if (error.statusCode === 409) {
      return response.status(409).json({ message: error.message });
    }

    // The unique index is the final guard for two registrations that race
    // past the in-transaction existence check.
    if (error instanceof Sequelize.UniqueConstraintError) {
      return response.status(409).json({ message: "Email already registered" });
    }

    console.error("Signup request failed:", error.name);
    return response.status(500).json({ message: "Unexpected server error." });
  }
}

async function login(request, response) {
  const { email, password } = request.body || {};

  if (!email || typeof email !== "string") {
    return response.status(400).json({ message: "Email is required." });
  }

  const normalizedEmail = email.trim().toLowerCase();
  const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailPattern.test(normalizedEmail)) {
    return response.status(400).json({ message: "Enter a valid email address." });
  }

  if (!password || typeof password !== "string") {
    return response.status(400).json({ message: "Password is required." });
  }

  try {
    const user = await User.findOne({ where: { email: normalizedEmail } });

    if (!user) {
      return response.status(401).json({ message: "Invalid email or password." });
    }

    const passwordMatches = await bcrypt.compare(password, user.password);

    if (!passwordMatches) {
      return response.status(401).json({ message: "Invalid email or password." });
    }

    // Only after successful bcrypt verification is a token generated.
    setAuthCookies(response, user);

    return response.status(200).json({
      message: "Login successful",
      user: toPublicUser(user),
    });
  } catch (error) {
    console.error("Login request failed:", error.name);
    return response.status(500).json({ message: "Unexpected server error." });
  }
}

async function logout(request, response) {
  clearAuthCookies(response);
  return response.status(200).json({ message: "Logged out successfully." });
}

module.exports = { signup, login, logout, getProfile };
