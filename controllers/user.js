"use strict";

const bcrypt = require("bcryptjs");
const { Sequelize } = require("sequelize");
const User = require("../models/user");

const SALT_ROUNDS = 10;
const BCRYPT_MAX_PASSWORD_BYTES = 72;

function toPublicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
  };
}

async function signup(request, response) {
  const { name, email, password } = request.body || {};

  // Validate required fields
  if (!name || typeof name !== "string") {
    return response.status(400).json({ message: "Name is required." });
  }

  const trimmedName = name.trim();
  if (!trimmedName) {
    return response.status(400).json({ message: "Name is required." });
  }
  if (trimmedName.length > 100) {
    return response.status(400).json({ message: "Name must be at most 100 characters." });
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
    return response.status(400).json({ message: "Email must be at most 255 characters." });
  }

  if (!password || typeof password !== "string") {
    return response.status(400).json({ message: "Password is required." });
  }

  if (password.length < 8) {
    return response.status(400).json({ message: "Password must be at least 8 characters." });
  }

  // bcrypt has a 72-byte input limit
  const passwordBytes = Buffer.byteLength(password, "utf8");
  if (passwordBytes > BCRYPT_MAX_PASSWORD_BYTES) {
    return response.status(400).json({ message: "Password is too long." });
  }

  try {
    const existingUser = await User.findOne({ where: { email: normalizedEmail } });

    if (existingUser) {
      return response.status(409).json({ message: "Email already registered" });
    }

    const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);

    const user = await User.create({
      name: trimmedName,
      email: normalizedEmail,
      password: passwordHash,
    });

    return response.status(201).json({
      message: "User created successfully",
      user: toPublicUser(user),
    });
  } catch (error) {
    if (error instanceof Sequelize.UniqueConstraintError) {
      return response.status(409).json({ message: "Email already registered" });
    }

    // Log only the error type: request bodies may contain sensitive data.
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

    // Generic failure message: do not reveal whether the account exists.
    if (!user) {
      return response.status(401).json({ message: "Invalid email or password." });
    }

    const passwordMatches = await bcrypt.compare(password, user.password);

    if (!passwordMatches) {
      return response.status(401).json({ message: "Invalid email or password." });
    }

    return response.status(200).json({
      message: "User login sucessful",
      user: toPublicUser(user),
    });
  } catch (error) {
    // Log only the error type: request bodies may contain sensitive data.
    console.error("Login request failed:", error.name);
    return response.status(500).json({ message: "Unexpected server error." });
  }
}

module.exports = { signup, login };
