#!/usr/bin/env bash
# Install SecureAssess Lab Agent on one student lab PC (run once, with sudo).
#   sudo ./install.sh http://192.168.1.10:4000 LAB1-001.XXXXXXXXXXXX
# After this, updates come automatically from the lab server.
set -euo pipefail

SERVER_URL="${1:?Usage: sudo ./install.sh <server-url> <enrollment-code>}"
CODE="${2:?Usage: sudo ./install.sh <server-url> <enrollment-code>}"
INSTALL_DIR="/opt/secureassess-lab-agent"
CONFIG_DIR="/etc/secureassess-lab-agent"

if [ "$(id -u)" -ne 0 ]; then
  echo "Run with sudo: sudo ./install.sh <server-url> <enrollment-code>" >&2
  exit 1
fi
NODE="$(command -v node || true)"
if [ -z "$NODE" ]; then
  echo "Node.js 18+ was not found. Install Node.js LTS first, then run this installer again." >&2
  exit 1
fi

SOURCE_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
echo "Installing SecureAssess Lab Agent to $INSTALL_DIR ..."
mkdir -p "$INSTALL_DIR" "$CONFIG_DIR"
cp "$SOURCE_DIR/package.json" "$INSTALL_DIR/"
cp -r "$SOURCE_DIR/src" "$INSTALL_DIR/"
cp -r "$SOURCE_DIR/install" "$INSTALL_DIR/"
chmod 700 "$CONFIG_DIR"

echo "Enrolling this PC with the lab server..."
"$NODE" "$INSTALL_DIR/src/cli.js" enroll --server "$SERVER_URL" --code "$CODE" --config-dir "$CONFIG_DIR"
chmod 600 "$CONFIG_DIR/config.json"

cat > /etc/systemd/system/secureassess-lab-agent.service <<EOF
[Unit]
Description=SecureAssess Lab Agent
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=$NODE $INSTALL_DIR/src/cli.js run --config-dir $CONFIG_DIR
Restart=always
RestartSec=5
# Graphical session is needed to open the exam window; run in the lab
# user's session via a user service if your distro isolates displays.
Environment=DISPLAY=:0

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now secureassess-lab-agent
echo ""
echo "Done. This PC is enrolled and the Lab Agent is running."
echo "Status: systemctl status secureassess-lab-agent"
