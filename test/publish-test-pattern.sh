#!/bin/sh
# Publish a test pattern (moving test card + 1 kHz tone, 720p30, 2500 kbps)
# the way OBS would, using the credentials in .env. Needs only Docker (ffmpeg
# runs inside the MediaMTX "-ffmpeg" image).
#
#   test/publish-test-pattern.sh [HOST] [DURATION_SECONDS]            # SRT
#   PROTO=rtmps test/publish-test-pattern.sh [HOST] [DURATION_SECONDS] # RTMPS on 443
#
# SRT:   HOST defaults to host.docker.internal (the local stack's SRT port).
# RTMPS: HOST defaults to INGEST_HOST from .env, else ingest.<DOMAIN>. For a
#        local stack set LOCAL=1 so HOST resolves to this machine.
# Set OVERRIDE_PASS / OVERRIDE_PASSPHRASE / OVERRIDE_TOKEN to test refusals.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
set -a; . "$root/.env"; set +a

proto=${PROTO:-srt}
duration=${2:-600}
token=${OVERRIDE_TOKEN:-$STREAM_TOKEN}
pass=${OVERRIDE_PASS:-$PUBLISH_PASS}
passphrase=${OVERRIDE_PASSPHRASE-$SRT_PASSPHRASE}

case $proto in
	srt)
		host=${1:-host.docker.internal}
		url="srt://$host:8890?streamid=publish:$token:$PUBLISH_USER:$pass&pkt_size=1316&latency=500000"
		if [ -n "$passphrase" ]; then url="$url&passphrase=$passphrase&pbkeylen=32"; fi
		format=mpegts
		;;
	rtmps)
		ingest=${INGEST_HOST:-}
		host=${1:-${ingest:-ingest.$DOMAIN}}
		# Same URL as OBS's "Server" field (stream key empty).
		url="rtmps://$host:443/$token?user=$PUBLISH_USER&pass=$pass"
		format=flv
		;;
	*) echo "PROTO must be srt or rtmps" >&2; exit 2 ;;
esac

add_host="--add-host=host.docker.internal:host-gateway"
if [ "${LOCAL:-0}" = 1 ]; then add_host="$add_host --add-host=$host:host-gateway"; fi

# shellcheck disable=SC2086
exec docker run --rm --name live-stream-test-publisher $add_host \
	--entrypoint ffmpeg bluenviron/mediamtx:1.22.1-ffmpeg \
	-hide_banner -loglevel "${FFMPEG_LOGLEVEL:-warning}" -re \
	-f lavfi -i "testsrc2=size=1280x720:rate=30" \
	-f lavfi -i "sine=frequency=1000:sample_rate=48000" \
	-t "$duration" \
	-c:v libx264 -preset veryfast -tune zerolatency -pix_fmt yuv420p -b:v 2500k -g 60 -keyint_min 60 \
	-c:a aac -b:a 128k -ar 48000 \
	-f "$format" "$url"
