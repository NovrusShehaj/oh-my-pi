# Personal fork native CI prerequisite

The redaction PR #1 at `58a704f7740fd2c0bb259c52b91de8da607ea3ed` saw five
failing test jobs in run 52932026540. The native addon job explicitly reported
that no matching main cache existed and used the latest npm release instead.
The JavaScript trace snapshot reader expects a JSON string, and the Rust
implementation at both the base and PR head exposes a string. The reported
parser failure therefore indicates a native API mismatch is plausible, not
that the metadata redaction change caused the failures. The base's native
CI run was cancelled before these suites ran. A matched build is required
to establish whether the failures also occur at the exact base.

This fork now blocks native-dependent PR validation before the mismatched
npm fallback. It does not change upstream CI, relax the version sentinel,
modify shell execution, silently skip required native tests, or enable a new
build runner. Independent non-native jobs can still run. The failed prerequisite
means CI is explicitly incomplete, not that the patch passed or failed its
native-dependent tests.

A source-matched build using the repository's declared Bazel 9.2.0 and
Rust nightly-2026-12-14 configuration, plus the matching Bun 1.5.0, is still
needed on an approved disposable build environment. Validate the base and
the PR against that exact artifact and repeat the five failed test jobs.
No published addon should substitute for this evidence.

For the follow-up PR, the shell gate was tested with synthetic cache metadata
for the exact, missing, prefix-only, and inconsistent cache cases. The local
Mac has stable Homebrew Rust rather than the pinned nightly and no Bazel
toolchain, so a matched native build or actual Linux verification has not
been performed. No host configuration, new paid runner or live agent was used.
