$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)

# Application configuration (including JWT_SECRET) is loaded from .env by app.js.
Write-Host "Starting app from $repoRoot"

Push-Location $repoRoot
try {
    & node (Join-Path $repoRoot 'app.js')
} finally {
    Pop-Location
}
