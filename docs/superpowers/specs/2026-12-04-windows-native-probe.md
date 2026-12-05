# Windows native first-window acceptance

Date: 2026-12-04. Approved by the user: manual Windows acceptance (plan A), then **build the pinned source commit** after the original artifact became unavailable.

## Goal and evidence boundary

Add a root GitHub Actions workflow, triggered only by `workflow_dispatch`, that builds the Qt host from `dsh-desktop/scripts/qt-artifacts.lock.json` and runs the actual PowerShell/Win32 A/B probe on `windows-2022`. This is a new build from pinned source, not verification of the original candidate executable. Window visibility is diagnostic output, not a pass/fail condition. Painting and the product root cause remain unproved.

The original upstream run `45888369048` is cancelled and its artifact list is empty; there are no upstream releases. Local same-name ZIPs do not match the lock hash. Do not update the lock or silently select another binary.

## Build and execution

Use Node `22.19.0`, Qt `6.7.3` with `win64_msvc2019_64`, Visual Studio 2022 x64, Release, target `dsh-qt-app`, maximum two compiler jobs. Checkout exactly the repository and full commit in the existing lock, and verify checkout HEAD. Build CMake directly; the host can create its QML window without TypeScript, the Node backend, or the N-API Markdown addon. This workflow does not claim their acceptance.

Deploy into a runner temporary directory with `windeployqt --release --qmldir <source>/qml`, including the platform and QML plugins; verify `platforms/qwindows.dll` and the executable. Use the `windows` platform and software Quick rendering for the native window surface. Keep these environment variables identical in both probe arms. Run the existing probe with `--require-enumerator`, identical executable/arguments/environment, two arms, a bounded observation period, and a process timeout.

Run syntax checks, the built-in self-check, both existing selfcheck suites, and the acceptance helper suite before native acceptance. Existing fake-child plumbing tests must explicitly disable enumeration, avoiding Linux-specific assumptions on Windows.

## Results and failure policy

Keep raw records and captured probe stdout/stderr in runner temporary storage only. Upload only an explicit safe directory containing an allowlisted JSON summary and a fixed-format log, retention three days, including on failure. Never copy raw records, titles, process rows, argv, environment values, native stderr, paths, or exception messages into these outputs.

The summary contains validated source/EAC/executable SHA values; fixed evidence kind `source-rebuild`; probe exit status; each arm's child exit status, sampling and enumeration status, class counts, first-main-window time, and final state. Unknown strings and malformed data become a fixed failure reason. Non-Windows payloads, wrong schema, missing/duplicate arms, inconsistent A/B metadata, no samples, failed/truncated enumeration, and a nonzero probe exit must fail. Hidden, absent, or uncertain window observations may pass the infrastructure gate when native enumeration actually completed; none proves application correctness.

## Scope and authorization

Preserve the previous probe repairs and unrelated files. No product build/install changes, lock changes, dependency installation on this server, commits, pushes, workflow dispatches, deployment, or current GUI service changes. Locally run meaningful tests serially under verified CPU 50%, memory 384 MiB, swap 0, task limit 64, and a 90-second service runtime. Windows execution is deferred until the workflow is published and explicitly triggered by the user. An independent agent records every local test round and reviews the final change.
