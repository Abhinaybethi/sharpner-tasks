'use strict';

/**
 * Adds the optional `note` column to the expenses table.
 *
 * The column is an optional VARCHAR(255). Existing rows are untouched: MySQL
 * fills the new nullable column with NULL, so every stored amount, owner and
 * timestamp (and therefore every financial total) stays exactly as it was.
 *
 * `up()` is idempotent on purpose. A brand new database creates the table
 * from the model definition, so the column can already exist when this
 * migration runs; in that case the step is recorded as applied without
 * touching the table again.
 *
 * @type {import('sequelize-cli').Migration}
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const description = await queryInterface.describeTable('expenses');

    if (!description.note) {
      await queryInterface.addColumn('expenses', 'note', {
        type: Sequelize.STRING(255),
        allowNull: true,
      });
    }
  },

  async down(queryInterface) {
    const description = await queryInterface.describeTable('expenses');

    if (description.note) {
      await queryInterface.removeColumn('expenses', 'note');
    }
  },
};
