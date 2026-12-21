#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
# including ports, remain AGPLv3; serving them over a network requires releasing their source.

# Whether a workflow's scheduled run has anything to test, as a step output:
# `run=false` when main is still at the commit the workflow's last scheduled
# run tested, or changed since only outside the given path prefixes; else
# `run=true`. A failure there was already reported on that commit. A cancelled
# run tested nothing, so it is passed over.
#
#   nightly-changed.sh <workflow file> [path prefix...] >> "$GITHUB_OUTPUT"
#
# Needs GH_TOKEN (actions: read, contents: read) and GH_REPO.
set -euo pipefail

workflow="$1"
shift

last=$(gh run list --repo "$GH_REPO" --workflow "$workflow" --event schedule \
  --branch main --limit 20 --json databaseId,headSha,conclusion \
  --jq "[.[] | select(.databaseId != $GITHUB_RUN_ID)
    | select(.conclusion == \"success\" or .conclusion == \"failure\")][0].headSha // \"\"")

if [ -z "$last" ]; then
  echo "run=true"
  exit 0
fi
if [ "$last" = "$GITHUB_SHA" ]; then
  echo "::notice::Nothing to test: main is still at ${last:0:10}, which the last night's run tested." >&2
  echo "run=false"
  exit 0
fi
if [ "$#" -eq 0 ]; then
  echo "run=true"
  exit 0
fi

compare=$(gh api "repos/$GH_REPO/compare/$last...$GITHUB_SHA")
# The compare API lists at most 300 files: a longer list counts as a change.
if [ "$(jq '.files // [] | length' <<<"$compare")" -ge 300 ]; then
  echo "run=true"
  exit 0
fi
while read -r file; do
  for prefix in "$@"; do
    if [[ "$file" == "$prefix"* ]]; then
      echo "run=true"
      exit 0
    fi
  done
done < <(jq -r '.files // [] | .[].filename' <<<"$compare")

echo "::notice::Nothing to test: nothing this workflow reads changed since ${last:0:10}, which the last night's run tested." >&2
echo "run=false"
