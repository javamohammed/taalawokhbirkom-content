#!/usr/bin/env bash
# Rebuilds content.json on top of the latest main and pushes it if it changed.
# Runs in GitHub Actions only: it discards local changes.
set -euo pipefail
[ "${CI:-}" = "true" ] || { echo "publish.sh runs in CI only" >&2; exit 1; }

git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"

# Another run may push between our fetch and our push; start over when it does.
for attempt in 1 2 3; do
  git fetch --quiet origin main
  git reset --quiet --hard origin/main
  node scripts/update-content.mjs
  if git diff --quiet -- content/content.json; then
    echo "Nothing to commit"
    exit 0
  fi
  git add content/content.json
  git commit --quiet -m "Update episodes"
  if git push origin HEAD:main; then
    exit 0
  fi
  echo "Push rejected (attempt $attempt)"
done
echo "Could not push after 3 attempts" >&2
exit 1
