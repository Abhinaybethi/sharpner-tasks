const mysql = require('mysql2');

// Try different root authentication methods
const configs = [
  {host: '127.0.0.1', user: 'root', password: ''},
  {host: '127.0.0.1', user: 'root', socket: '/tmp/mysql.sock'},
  {host: '127.0.0.1', user: 'mysql', password: ''},
];

function tryConnect(i) {
  if (i >= configs.length) {
    console.error('All root auth methods failed');
    process.exit(1);
    return;
  }
  
  const config = configs[i];
  console.log('Trying root auth method ' + (i + 1) + ':', JSON.stringify(config));
  
  const client = mysql.createConnection(config);
  
  client.connect(function(err) {
    if (err) {
      console.log('Method ' + (i + 1) + ' failed: ' + err.message);
      tryConnect(i + 1);
      return;
    }
    
    console.log('Method ' + (i + 1) + ' connected!');
    
    client.query('CREATE DATABASE IF NOT EXISTS expense_tracker_test', function(err, results) {
      if (err) { console.error('Create DB error: ' + err.code + ' ' + err.message); }
      else {
        console.log('Database created');
        
        client.query("GRANT ALL PRIVILEGES ON expense_tracker_test.* TO 'expense_test'@'localhost' IDENTIFIED BY 'StrongTestPassword!'; FLUSH PRIVILEGES;", function(err2, results2) {
          if (err2) { console.error('Grant error: ' + err2.code + ' ' + err2.message); }
          else { console.log('Grant successful'); }
          client.end();
        });
      }
    });
  });
}

tryConnect(0);
