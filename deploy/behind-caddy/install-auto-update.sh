#!/usr/bin/env bash
# Install the timer that runs auto-update.sh every minute. Run once on the server, as root:
#   bash /opt/cloud-memo/deploy/behind-caddy/install-auto-update.sh
# The updater is copied out of the code folder so a deploy cannot replace it while it runs;
# run this again after changing auto-update.sh. Remove with:
#   systemctl disable --now cloud-memo-update.timer
set -euo pipefail
APP_DIR=${APP_DIR:-/opt/cloud-memo}
install -m 700 "$APP_DIR/deploy/behind-caddy/auto-update.sh" /usr/local/sbin/cloud-memo-update

cat > /etc/systemd/system/cloud-memo-update.service <<EOF
[Unit]
Description=Deploy the followed branch of Cloud Memo if it moved
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
Environment=APP_DIR=$APP_DIR
ExecStart=/usr/local/sbin/cloud-memo-update
TimeoutStartSec=30min
EOF

cat > /etc/systemd/system/cloud-memo-update.timer <<EOF
[Unit]
Description=Check for a new Cloud Memo release every minute

[Timer]
OnBootSec=3min
OnUnitActiveSec=1min
RandomizedDelaySec=5
AccuracySec=10s

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now cloud-memo-update.timer
systemctl list-timers cloud-memo-update.timer --no-pager | head -3
