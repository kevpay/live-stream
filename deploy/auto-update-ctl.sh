#!/bin/sh
# Control the auto-redeploy timer on the server.
#
#   deploy/auto-update-ctl.sh pause    # e.g. on event day; survives reboots
#   deploy/auto-update-ctl.sh resume
#   deploy/auto-update-ctl.sh status   # paused?, next run, last run's log
#   deploy/auto-update-ctl.sh run      # check for an update now
set -eu
PAUSE_FILE=${PAUSE_FILE:-/var/lib/live-stream/auto-update.paused}

case ${1:-status} in
	pause)
		mkdir -p "$(dirname "$PAUSE_FILE")"
		date -u +"paused %Y-%m-%dT%H:%M:%SZ" >"$PAUSE_FILE"
		echo "Auto-update paused ($PAUSE_FILE). Resume with: $0 resume"
		;;
	resume)
		rm -f "$PAUSE_FILE"
		echo "Auto-update resumed."
		;;
	status)
		if [ -e "$PAUSE_FILE" ]; then echo "Pause: PAUSED ($(cat "$PAUSE_FILE"))"; else echo "Pause: not paused"; fi
		enabled=$(systemctl is-enabled live-stream-update.timer 2>/dev/null) || enabled=${enabled:-not installed}
		active=$(systemctl is-active live-stream-update.timer 2>/dev/null) || true
		echo "Timer: $enabled, $active"
		systemctl list-timers live-stream-update.timer --no-pager || true
		echo
		echo "Last runs:"
		journalctl -u live-stream-update.service -n 20 --no-pager -o short-iso || true
		;;
	run)
		systemctl start live-stream-update.service
		journalctl -u live-stream-update.service -n 10 --no-pager -o short-iso
		;;
	*)
		echo "usage: $0 pause|resume|status|run" >&2
		exit 2
		;;
esac
