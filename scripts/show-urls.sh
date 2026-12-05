#!/bin/sh
# Print the viewer URL and the OBS SRT URL from .env (default: the .env next
# to this repo; or pass a path). The OBS URL contains the publish password and
# the SRT passphrase: do not paste it anywhere public.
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
echo "OBS > Settings > Stream > Service: Custom..., Server (keep private):"
echo "  srt://$DOMAIN:8890?streamid=publish:$STREAM_TOKEN:$PUBLISH_USER:$PUBLISH_PASS&passphrase=$SRT_PASSPHRASE&pbkeylen=32&latency=500000&pkt_size=1316"
echo "  (leave Stream Key empty)"
