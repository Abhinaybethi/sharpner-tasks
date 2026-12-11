# AI-Powered Expense Tracker — Cloud Deployment

**Developer:** Bethi Abhinay

**Live Application:** https://expense-tracker-ab2026.duckdns.org

**GitHub Repository:** https://github.com/Abhinaybethi/sharpner-tasks

**Final Deployment Commit:** `515e9108050cd7c17acd1fcdcd7b72b45a5dab82`

## Technologies Used

Node.js, Express.js, MySQL, Sequelize, AWS EC2, AWS RDS, AWS S3, Jenkins,
Nginx, PM2, DuckDNS, Let's Encrypt, JWT, Cashfree and Brevo.

## Deployment Achievements

- Successfully deployed the full-stack application on AWS EC2.
- Integrated AWS RDS for database management and AWS S3 for report storage.
- Configured Nginx reverse proxy, PM2 process management and secure HTTPS with
  automatic certificate renewal.
- Implemented an automated Jenkins CI/CD pipeline that detects GitHub changes,
  executes tests and deploys the exact tested commit.
- Implemented resource-aware dependency reuse and deployment rollback
  mechanisms.
- Verified authentication, expense management, premium sandbox payments, report
  generation and password recovery.

## Final Verification

- Jenkins Build: #11
- Build Status: SUCCESS
- Automated Tests: 5/5 passed
- Trigger: Automatic SCM change
- Application Status: HTTP 200 OK

The application has been successfully deployed and verified through an automated
CI/CD workflow.
