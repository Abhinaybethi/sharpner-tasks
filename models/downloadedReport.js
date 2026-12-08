"use strict";

const { DataTypes } = require("sequelize");
const { sequelize } = require("../config/database");
const User = require("./user");

const DownloadedReport = sequelize.define(
  "DownloadedReport",
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    userId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      field: "user_id",
      references: {
        model: User,
        key: "id",
      },
      onDelete: "CASCADE",
    },
    fileName: {
      type: DataTypes.STRING(255),
      allowNull: false,
      field: "file_name",
    },
    s3Key: {
      type: DataTypes.STRING(512),
      allowNull: false,
      field: "s3_key",
    },
    expenseCount: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
      field: "expense_count",
    },
  },
  {
    tableName: "downloaded_reports",
    timestamps: true,
    // Only createdAt is part of the report history contract.
    updatedAt: false,
    indexes: [
      {
        fields: ["user_id"],
      },
      {
        fields: ["user_id", "created_at"],
      },
    ],
  }
);

User.hasMany(DownloadedReport, {
  foreignKey: { name: "userId", allowNull: false },
  as: "downloadedReports",
});
DownloadedReport.belongsTo(User, {
  foreignKey: { name: "userId", allowNull: false },
  as: "user",
});

module.exports = DownloadedReport;
