#!/usr/bin/env bash
# One-command lab server install (Linux). Run from repo root:
#   LAB_SUBNET_CIDRS=192.168.10.0/24 bash scripts/lab-install.sh
set -euo pipefail
cd "$(dirname "$0")/.."

command -v node >/dev/null || { echo "ERROR: Install Node.js 20+ first: https://nodejs.org"; exit 1; }
NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
[ "$NODE_MAJOR" -ge 20 ] || { echo "ERROR: Node.js 20+ needed, found $(node -v)"; exit 1; }

echo "==> Installing packages (one time, needs internet)"
npm ci

echo "==> Building frontend + backend"
npm run build

if [ ! -f backend/.env ]; then
  echo "==> Creating backend/.env"
  SECRET=$(node -e "console.log(require('crypto').randomBytes(48).toString('hex'))")
  cat > backend/.env <<EOF
NODE_ENV=production
PORT=${PORT:-4000}
JWT_SECRET=$SECRET
JWT_ISSUER=proctify
JWT_AUDIENCE=proctify-web
BCRYPT_ROUNDS=12
ALLOWED_ORIGINS=${ALLOWED_ORIGINS:-http://localhost:${PORT:-4000}}
COOKIE_SECURE=false
LAB_SUBNET_CIDRS=${LAB_SUBNET_CIDRS:-}
EOF
  echo "    Edit backend/.env: set LAB_SUBNET_CIDRS to your lab IP range"
  echo "    and ALLOWED_ORIGINS to http://<server-LAN-IP>:${PORT:-4000}"
fi

echo "==> Done. Start the server with:"
echo "    npm start --workspace=backend"
echo "    Then open http://<server-LAN-IP>:${PORT:-4000}/api/health"
echo "    Auto-start on boot: see docs/DEPLOYMENT.md (systemd unit)."
