# CI

[中文](CI.zh-CN.md)

| Trigger | Core | GUI | Mobile |
| --- | --- | --- | --- |
| PR targeting `main`/`develop`, or push to either branch | Core/Web `cargo check`: Linux x64 and Windows x64 | Windows x64 frontend build and Rust check | Android ARM64 frontend build and Rust check |
| Push to `releases/**`, or manual dispatch | Linux x64 musl and Windows x64 MSVC binaries | Windows x64 NSIS installer | Android arm64-v8a APK |

Test runs the CI script tests, fmt, clippy, Cargo.lock validation, Linux x64
network tests and Windows x64 Web tests. Full mode also checks each `easytier`
feature except `macos-ne`.

These workflows skip draft PRs. Path and duplicate content checks can skip
ordinary builds and Rust jobs. The result jobs are `core-result`, `gui-result`,
`mobile-result`, and `test`. Ordinary pushes do not cancel full builds.

PR dashboard builds run only for frontend, Core configuration, schema, or
build configuration changes. Ordinary branch pushes build the dashboard.
Full Core builds pass the dashboard to the Linux job to compile `easytier-web-embed`.

## Manual releases

Run Core, GUI and Mobile at the same commit. Supply their successful full run
IDs and the version tag to Release. It creates a draft at the validated commit.
The two ZIPs keep a platform directory with `easytier-core` and `easytier-cli`;
Linux includes the embedded Web binary. The Windows installer and Android APK
are standalone downloads. `SHA256SUMS` and `manifest.json` describe these four
assets. The manifest uses the latest component run timestamp, not the release
workflow's clock.

Android uses the checked-in Gradle release keystore. It requires no extra
repository secret and is not a private signing identity for this fork.

## Manual-only workflows

On `main`, Nightly dispatches missing full builds and waits for Core, GUI,
Mobile and Test, retrying failures once. Run Nightly Release separately to
publish the current main commit to the rolling `nightly` prerelease. It needs
a published version as a changelog baseline. Nightly Retry takes a failed
first-attempt manual main run ID.

Docker, Go, JavaScript Hosts, Nix and OHOS also require manual dispatch.
