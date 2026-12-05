#!/bin/sh
# Pull-based auto-redeploy. Run by live-stream-update.timer about once a minute.
#
# - Fetches origin/<branch> over HTTPS without credentials.
# - Does nothing unless there is a new commit.
# - Fast-forward only: refuses (and logs why) if the checkout is on another
#   branch, has local changes to tracked files, or has diverged.
# - Skips while a stream is being published, so a push never interrupts a
#   live event. It retries on the next run.
# - Never touches .env or branding/ (both untracked/ignored; git refuses to
#   overwrite untracked files, and this script never cleans or resets).
# - Paused while the pause file exists (see deploy/auto-update-ctl.sh).
# - Builds images that compose.yaml builds locally (e.g. the custom Caddy),
#   then recreates the containers.
# - Remembers the last successfully deployed commit (STATE_FILE). If a deploy
#   fails (e.g. an image build error), the next run retries it even though
#   the checkout is already at origin/<branch>.
#
# Output goes to the journal: journalctl -u live-stream-update.service
set -eu

REPO_DIR=${REPO_DIR:-$(cd "$(dirname "$0")/.." && pwd)}
BRANCH=${BRANCH:-main}
REMOTE=${REMOTE:-origin}
PAUSE_FILE=${PAUSE_FILE:-/var/lib/live-stream/auto-update.paused}
STATE_FILE=${STATE_FILE:-/var/lib/live-stream/deployed-rev}
COMPOSE=${COMPOSE:-docker compose}

log() { echo "auto-update: $*"; }

cd "$REPO_DIR"

if [ -e "$PAUSE_FILE" ]; then
	log "paused ($PAUSE_FILE exists); not checking for updates"
	exit 0
fi

# Never prompt for credentials: the public repo is fetched anonymously.
export GIT_TERMINAL_PROMPT=0
if ! git fetch --quiet "$REMOTE" "$BRANCH"; then
	log "ERROR: git fetch $REMOTE $BRANCH failed; will retry next run"
	exit 1
fi

local_rev=$(git rev-parse HEAD)
remote_rev=$(git rev-parse "$REMOTE/$BRANCH")
mkdir -p "$(dirname "$STATE_FILE")"
deployed_rev=$(cat "$STATE_FILE" 2>/dev/null || true)
if [ -z "$deployed_rev" ] || ! git cat-file -e "$deployed_rev^{commit}" 2>/dev/null; then
	# First run of this version: the running stack is the current checkout.
	deployed_rev=$local_rev
	echo "$deployed_rev" >"$STATE_FILE"
fi
if [ "$local_rev" = "$remote_rev" ] && [ "$deployed_rev" = "$local_rev" ]; then
	log "up to date at $(git rev-parse --short HEAD)"
	exit 0
fi

current_branch=$(git symbolic-ref --quiet --short HEAD || echo "(detached)")
if [ "$current_branch" != "$BRANCH" ]; then
	log "REFUSED: checkout is on '$current_branch', not '$BRANCH'; nothing done"
	exit 1
fi
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
	log "REFUSED: local changes to tracked files; nothing done:"
	git status --short --untracked-files=no | sed 's/^/auto-update:   /'
	exit 1
fi
if ! git merge-base --is-ancestor HEAD "$REMOTE/$BRANCH"; then
	log "REFUSED: local $BRANCH ($(git rev-parse --short HEAD)) has diverged from $REMOTE/$BRANCH ($(git rev-parse --short "$REMOTE/$BRANCH")); nothing done"
	exit 1
fi

# Is a stream being published right now? Asked from inside the Caddy
# container, over the internal Docker network, with the same CDN secret Caddy
# already uses. No port or endpoint is added, nothing is exposed publicly,
# and MediaMTX logs at most a "session created (CDN)" line with no IP.
#   exit 0 -> playlist exists -> live
#   exit 1 -> 404 or MediaMTX down -> not live
#   other  -> could not tell -> treat as live (skip, retry next run)
stream_state() {
	if [ -z "$($COMPOSE ps --status running -q caddy 2>/dev/null)" ]; then
		echo "not-running"
		return
	fi
	set +e
	$COMPOSE exec -T caddy sh -c \
		'wget -q -T 5 -O /dev/null --header "Authorization: Bearer $HLS_CDN_SECRET" "http://mediamtx:8888/$STREAM_TOKEN/index.m3u8"' \
		>/dev/null 2>&1
	rc=$?
	set -e
	case $rc in
		0) echo "live" ;;
		1) echo "offline" ;;
		*) echo "unknown($rc)" ;;
	esac
}

state=$(stream_state)
case $state in
	offline | not-running) ;;
	*)
		log "SKIPPED: stream state is '$state'; update to $(git rev-parse --short "$REMOTE/$BRANCH") deferred to a later run"
		exit 0
		;;
esac

# Everything that changed since the last successful deploy (this includes a
# previous update whose deploy step failed).
changed=$(git diff --name-only "$deployed_rev" "$REMOTE/$BRANCH")

# git silently overwrites *ignored* files (like .env or branding/*) when a
# new commit adds a file at the same path. Refuse instead.
clobber=""
for f in $(git diff --name-only --diff-filter=A HEAD "$REMOTE/$BRANCH"); do
	if [ -e "$f" ] && ! git ls-files --error-unmatch -- "$f" >/dev/null 2>&1; then
		clobber="$clobber $f"
	fi
done
if [ -n "$clobber" ]; then
	log "REFUSED: the update would overwrite local untracked/ignored files:$clobber; nothing done"
	exit 1
fi
log "deploying $(git rev-parse --short "$deployed_rev") -> $(git rev-parse --short "$REMOTE/$BRANCH") (stream: $state)"
echo "$changed" | sed 's/^/auto-update:   changed: /'

if [ "$local_rev" != "$remote_rev" ] && ! git merge --ff-only --quiet "$REMOTE/$BRANCH"; then
	log "ERROR: fast-forward failed (an untracked file may be in the way); nothing deployed"
	exit 1
fi

# Single config files are bind-mounted into the containers; git replaces
# files rather than editing them in place, so containers keep seeing the old
# file. Recreate the containers when any service config changed. Pulled
# images are pinned in compose.yaml; locally built ones are (re)built first,
# while the old containers keep running, so a failed build changes nothing.
if echo "$changed" | grep -qE '^(compose\.yaml|caddy/|mediamtx/)'; then
	if ! $COMPOSE build --quiet; then
		log "ERROR: image build failed; old containers left running; will retry next run"
		exit 1
	fi
	$COMPOSE up -d --force-recreate --remove-orphans
	log "deployed with container recreate"
else
	# Static page files (www/) are a directory mount: live immediately.
	$COMPOSE up -d --remove-orphans
	log "deployed (no service config changed)"
fi

echo "$remote_rev" >"$STATE_FILE"
