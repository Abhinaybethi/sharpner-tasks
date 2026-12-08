param([switch]$Background)

$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)

if ($Background) {
    $p = Start-Process node -ArgumentList 'app.js' -WorkingDirectory $repoRoot -WindowStyle Hidden -PassThru
    Write-Output "Server started with PID: $($p.Id)"
} else {
    Write-Output "Use -Background to start in background"
}
