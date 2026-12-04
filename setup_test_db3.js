const mysql = require('mysql2');

// Connect as expense_app
const connection = mysql.createConnection({
  host: '127.0.0.1',
  user: 'expense_app',
  password: 'locally_configured_password',
});

connection.connect((err) => {
  if (err) {
    console.error('Connection error:', err.message);
    process.exit(1);
  }
  console.log('Connected as expense_app');
  
  // Try creating the database first
  connection.query('CREATE DATABASE IF NOT EXISTS expense_tracker_test', (err, results) => {
    console.log('Create DB - error:', err ? err.code + ' ' + err.message : 'none');
    console.log('Create DB - results:', results);
    
    if (!err) {
      // Try granting privileges
      connection.query(
        "GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, ALTER ON expense_tracker_test.* TO 'expense_test'@'localhost'",
        (err2, results2) => {
          console.log('Grant 1 - error:', err2 ? err2.code + ' ' + err2.message : 'none');
          console.log('Grant 1 - results:', results2);
          
          // Try identified by
          connection.query(
            "GRANT ALL PRIVILEGES ON expense_tracker_test.* TO 'expense_test'@'localhost' IDENTIFIED BY 'StrongTestPassword!'",
            (err3, results3) => {
              console.log('Grant 2 - error:', err3 ? err3.code + ' ' + err3.message : 'none');
              console.log('Grant 2 - results:', results3);
              connection.end();
            }
          );
        }
      );
    } else {
      connection.end();
    }
  });
});
