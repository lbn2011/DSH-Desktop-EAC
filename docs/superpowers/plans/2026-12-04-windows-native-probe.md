# Windows native first-window acceptance implementation plan

> **For AI workers:** use executing-plans, implementing sequentially with a final independent review. Track steps using the checkboxes below.

**Goal:** Deliver a manual Windows CI job that builds the pinned Qt host and produces privacy-bounded native probe evidence.

**Architecture:** A root workflow owns checkout/build/deployment; one dependency-free Node helper resolves the lock and validates/projects probe records into safe artifacts. Existing probe behavior remains unchanged; its fake-child tests use an explicit enumerator setting.

**Stack:** GitHub Actions, Windows Server 2022, PowerShell, Node 22.19.0, Qt 6.7.3, CMake/MSVC.

**Spec:** [Approved design](../specs/2026-12-04-windows-native-probe.md).

## Global constraints

Manual `workflow_dispatch` only; no remote triggering or commits/pushes in this session. Keep the existing lock and six probe-review files. New source builds must never be labelled original-candidate verification. Use only a fixed safe artifact directory; no raw diagnostics in artifacts. Local tests use CPU 50%, memory 384 MiB, swap 0, pids 64, runtime 90 seconds, and the shared verification lock.

## Review Focus

- A native failure or missing record still produces safe failure evidence and fails the job.
- Private strings nested in otherwise valid JSON cannot reach JSON/log artifacts.
- No samples, partial enumeration, duplicate arms, or inconsistent A/B settings cannot produce acceptance.
- Source pin selection cannot accept malformed SHAs or another repository; the checkout is independently verified.
- Windows selfchecks cannot accidentally depend on `not-windows`, and deployed Qt must have platform/QML runtime plugins.

## Files and interfaces

- Create `.github/workflows/windows-native-probe.yml`: manual Windows job, pinned checkout, bounded native build, safe upload.
- Create `reports/t188-evidence/windows-native-acceptance.mjs`: `sourcePin(lock)`, `summarizeNativeProbe(payload, provenance)`, and CLI `pin` / `run`.
- Create `reports/t188-evidence/windows-native-acceptance.selfcheck.mjs`: meaningful behavior tests for pins, projection, failures and CLI output.
- Modify `reports/t188-evidence/first-window-ab.selfcheck.mjs`: explicit disabled enumeration in two fake-child plumbing cases.
- Extend `reports/t188-windows-first-window-ab-probe.md`: operation, evidence limits and failure interpretation.
- Create `reports/t195-windows-native-ci-results.md`: agent-written test commands, versions/hashes, resource evidence, failures/gaps and independent review.

### Task 1: Safe native-acceptance report and cross-platform checks

- [x] Write failing tests first. Hand-build schema-3 Windows records; inject private strings into titles, paths, argv and unknown strings. Assert no private strings appear in output. Assert hidden/absent states can pass; enumeration failure, no samples, non-Windows input, duplicate arms, modified A/B settings, missing runtime record and malformed source pins fail.
- [x] Run `node --test --test-concurrency=1 reports/t188-evidence/windows-native-acceptance.selfcheck.mjs` under the hard limits; expect failed assertions because the helper is not present. Use dynamic import in the test so missing implementation is an assertion, not an import crash.
- [x] Implement `sourcePin(lock)` returning exactly `{ repository, commit }`, constrained to the existing repository/full SHA. Implement `summarizeNativeProbe(payload, provenance)` returning only fixed/validated strings, booleans and numeric fields. Implement CLI `pin` and `run`; capture native output, never echo it, save only safe JSON/log. `run` fails on non-Windows before spawning.
- [x] Make fake-child tests explicitly pass `--enumerator none`; expect reason `disabled` rather than `not-windows`. Keep the separate native enum tests intact.
- [x] Run the helper tests and both existing suites; expected no failures. Record actual counts, not a hardcoded Windows count.

### Task 2: Workflow and operational documentation

- [x] Create only the manual workflow on `windows-2022`, timeout 45 minutes, contents read. Read the source pin, checkout and verify it; install Qt and MSVC environment, CMake Release x64 target with `--parallel 2`, deploy via windeployqt, verify native plugin paths.
- [x] Run syntax checks and all three selfcheck files, then the native helper. Pass provenance SHAs and runner-temporary raw/safe paths without interpolating user-controlled shell code. Use `always()` for safe artifact upload, retention three days, never broad globs over raw storage.
- [x] Update the operational report with manual invocation and evidence limits. Validate YAML/Actions expressions with actionlint if available; otherwise explicitly report that validation gap rather than equating a text search with workflow execution.
- [x] Final syntax/selfchecks under hard limits, independent final review and agent-written test record. Fix material findings with a failing regression first and rerun the complete probe suite. Keep the implementation uncommitted; do not dispatch the workflow.

## Progress and deviations

No task completion is implied by this plan. Keep an execution ledger and raw local logs. The no-commit authorization overrides skill commit/cleanup defaults; retain records while changes are uncommitted. Product-wide `npm test` requires dependencies and a separate build; report any preflight refusal accurately. Windows/PowerShell execution is not available on this Linux host.
