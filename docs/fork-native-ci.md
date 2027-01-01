# Personal fork native CI prerequisite

## Why a green CI result is not enough

The original redaction draft #1 at `58a704f7740fd2c0bb259c52b91de8da607ea3ed`
had five failing test jobs in run 52932026540. The native addon job reported
that no matching main cache existed and used the latest npm release.
This makes a native API mismatch plausible; it does not establish that
the redaction patch caused the failure. The base's native CI run was
cancelled before these suites ran.

After staging upstream commit
`ec57302d1316dac599fd11610135eebd3095c6b1`, the sync draft #3 CI run
[53067704177](https://github.com/NovrusShehaj/oh-my-pi/actions/runs/53067704177)
was green but still used the published npm fallback rather than a
source-built Linux addon. Green tests against this fallback are not
exact-source native validation.

## Fail-closed policy

For personal-fork PRs, the existing native job must have a cache hit with
both the exact expected and matched keys, and the expected key must have
the full native-input SHA-256 suffix. Empty hashes, stale prefix matches,
inconsistent cache outputs and npm fallbacks cannot satisfy the gate.
This checks GitHub Actions cache metadata, not cryptographic build
attestation. The existing native load smoke check remains mandatory
afterward. If the upstream key format changes, update the gate and tests
together.

The gate runs immediately after cache restore and before the existing
release-addon fallback, so an invalid prerequisite deliberately blocks
the dependent test jobs. Independent jobs may still run: this is
incomplete validation, neither a pass nor a finding of a code regression.
Upstream CI elsewhere, version sentinels and release flow are unchanged.
No runner is added and no build or workflow dispatch is performed by
this gate. The inherited PR branch filters cover `main` and `omp2`,
not this temporary integration target; local synthetic tests are
therefore necessary until the PR is retargeted after the sync review.

## Verified and remaining evidence

An isolated macOS ARM64 build at the exact staged upstream baseline
succeeded with pinned Bun 1.5.0 and Rust nightly-2026-12-14; 33 focused
native tests passed. That binary only demonstrates macOS validation at
that source revision (and feature branches with identical native inputs).
It is not a Linux artifact or proof of the older redaction draft's
exact revision.

A source-matched Linux build requires the repository's declared Bazel
9.2.0 and Rust nightly-2026-12-14 configuration and Bun 1.5.0 in an
approved disposable build environment. Validate the base and review
head using the matching artifact, and repeat the relevant suites.
A release addon must not substitute for that evidence.

Run `bash scripts/ci-require-source-matched-addon.test.sh` to verify the
gate's synthetic exact-key and rejected-cache cases. It neither loads
nor downloads a native addon and does not access credentials.
