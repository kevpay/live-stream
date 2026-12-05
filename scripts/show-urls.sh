#!/bin/sh
# Print the viewer URL and both OBS upload settings (SRT, RTMPS) from .env (default: the .env next
# to this repo; or pass a path). The OBS settings contain the publish password
# and the SRT passphrase: do not paste them anywhere public.
#
#   scripts/show-urls.sh [path/to/.env]
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
env_file=${1:-"$root/.env"}
[ -r "$env_file" ] || { echo "cannot read $env_file" >&2; exit 1; }
set -a; . "$env_file"; set +a

echo "Viewer URL (share with parents):"
echo "  https://$DOMAIN/$STREAM_TOKEN/"
echo
ingest=${INGEST_HOST:-}
ingest=${ingest:-ingest.$DOMAIN}

echo "OBS upload, option 1: SRT over UDP 8890 (preferred where UDP is allowed)"
echo "  OBS > Settings > Stream > Service: Custom..."
echo "  Server:     srt://$DOMAIN:8890?streamid=publish:$STREAM_TOKEN:$PUBLISH_USER:$PUBLISH_PASS&passphrase=$SRT_PASSPHRASE&pbkeylen=32&latency=500000&pkt_size=1316"
echo "  Stream Key: (leave empty)"
echo
echo "OBS upload, option 2: RTMPS over TCP 443 (for networks that block UDP)"
echo "  OBS > Settings > Stream > Service: Custom..."
echo "  Server:     rtmps://$ingest:443/$STREAM_TOKEN?user=$PUBLISH_USER&pass=$PUBLISH_PASS"
echo "  Stream Key: (leave empty)"
echo
echo "Both contain the publish password: keep them private."
