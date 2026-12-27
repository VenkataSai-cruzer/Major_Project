# One-command lab server setup (Windows PowerShell). Run from repo root:
#   powershell -ExecutionPolicy Bypass -File scripts\lab-server-setup.ps1
# Optional: $env:LAB_SUBNET_CIDRS="192.168.10.0/24"; $env:PORT="4000"
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "ERROR: Install Node.js 20+ first: https://nodejs.org" -ForegroundColor Red; exit 1
}
$port = if ($env:PORT) { $env:PORT } else { "4000" }

Write-Host "==> Installing packages (one time, needs internet)"
npm ci
Write-Host "==> Building frontend + backend"
npm run build

if (-not (Test-Path "backend\.env")) {
  Write-Host "==> Creating backend\.env"
  $secret = node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
  @"
NODE_ENV=production
PORT=$port
JWT_SECRET=$secret
JWT_ISSUER=proctify
JWT_AUDIENCE=proctify-web
BCRYPT_ROUNDS=12
ALLOWED_ORIGINS=http://localhost:$port
COOKIE_SECURE=false
LAB_SUBNET_CIDRS=$($env:LAB_SUBNET_CIDRS)
"@ | Set-Content "backend\.env"
  Write-Host "    Edit backend\.env: LAB_SUBNET_CIDRS = lab IP range,"
  Write-Host "    ALLOWED_ORIGINS = http://<server-LAN-IP>:$port"
}

Write-Host "==> Allow the port through Windows Firewall (run PowerShell as Admin if this fails)"
try {
  New-NetFirewallRule -DisplayName "Proctify Lab Server" -Direction Inbound -LocalPort $port -Protocol TCP -Action Allow -ErrorAction Stop | Out-Null
  Write-Host "    Firewall rule added for port $port"
} catch {
  Write-Host "    Could not add firewall rule automatically. Add it manually (docs/DEPLOYMENT.md)."
}

Write-Host "==> Done. Start:  npm start --workspace=backend"
Write-Host "    Check:  http://<server-LAN-IP>:$port/api/health"
Write-Host "    Auto-start on boot: Task Scheduler steps in docs/DEPLOYMENT.md"
