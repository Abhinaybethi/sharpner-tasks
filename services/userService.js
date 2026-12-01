"use strict";

const bcrypt = require("bcryptjs");
const User = require("../models/user");

const SALT_ROUNDS = 12;

async function findUserByEmail(email) {
  return User.findOne({ where: { email } });
}

async function createUser({ name, email, password }) {
  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);

  return User.create({ name, email, passwordHash });
}

async function verifyPassword(password, passwordHash) {
  return bcrypt.compare(password, passwordHash);
}

module.exports = { findUserByEmail, createUser, verifyPassword };
