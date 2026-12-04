"use strict";

const { DataTypes } = require("sequelize");
const { sequelize } = require("../config/database");
const User = require("./user");

/**
 * A user-confirmed correction stores only a SHA-256 description hash and an
 * encrypted embedding. The raw description is never persisted in this table.
 */
const AiCorrection = sequelize.define(
  "AiCorrection",
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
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
    descriptionHash: {
      type: DataTypes.STRING(64),
      allowNull: false,
    },
    category: {
      type: DataTypes.STRING(50),
      allowNull: false,
    },
    embedding: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
  },
  {
    tableName: "ai_corrections",
    timestamps: true,
    indexes: [
      {
        unique: true,
        fields: ["user_id", "description_hash"],
        name: "ai_corrections_user_description_unique",
      },
      {
        fields: ["user_id"],
        name: "ai_corrections_user_idx",
      },
    ],
  }
);

User.hasMany(AiCorrection, {
  foreignKey: { name: "userId", allowNull: false },
  as: "aiCorrections",
});
AiCorrection.belongsTo(User, {
  foreignKey: { name: "userId", allowNull: false },
  as: "user",
});

module.exports = AiCorrection;
