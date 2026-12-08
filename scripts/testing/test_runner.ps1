$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)

$env:TEST_DB_HOST = '127.0.0.1'
$env:TEST_DB_PORT = '3306'
$env:TEST_DB_NAME = 'expense_tracker_test'
$env:TEST_DB_USER = 'expense_test'
$env:TEST_DB_PASSWORD = '1234'
$env:AUTH_RATE_LIMIT_MAX = '10000'
$env:AUTH_RATE_LIMIT_WINDOW_MS = '900000'

Push-Location $repoRoot
try {
    & node --test
} finally {
    Pop-Location
}
