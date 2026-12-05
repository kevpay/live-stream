#!/bin/sh
# Publish a test pattern (moving test card + 1 kHz tone) over SRT, exactly
# as OBS would, using the credentials in .env. Needs only Docker (ffmpeg runs
# inside the MediaMTX "-ffmpeg" image).
#
#   test/publish-test-pattern.sh [HOST] [DURATION_SECONDS]
#
# HOST defaults to host.docker.internal (the local stack's published SRT port).
# Set OVERRIDE_PASS / OVERRIDE_PASSPHRASE / OVERRIDE_TOKEN to test refusals.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
set -a; . "$root/.env"; set +a

host=${1:-host.docker.internal}
duration=${2:-600}
token=${OVERRIDE_TOKEN:-$STREAM_TOKEN}
pass=${OVERRIDE_PASS:-$PUBLISH_PASS}
passphrase=${OVERRIDE_PASSPHRASE-$SRT_PASSPHRASE}

url="srt://$host:8890?streamid=publish:$token:$PUBLISH_USER:$pass&pkt_size=1316&latency=500000"
if [ -n "$passphrase" ]; then url="$url&passphrase=$passphrase&pbkeylen=32"; fi

exec docker run --rm --name live-stream-test-publisher \
	--add-host=host.docker.internal:host-gateway \
	--entrypoint ffmpeg bluenviron/mediamtx:1.22.1-ffmpeg \
	-hide_banner -loglevel warning -re \
	-f lavfi -i "testsrc2=size=1280x720:rate=30" \
	-f lavfi -i "sine=frequency=1000:sample_rate=48000" \
	-t "$duration" \
	-c:v libx264 -preset veryfast -tune zerolatency -pix_fmt yuv420p -b:v 2500k -g 60 -keyint_min 60 \
	-c:a aac -b:a 128k -ar 48000 \
	-f mpegts "$url"
