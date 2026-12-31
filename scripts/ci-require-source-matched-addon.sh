#!/usr/bin/env bash
# CI-only native provenance gate; checks metadata, never loads or runs an addon.
set -euo pipefail
expected=${EXPECTED:-}
matched=${MATCHED:-}
if [[ "${EXACT:-}" != true || -z "$expected" || "$matched" != "$expected" ]]; then
  echo "::error title=Native validation blocked::No source-matched native addon cache is available for this fork PR. A matching native build is required; release or unmatched cached addons are not valid evidence."
  exit 1
fi
echo "Native validation prerequisite satisfied: exact source cache key."
