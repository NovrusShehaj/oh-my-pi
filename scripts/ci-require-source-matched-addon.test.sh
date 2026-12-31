#!/usr/bin/env bash
set -euo pipefail
gate="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/ci-require-source-matched-addon.sh"
EXPECTED=key EXACT=true MATCHED=key bash "$gate"
for case in missing prefix inconsistent empty; do
  case "$case" in
    missing) expected=key exact='' matched='';;
    prefix) expected=key exact=false matched=old;;
    inconsistent) expected=key exact=true matched=wrong;;
    empty) expected='' exact=true matched='';;
  esac
  if EXPECTED="$expected" EXACT="$exact" MATCHED="$matched" bash "$gate" >/dev/null; then
    echo "Gate accepted invalid cache metadata: $case" >&2
    exit 1
  fi
done
echo "5 native cache gate checks passed"
