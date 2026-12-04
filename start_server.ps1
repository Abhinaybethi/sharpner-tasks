param([switch]$Background)
if ($Background) {
    $p = powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process node -ArgumentList 'app.js' -WorkingDirectory 'C:\Users\abhin\Personal\sharpner-tasks\expense-tracker' -WindowStyle Hidden"
    Write-Output "Server started with PID: $($p.Id)"
} else {
    Write-Output "Use -Background to start in background"
}
