$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)

$env:DB_HOST = '127.0.0.1'
$env:DB_PORT = '3306'
$env:DB_USER = 'expense_app'
$env:DB_PASSWORD = 'locally_configured_password'
$env:TEST_DB_HOST = '127.0.0.1'
$env:TEST_DB_PORT = '3306'
$env:TEST_DB_NAME = 'expense_tracker_test'
$env:TEST_DB_USER = 'expense_test'
$env:TEST_DB_PASSWORD = 'locally_configured_test_password'
$env:AUTH_RATE_LIMIT_MAX = '10000'
$env:AUTH_RATE_LIMIT_WINDOW_MS = '900000'

Push-Location $repoRoot
try {
    & node --test
} finally {
    Pop-Location
}
