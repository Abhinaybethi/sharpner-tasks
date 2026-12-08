$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)

$env:TEST_DB_HOST = '127.0.0.1'
$env:TEST_DB_PORT = '3306'
$env:TEST_DB_NAME = 'expense_tracker_test'
$env:TEST_DB_USER = 'expense_test'
$env:TEST_DB_PASSWORD = '1234'

Write-Host "Running diagnostic with TEST_DB_PASSWORD=$env:TEST_DB_PASSWORD"

Push-Location $repoRoot
try {
    node (Join-Path $repoRoot 'diagnose_test_db.js')
} finally {
    Pop-Location
}
