#!/bin/sh
# Install and enable the auto-redeploy timer. Run as root on the server, from
# a git clone of the public repository at /opt/live-stream (see README,
# "Auto-redeploy").
set -eu
REPO_DIR=/opt/live-stream
cd "$REPO_DIR"

[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || { echo "$REPO_DIR is not a git clone; see README" >&2; exit 1; }
url=$(git remote get-url origin)
case $url in
	https://*) ;;
	*) echo "origin must be the public repo over https:// (is: $url)" >&2; exit 1 ;;
esac
[ -f .env ] || { echo "$REPO_DIR/.env missing" >&2; exit 1; }

install -m 0644 deploy/live-stream-update.service /etc/systemd/system/
install -m 0644 deploy/live-stream-update.timer /etc/systemd/system/
mkdir -p /var/lib/live-stream
systemctl daemon-reload
systemctl enable --now live-stream-update.timer
echo "Enabled. Status: deploy/auto-update-ctl.sh status"
