# Start a FREE Cloudflare Quick Tunnel exposing ONLY local FastAPI port 8000.
# Ollama (11434) and PostgreSQL (5432) remain strictly private on localhost.
#
# Install cloudflared free: winget install --id Cloudflare.cloudflared
$ErrorActionPreference = "Stop"

if (-not (Get-Command cloudflared -ErrorAction SilentlyContinue)) {
    Write-Host "cloudflared is not installed. Install it free with:" -ForegroundColor Yellow
    Write-Host "  winget install --id Cloudflare.cloudflared" -ForegroundColor White
    exit 1
}

Write-Host "Starting secure HTTPS tunnel to http://127.0.0.1:8000 ..." -ForegroundColor Cyan
Write-Host "Copy the https://*.trycloudflare.com URL shown below into Vercel env var INFOWEAVE_API_URL." -ForegroundColor Yellow
Write-Host "Also add your Vercel URL to CORS_ORIGINS in backend/.env and set API_ACCESS_KEY." -ForegroundColor Yellow
cloudflared tunnel --url http://127.0.0.1:8000
