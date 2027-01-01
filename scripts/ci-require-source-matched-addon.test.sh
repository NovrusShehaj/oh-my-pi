#!/usr/bin/env bash
set -euo pipefail
gate="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/ci-require-source-matched-addon.sh"
prefix=natives-linux-x64-v2-
key=${prefix}0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
other=${prefix}ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff

EXPECTED="$key" EXACT=true MATCHED="$key" bash "$gate"
count=1
reject() {
  local label=$1 expected=$2 exact=$3 matched=$4
  if EXPECTED="$expected" EXACT="$exact" MATCHED="$matched" bash "$gate" >/dev/null; then
    echo "Gate accepted invalid cache metadata: $label" >&2
    exit 1
  fi
  count=$((count + 1))
}

reject missing "$key" '' ''
reject prefix "$key" false "$other"
reject mismatched-exact "$key" true "$other"
reject empty-key '' true ''
reject missing-matched "$key" true ''
reject false-exact-same-key "$key" false "$key"
reject missing-exact-same-key "$key" '' "$key"
reject uppercase-exact "$key" TRUE "$key"
reject prefix-only "$prefix" true "$prefix"
reject truncated-hash "${key%?}" true "${key%?}"
reject malformed-hash "${key%?}g" true "${key%?}g"
reject wrong-key-version "natives-linux-x64-v1-${key#"$prefix"}" true "natives-linux-x64-v1-${key#"$prefix"}"
reject trailing-whitespace "$key " true "$key "
echo "$count native cache gate checks passed"
