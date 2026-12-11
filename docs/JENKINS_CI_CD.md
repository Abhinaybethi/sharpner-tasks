# Jenkins CI/CD setup

This repository uses a lightweight Jenkins pipeline for the Expense Tracker.
CI runs on the Jenkins host. Master is polled every few minutes; a detected
commit runs the full pipeline, and when all stages pass the tested commit is
deployed automatically because `DEPLOY` defaults to `true`. Set `DEPLOY=false`
for a CI-only build.

## Pipeline stages

| Stage | What it does |
| --- | --- |
| Checkout exact commit | Checks out the commit selected for this build, records `git rev-parse HEAD`, and fails if it does not match the build's `GIT_COMMIT`. |
| Validate Node.js 22 | Runs `node --version` and `scripts/ci/validate-node-version.js`. The build fails unless the major version is 22. |
| Install dependencies | Runs `npm ci --no-audit --no-fund` from `package-lock.json`. |
| Focused tests | Runs exactly five scenarios through `scripts/ci/run-focused-tests.js` against a local test database. |
| Deploy to EC2 | Runs when the `DEPLOY` parameter is `true` (the default) and all prior stages, including the five focused tests, have passed. Serialised with a Jenkins lock. Streams `scripts/deploy/remote-deploy.sh` over SSH to deploy the tested SHA. |

The deploy stage restarts the existing PM2 process `expense-tracker`, checks
`https://expense-tracker-ab2026.duckdns.org/login` with bounded retries, and rolls back to the
previous revision if any deploy step fails.

The `DEPLOY` boolean defaults to `true`, so automatic and manually started
builds deploy only after every CI stage passes. Start a build with
`DEPLOY=false` for a CI-only run.

## Prerequisites on the Jenkins host

The current Jenkins host is Windows with Java 21. The pipeline uses `bat`, not
`sh`, for Jenkins steps.

1. Jenkins 2.462.3 or compatible.
2. Git for Windows and the Windows OpenSSH client (`ssh`, `ssh-keygen`,
   `ssh-keyscan`).
3. Jenkins plugins:
   - **NodeJS** (`nodejs`): required for the `tools { nodejs 'nodejs-22' }` block.
   - **Credentials Binding** (`credentials-binding`): required for
     `withCredentials`.
   - **SSH Credentials** (`ssh-credentials`): required by the
     `sshUserPrivateKey` binding.
   - Standard Pipeline plugins.

   This pipeline does not use the SSH Agent plugin.

4. A local MySQL server for the isolated test database. Tests must never point at
   the production RDS instance.
5. Network access from the Jenkins host to `ec2-32-237-82-134.ap-southeast-2.compute.amazonaws.com:22`.

## Node.js 22 setup

Do not rely on the system Node.js on the Jenkins host. At the time this pipeline
was written the system Node.js was v26, while EC2 runs Node.js 22.

1. Install the **NodeJS** plugin: Manage Jenkins -> Plugins -> Available, search
   for `NodeJS`, install, and restart Jenkins if prompted.
2. Go to Manage Jenkins -> Tools -> NodeJS installations -> Add NodeJS.
3. Set:
   - **Name**: `nodejs-22` (must match the Jenkinsfile exactly)
   - **Install automatically**: enabled
   - **Version**: `Node.js 22.x` (for example `22.22.1`, the EC2 version)
4. Save.
5. Confirm in a pipeline build that the `Validate Node.js 22` stage prints
   `v22.x.x` and `Node.js 22.x environment validated.`

The tool name is case-sensitive. A different name produces
`Tool type "nodejs" does not have an install of ... configured`.

## Jenkins credentials

Create both credentials under Manage Jenkins -> Credentials -> System ->
Global credentials -> Add Credentials. Use the exact IDs below.

### `expense-tracker-ec2-ssh`

- **Kind**: SSH Username with private key
- **ID**: `expense-tracker-ec2-ssh`
- **Username**: `ubuntu`
- **Private Key**: Enter directly, using the existing EC2 key pair private key
- **Passphrase**: leave empty

The key must be the key that already grants `ubuntu` access to the instance. Do
not create a new AWS key pair or a new AWS resource for this pipeline. Store the
key only in Jenkins; never commit it, paste it into a ticket, or print it in a
build log.

### `expense-tracker-test-db`

- **Kind**: Username with password
- **ID**: `expense-tracker-test-db`
- **Username**: `expense_test`
- **Password**: the password for the local MySQL test user

This credential is only for the isolated local test database. It is not the RDS
password and must not be able to reach production RDS.

## SSH host-key verification

`StrictHostKeyChecking=yes` is set in the Jenkinsfile. Never change it to `no`
and never add `UserKnownHostsFile=/dev/null` or `GlobalKnownHostsFile=NUL`.

Create the known-hosts file that the Jenkinsfile expects:

```powershell
New-Item -ItemType Directory -Force 'C:\ProgramData\Jenkins\.ssh' | Out-Null
$knownHosts = ssh-keyscan -T 10 -t ed25519,ecdsa,rsa ec2-32-237-82-134.ap-southeast-2.compute.amazonaws.com
[System.IO.File]::WriteAllText(
  'C:\ProgramData\Jenkins\.ssh\known_hosts',
  (($knownHosts -join "`n") + "`n"),
  [System.Text.Encoding]::ASCII
)
ssh-keygen -lf 'C:\ProgramData\Jenkins\.ssh\known_hosts'
ssh-keygen -F ec2-32-237-82-134.ap-southeast-2.compute.amazonaws.com -f 'C:\ProgramData\Jenkins\.ssh\known_hosts'
```

The `WriteAllText` call writes LF line endings. `known_hosts` should not contain
CRLF line endings.

Before trusting the output, verify the fingerprint out-of-band on the instance,
for example by running `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on
EC2 through an existing trusted session or AWS Systems Manager. Do not trust an
unverified `ssh-keyscan` result.

Grant the Jenkins service account read access to the file and its parent
directory, then test from the Jenkins host:

```powershell
ssh -o BatchMode=yes -o StrictHostKeyChecking=yes `
  -o UserKnownHostsFile='C:\ProgramData\Jenkins\.ssh\known_hosts' `
  -i '<path-to-private-key>' ubuntu@ec2-32-237-82-134.ap-southeast-2.compute.amazonaws.com `
  "echo host-key-ok"
```

If this fails with `Host key verification failed`, fix the known-hosts file. Do
not bypass verification.

## Local test database

The CI runner refuses to run unless the test database is local, its name ends
with `_test`, and it differs from `DB_NAME`. It also forces `DB_SSL_CA` to an
empty value so a production RDS TLS configuration cannot leak into the test run.

Create the database and a least-privilege user on the local MySQL server:

```sql
CREATE DATABASE IF NOT EXISTS expense_tracker_test
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE USER IF NOT EXISTS 'expense_test'@'localhost'
  IDENTIFIED BY '<strong-test-password>';
CREATE USER IF NOT EXISTS 'expense_test'@'127.0.0.1'
  IDENTIFIED BY '<strong-test-password>';

GRANT ALL PRIVILEGES ON expense_tracker_test.* TO 'expense_test'@'localhost';
GRANT ALL PRIVILEGES ON expense_tracker_test.* TO 'expense_test'@'127.0.0.1';
FLUSH PRIVILEGES;
```

Verify the connection:

```powershell
mysql -h 127.0.0.1 -P 3306 -u expense_test -p expense_tracker_test -e "SELECT 1"
```

The Jenkins job supplies `TEST_DB_USER` and `TEST_DB_PASSWORD` from the
`expense-tracker-test-db` credential. `TEST_DB_HOST=127.0.0.1`,
`TEST_DB_PORT=3306`, and `TEST_DB_NAME=expense_tracker_test` are set in the
Jenkinsfile.

Do not set `DB_SSL_CA` for the test run. It is documented in `.env.example` for
EC2/RDS use only.

## Focused tests

`scripts/ci/run-focused-tests.js` runs exactly five test cases:

1. Login validation: email/password length rules.
2. Signup validation: empty fields produce specific required messages.
3. Cashfree sandbox configuration: sandbox-only and no secrets in public output.
4. Premium report Test 1: non-premium users receive 401 and nothing is uploaded.
5. Premium report Test 4: history, fresh download URLs, and cross-user isolation.

The runner uses Node's `--test-name-pattern` so unrelated tests are not executed.
It sets `AI_ENABLED=false`, `AI_WARMUP_ON_START=false`, a test-only JWT secret,
sandbox Cashfree placeholders, and `RUN_REAL_S3_TEST=0`. It never uses the
production database or real S3 credentials.

## Jenkins job setup

1. New Item -> Pipeline.
2. Under Pipeline:
   - Definition: Pipeline script from SCM
   - SCM: Git
   - Repository URL: `https://github.com/Abhinaybethi/sharpner-tasks.git`
   - Branch Specifier: `*/master`
   - Script Path: `Jenkinsfile`
3. Save. The job polls `*/master` with `pollSCM('H/5 * * * *')`; a new commit
   starts a build automatically and deploys only after all CI stages pass.
4. For a CI-only build, use **Build with Parameters** and set `DEPLOY=false`.

`disableConcurrentBuilds()` prevents two builds of this job from overlapping.
The deploy stage additionally takes the `expense-tracker-ec2-deploy` lock so
deployments cannot overlap even if another job uses the same resource.

## Deployment behaviour

`scripts/deploy/remote-deploy.sh` is streamed over SSH and runs on EC2. It:

1. Refuses to continue if tracked files have local changes, `.env` is missing,
   the PM2 process does not exist, or a required command is unavailable.
2. Records the previous revision.
3. Fetches `origin/master` and verifies the tested SHA is reachable from it.
4. Compares `package.json` and `package-lock.json` between the previous and
   target revisions.
5. Reuses `node_modules` and skips `npm ci` when both manifests are unchanged
   and `npm ls --omit=dev --depth=0` confirms the installed production
   dependencies are valid.
6. Otherwise, checks available memory (RAM plus swap) and free disk before
   modifying the live release. Defaults are 512 MiB available memory and at
   least 1 GiB free disk, with additional headroom when the existing
   `node_modules` must be preserved.
7. Installs changed dependencies in `.deploy-tmp/node_modules.staging` with
   CPU-only, bounded settings:
   `ONNXRUNTIME_NODE_INSTALL=skip NODE_OPTIONS="--max-old-space-size=384" npm ci --omit=dev --no-audit --no-fund --maxsockets=2`.
   If the install cannot safely fit, the deployment aborts before the working
   application is modified.
8. Checks out the exact tested SHA in detached-HEAD mode.
9. Preserves the previous `node_modules` in `.deploy-tmp/node_modules.previous`
   until the new release passes its HTTPS check, then removes the preserved
   directory.
10. Restarts the existing PM2 process `expense-tracker` without recreating it.
11. Checks HTTPS readiness with 12 attempts, 5 seconds apart, and a 10-second
    request timeout. The probe verifies the TLS certificate and requires an
    exact HTTP 200 response.
12. On failure, restores the previous revision and its preserved dependencies
    without running `npm ci` again, restarts PM2, and re-checks HTTPS. A
    rollback is reported as verified only when all steps succeed; otherwise the
    log states that manual attention is required.

The limits can be tuned with `DEPLOY_MIN_FREE_DISK_KB`,
`DEPLOY_MIN_AVAILABLE_MEM_KB`, `DEPLOY_NPM_MAX_OLD_SPACE_MB`, and
`DEPLOY_NPM_MAX_SOCKETS`. The defaults target the t3.micro host.

The script only creates and removes the deployment-owned `.deploy-tmp`
directory. It does not overwrite `.env`, TLS certificates, the database, PM2
configuration, or integrations. It does not run `npm run ai:setup` and does not
change `AI_ENABLED`, so AI is not enabled automatically on EC2. Staged installs
set `ONNXRUNTIME_NODE_INSTALL=skip`, so ONNX Runtime does not download GPU
libraries.

The HTTPS liveness probe keeps curl's default certificate verification: the
endpoint must present a valid certificate for the host in `HEALTH_URL`, and only
an exact HTTP 200 is accepted. SSH host-key verification remains strict and is
configured independently.

## `DB_SSL_CA` for EC2/RDS

`DB_SSL_CA` is the optional path to a PEM CA bundle used for TLS connections to
MySQL. When set, `config/database.js` and `config/config.js` use
`rejectUnauthorized: true` and `verifyIdentity: true`.

On EC2, keep the existing `.env` and the existing CA file. If RDS TLS is used,
set an absolute path in the EC2 `.env`, for example:

```dotenv
DB_SSL_CA=/etc/ssl/certs/aws-rds-global-bundle.pem
```

Do not commit the CA file or `.env`. The sample in `.env.example` contains no
real credential or path that is specific to this deployment.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `Expected Node.js 22.x but found v...` | Configure the NodeJS plugin tool named `nodejs-22`. Do not switch the pipeline to the system Node.js. |
| `Tool type "nodejs" does not have an install ...` | The NodeJS plugin is missing or the tool name differs. |
| `Host key verification failed` | Provision and verify `C:\ProgramData\Jenkins\.ssh\known_hosts`. Never disable `StrictHostKeyChecking`. |
| `Permission denied (publickey)` | Check the `expense-tracker-ec2-ssh` credential, username `ubuntu`, and the private key. |
| `ECONNREFUSED 127.0.0.1:3306` | Start the local MySQL server used for tests. |
| `ER_ACCESS_DENIED_ERROR` | Recreate/regrant the local `expense_test` user. |
| `Focused test safety check failed` | Fix `TEST_DB_*`; the test database must be local, end in `_test`, and differ from `DB_NAME`. |
| `PM2 process 'expense-tracker' does not exist` | The deploy script only restarts an existing process. Restore the process manually before deploying. |
| `insufficient available memory for a safe dependency install` | Add or verify swap, free memory, or deliberately lower `DEPLOY_MIN_AVAILABLE_MEM_KB`. The live release is not modified. |
| `insufficient free disk for a safe staged dependency install` | Free disk space or grow the volume. Staging keeps the old and new `node_modules` until the HTTPS check passes. |
| `Staged dependency installation failed` | Inspect the npm failure and memory/disk. The live release and its `node_modules` were not modified. |
| `stale deployment workspace ... exists` | Inspect `.deploy-tmp`. Remove it manually only when no deployment is running and any preserved dependencies are no longer needed. |
| `HTTPS readiness check failed after bounded retries` | Inspect PM2 and the reverse proxy on EC2. The script will attempt to roll back. |

## Local validation without changing the Jenkins host

The Jenkins host's system Node.js can stay on v26. To validate the scripts with
Node.js 22 without installing anything globally:

```powershell
npx --yes node@22 scripts/ci/validate-node-version.js
npx --yes node@22 scripts/ci/run-focused-tests.js
bash -n scripts/deploy/remote-deploy.sh
```

The focused runner still requires the local test database and the
`TEST_DB_*` values described above.
