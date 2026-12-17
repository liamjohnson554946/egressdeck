#!/usr/bin/env bash
set -Eeuo pipefail

REPOSITORY=${1:-}
if [[ ! $REPOSITORY =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*/[A-Za-z0-9][A-Za-z0-9_.-]*$ ]]; then
  echo 'Usage: install-panel.sh OWNER/REPOSITORY' >&2
  exit 2
fi
if [[ $(id -u) -ne 0 ]]; then echo 'Run this installer as root.' >&2; exit 3; fi
. /etc/os-release
case ${ID:-} in debian|ubuntu) ;; *) echo 'Only Debian and Ubuntu are supported.' >&2; exit 4 ;; esac
ARCH=$(dpkg --print-architecture)
case $ARCH in amd64|arm64) ;; *) echo 'Only amd64 and arm64 are supported.' >&2; exit 5 ;; esac
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y ca-certificates curl gnupg tar
install -d -m 0755 /etc/apt/keyrings
curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --batch --yes -o /etc/apt/keyrings/nodesource.gpg
chmod a+r /etc/apt/keyrings/nodesource.gpg
printf 'deb [arch=%s signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_20.x nodistro main\n' "$ARCH" > /etc/apt/sources.list.d/nodesource.list
apt-get update
apt-get install -y nodejs
node --version | grep -Eq '^v(20|2[1-9])\.' || { echo 'Node.js 20 or newer is required.' >&2; exit 6; }
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
curl -fsSL --proto =https --tlsv1.2 "https://github.com/$REPOSITORY/archive/refs/heads/main.tar.gz" -o "$TMP/source.tar.gz"
install -d -m 0755 /opt/egressdeck /var/lib/egressdeck
tar -xzf "$TMP/source.tar.gz" --strip-components=1 -C /opt/egressdeck
chmod 0755 /opt/egressdeck /opt/egressdeck/server.mjs
cat > /etc/systemd/system/egressdeck.service <<'UNIT'
[Unit]
Description=EgressDeck local VPS control panel
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=root
WorkingDirectory=/opt/egressdeck
Environment=PORT=8780
Environment=PANEL_LOCAL_DEPLOY=1
Environment=PANEL_DATA_DIR=/var/lib/egressdeck
ExecStart=/usr/bin/node /opt/egressdeck/server.mjs
Restart=on-failure
RestartSec=3
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNIT
chmod 0644 /etc/systemd/system/egressdeck.service
systemctl daemon-reload
systemctl enable --now egressdeck.service
systemctl is-active --quiet egressdeck.service
echo 'EgressDeck is running on 127.0.0.1:8780.'
echo 'From your computer, open an SSH tunnel:'
echo '  ssh -N -L 8780:127.0.0.1:8780 root@YOUR_VPS_IP'
echo 'Then open http://127.0.0.1:8780 and create the permanent panel login.'
