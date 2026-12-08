$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)

Push-Location $repoRoot
try {
    node (Join-Path $repoRoot 'check_authplugins.js')
} finally {
    Pop-Location
}
