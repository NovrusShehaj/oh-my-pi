#!/usr/bin/env bash
# CI-only native provenance gate; checks metadata, never loads or runs an addon.
set -euo pipefail
expected=${EXPECTED:-}
matched=${MATCHED:-}
# hashFiles() returns an empty string when no inputs match. A prefix-only
# cache key is not a source identity even if cache-hit reports true.
if [[ ! "$expected" =~ ^natives-linux-x64-v2-[0-9a-f]{64}$ || \
      "${EXACT:-}" != true || "$matched" != "$expected" ]]; then
  echo "::error title=Native validation blocked::No exact, valid source-matched native addon cache key is available for this fork PR. A matching native build is required; release or unmatched cached addons are not valid evidence."
  exit 1
fi
echo "Native validation prerequisite satisfied: exact source cache key (metadata only)."
