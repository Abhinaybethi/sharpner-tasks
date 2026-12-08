'use strict';

/**
 * Creates the `downloaded_reports` history table.
 *
 * Only report metadata is stored here: the expiring presigned URL is never
 * persisted. Objects stay in the private S3 bucket and are identified by the
 * unique `s3_key` scoped to the owner under `reports/<userId>/`.
 *
 * `up()` is idempotent because `sequelize.sync()` creates the table from the
 * model before migrations run on a fresh database.
 *
 * @type {import('sequelize-cli').Migration}
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === 'string' ? table : table.tableName
    );
    if (tables.includes('downloaded_reports')) {
      return;
    }

    await queryInterface.createTable('downloaded_reports', {
      id: {
        type: Sequelize.INTEGER,
        primaryKey: true,
        autoIncrement: true,
        allowNull: false,
      },
      user_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: {
          model: 'users',
          key: 'id',
        },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      },
      file_name: {
        type: Sequelize.STRING(255),
        allowNull: false,
      },
      s3_key: {
        type: Sequelize.STRING(512),
        allowNull: false,
      },
      expense_count: {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },
      created_at: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
      },
    });

    await queryInterface.addIndex('downloaded_reports', ['user_id'], {
      name: 'downloaded_reports_user_id_idx',
    });
    await queryInterface.addIndex('downloaded_reports', ['user_id', 'created_at'], {
      name: 'downloaded_reports_user_created_at_idx',
    });
  },

  async down(queryInterface) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === 'string' ? table : table.tableName
    );
    if (tables.includes('downloaded_reports')) {
      await queryInterface.dropTable('downloaded_reports');
    }
  },
};
