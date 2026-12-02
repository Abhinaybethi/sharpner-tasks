"use strict";

const { DataTypes } = require("sequelize");
const { sequelize } = require("../config/database");
const User = require("./user");

const Expense = sequelize.define(
  "Expense",
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    amount: {
      type: DataTypes.DECIMAL(12, 2),
      allowNull: false,
      validate: {
        isDecimal: { msg: "Amount must be a valid decimal number." },
        min: { args: [0.01], msg: "Amount must be greater than zero." },
      },
    },
    description: {
      type: DataTypes.STRING(255),
      allowNull: false,
      validate: {
        notEmpty: { msg: "Description is required." },
        len: { args: [1, 255], msg: "Description must be at most 255 characters." },
      },
    },
    category: {
      type: DataTypes.STRING(50),
      allowNull: false,
      validate: {
        notEmpty: { msg: "Category is required." },
        len: { args: [1, 50], msg: "Category must be at most 50 characters." },
      },
    },
    userId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: User,
        key: "id",
      },
      onDelete: "CASCADE",
    },
  },
  {
    tableName: "expenses",
    timestamps: true,
    indexes: [
      {
        fields: ["user_id"],
      },
      {
        fields: ["created_at"],
      },
    ],
  }
);

// One-to-many: a user can have many expenses; every expense has one owner.
User.hasMany(Expense, {
  foreignKey: { name: "userId", allowNull: false },
  as: "expenses",
});
Expense.belongsTo(User, {
  foreignKey: { name: "userId", allowNull: false },
  as: "user",
});

module.exports = Expense;
