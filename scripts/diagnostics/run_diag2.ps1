$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)

Push-Location $repoRoot
try {
    node (Join-Path $repoRoot 'diagnose_node_pw.js')
} finally {
    Pop-Location
}
