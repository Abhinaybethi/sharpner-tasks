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
    // Optional free-text note. The column is added by the migration
    // `add-note-to-expenses`; a missing note is stored as NULL.
    note: {
      type: DataTypes.STRING(255),
      allowNull: true,
      validate: {
        len: { args: [0, 255], msg: "Note must be at most 255 characters." },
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
      {
        // Composite index for the paginated table query. The table is always
        // filtered by owner and sorted by `created_at DESC, id DESC`, so this
        // index removes the filesort MySQL needs with the single-column
        // indexes and lets it stop reading rows after the page is filled.
        name: "expenses_user_created_at_id",
        fields: ["user_id", "created_at", "id"],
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
