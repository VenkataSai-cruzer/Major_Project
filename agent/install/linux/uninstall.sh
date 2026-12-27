#!/usr/bin/env bash
# Uninstall SecureAssess Lab Agent (sudo). Also revoke the computer in
# Admin > Infrastructure so its credential dies.
set -euo pipefail
if [ "$(id -u)" -ne 0 ]; then echo "Run with sudo." >&2; exit 1; fi
systemctl disable --now secureassess-lab-agent 2>/dev/null || true
rm -f /etc/systemd/system/secureassess-lab-agent.service
systemctl daemon-reload
rm -rf /opt/secureassess-lab-agent /etc/secureassess-lab-agent
echo "Lab Agent removed. Revoke this computer in Admin > Infrastructure to kill its credential."
