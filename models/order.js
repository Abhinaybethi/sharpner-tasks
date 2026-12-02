"use strict";

const { DataTypes } = require("sequelize");
const { sequelize } = require("../config/database");
const User = require("./user");

const ORDER_STATUSES = ["PENDING", "SUCCESSFUL", "FAILED"];

const Order = sequelize.define(
  "Order",
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    merchantOrderId: {
      type: DataTypes.STRING(64),
      allowNull: false,
      unique: {
        name: "orders_merchant_order_id_unique",
        msg: "Merchant order ID already exists.",
      },
      validate: {
        notEmpty: { msg: "Merchant order ID is required." },
        len: {
          args: [1, 64],
          msg: "Merchant order ID must be at most 64 characters.",
        },
      },
    },
    cashfreeOrderId: {
      type: DataTypes.STRING(64),
      allowNull: true,
    },
    userId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: "users",
        key: "id",
      },
      onDelete: "CASCADE",
      onUpdate: "CASCADE",
    },
    amount: {
      type: DataTypes.DECIMAL(12, 2),
      allowNull: false,
      validate: {
        isDecimal: { msg: "Order amount must be a valid decimal number." },
        min: { args: [0.01], msg: "Order amount must be greater than zero." },
      },
    },
    currency: {
      type: DataTypes.STRING(3),
      allowNull: false,
      defaultValue: "INR",
    },
    status: {
      type: DataTypes.ENUM(...ORDER_STATUSES),
      allowNull: false,
      defaultValue: "PENDING",
      validate: {
        isIn: {
          args: [ORDER_STATUSES],
          msg: "Invalid order status.",
        },
      },
    },
    paymentSessionId: {
      type: DataTypes.STRING(512),
      allowNull: true,
    },
    cashfreePaymentId: {
      type: DataTypes.STRING(64),
      allowNull: true,
    },
    failureReason: {
      type: DataTypes.STRING(500),
      allowNull: true,
    },
  },
  {
    tableName: "orders",
    timestamps: true,
    indexes: [
      {
        name: "orders_user_id_idx",
        fields: ["user_id"],
      },
      {
        name: "orders_status_idx",
        fields: ["status"],
      },
      {
        name: "orders_user_id_status_idx",
        fields: ["user_id", "status"],
      },
      {
        name: "orders_created_at_idx",
        fields: ["created_at"],
      },
    ],
  }
);

// One-to-many: a user can have many premium payment attempts; every order has
// exactly one owner. The order owner is never accepted from the browser.
User.hasMany(Order, {
  foreignKey: { name: "userId", allowNull: false },
  as: "orders",
});
Order.belongsTo(User, {
  foreignKey: { name: "userId", allowNull: false },
  as: "user",
});

module.exports = Order;
module.exports.ORDER_STATUSES = ORDER_STATUSES;
