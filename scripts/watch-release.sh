#!/usr/bin/env bash
# Waits for the 18:00 GMT release, then checks the feed every minute until
# today's episode is in content.json, or until 18:45.
#
# GitHub starts scheduled runs up to 6 hours late, so the workflow starts this
# script several times during the day and one of them is ready before 18:00.
set -uo pipefail
cd "$(dirname "$0")/.."

at() { date -u -d "today $1" +%s; }
now() { date -u +%s; }

release=$(at "${RELEASE_TIME:-18:00}")
stop=$(at "${STOP_TIME:-18:45}")
interval=${POLL_SECONDS:-60}
max_wait=$((5 * 3600)) # a GitHub job may last 6 hours at most

if [ "$(now)" -ge "$stop" ]; then
  echo "The release window is over; one normal update."
  exec bash scripts/publish.sh
fi

wait=$((release - $(now)))
if [ "$wait" -gt "$max_wait" ]; then
  echo "Too early to wait for the release; a later run will."
  exit 0
fi
if [ "$wait" -gt 0 ]; then
  echo "Waiting $wait seconds for the release."
  sleep "$wait"
fi

# An episode published up to 30 minutes before the release time counts as today's.
since=$(date -u -d "@$((release - 1800))" +%Y-%m-%dT%H:%M:%S)
released() {
  SINCE=$since node -e '
    const { episodes } = JSON.parse(require("fs").readFileSync("content/content.json", "utf8"));
    process.exit(episodes.some((e) => (e.publishedAt ?? "") >= process.env.SINCE) ? 0 : 1);'
}

updated=1
while [ "$(now)" -lt "$stop" ]; do
  if bash scripts/publish.sh; then
    updated=0
    if released; then
      echo "Today's episode is in the app."
      exit 0
    fi
  fi
  sleep "$interval"
done
echo "No new episode today."
exit "$updated" # fails only when no check at all succeeded
