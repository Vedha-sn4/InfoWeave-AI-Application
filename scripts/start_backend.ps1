# Start InfoWeave AI FastAPI backend locally on port 8000.
# Runs entirely on your local PC (PostgreSQL + Qdrant + Ollama).
$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$BackendDir = Join-Path $RepoRoot "backend"
$PythonExe = Join-Path $BackendDir "venv\Scripts\python.exe"

if (-not (Test-Path $PythonExe)) {
    Write-Error "Virtual environment not found at $PythonExe. Run setup in README.md first."
}

Set-Location $BackendDir
Write-Host "Starting InfoWeave AI backend on http://127.0.0.1:8000 ..." -ForegroundColor Cyan
& $PythonExe -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
