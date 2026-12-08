const mysql = require('mysql2');

// Connect as expense_app
const connection = mysql.createConnection({
  host: '127.0.0.1',
  user: 'expense_app',
  password: 'locally_configured_password',
});

// Wait for connection, then try to create the database
connection.connect((err) => {
  if (err) {
    console.error('Connection error:', err.message);
    process.exit(1);
  }
  console.log('Connected as expense_app');
  
  // Try creating the database - this will fail but let's see the error
  connection.query('CREATE DATABASE IF NOT EXISTS expense_tracker_test', (err, results) => {
    console.log('Create DB error code:', err.code);
    console.log('Create DB error message:', err.message);
    console.log('Create DB results:', results);
    
    // Now try to grant privileges - this will also fail but let's see
    const grantSql = "GRANT ALL PRIVILEGES ON expense_tracker_test.* TO 'expense_test'@'localhost' IDENTIFIED BY 'StrongTestPassword!';";
    connection.query(grantSql, (err2, results2) => {
      console.log('Grant error code:', err2.code);
      console.log('Grant error message:', err2.message);
      console.log('Grant results:', results2);
      
      connection.end();
    });
  });
});
