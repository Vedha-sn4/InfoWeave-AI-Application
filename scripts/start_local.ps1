# Start both local backend (port 8000) and static frontend (port 5500)
# in separate PowerShell windows for zero-cost local development.
$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$BackendScript = Join-Path $PSScriptRoot "start_backend.ps1"
$FrontendDir = Join-Path $RepoRoot "frontend"

Write-Host "Launching InfoWeave AI backend window..." -ForegroundColor Cyan
Start-Process powershell -ArgumentList "-NoExit", "-ExecutionPolicy", "Bypass", "-File", "`"$BackendScript`""

Write-Host "Launching InfoWeave AI frontend window on http://127.0.0.1:5500 ..." -ForegroundColor Cyan
Start-Process powershell -ArgumentList "-NoExit", "-Command", "Set-Location '$FrontendDir'; python -m http.server 5500 --bind 127.0.0.1"

Write-Host "Done! Open http://127.0.0.1:5500 in your browser." -ForegroundColor Green
