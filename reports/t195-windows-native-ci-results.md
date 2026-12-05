# t195 — Windows native CI: independent review and local verification record

Date: 2026-12-04. Workspace: `/data/qt-phase3/eac/wt/t194-probe-pid-r4`.

**Current status: scoped final static review complete; no outstanding blocker or Important finding. All 55 final Linux behavior tests, five syntax checks, and the built-in self-check passed. R5's complete wrapper remains exit 2 on document whitespace; the independent post-fix format/unchanged-lock round R6 passed with exit 0. Windows/Qt/PowerShell/Actions remain unrun.** Sections 3–6 retain the interim draft history; the append-only final update in §7 supersedes their pending statuses without rewriting historical evidence.

## 1. Scope, baseline and authority

The approved goal is a manual `workflow_dispatch` job on `windows-2022`, building the Qt application from the existing repository/full-commit lock and then running the actual PowerShell/Win32 A/B probe. The evidence kind is `source-rebuild`: it does not verify the original locked executable, and it does not prove painting, product correctness, or the cause of the missing-first-window symptom.

- Base and current HEAD: `06dff419c671a0826f94c87106fa0973c45db8ba`.
- Locked Qt source: `lbn2011/dsh-qt-app` at `1991826503f066ed26ab514bb6464ac24e090f0b`.
- CI toolchain: Node `22.19.0`, Qt `6.7.3`, `win64_msvc2019_64`, Visual Studio 2022 x64, Release, target `dsh-qt-app`, maximum two compiler jobs; `DSH_QT_WEBENGINE=OFF`.
- Approved design: [specification](/data/qt-phase3/eac/wt/t194-probe-pid-r4/docs/superpowers/specs/2026-12-04-windows-native-probe.md), SHA-256 `cca6f2718ff4b2630762a391d9d1b116e91248f765433326e4ee4709a655e312`.
- Execution plan: [plan](/data/qt-phase3/eac/wt/t194-probe-pid-r4/docs/superpowers/plans/2026-12-04-windows-native-probe.md), SHA-256 `9b2b3690ff1072217e3af3bd086499d238141fd2a71111dda2bbf80f542fe837`.
- Existing lock: [artifact/source lock](/data/qt-phase3/eac/wt/t194-probe-pid-r4/dsh-desktop/scripts/qt-artifacts.lock.json), SHA-256 `b6395029d912c4a3882b6757286168e1a84c4ed2e14d0e81ecf57d5855539dba` at the review snapshot.

The independent reviewer may edit only this report. The reviewer has not run tests, installed dependencies, built software, submitted commits, pushed, triggered Actions, or changed implementation files. Read-only source/log/hash inspection is not recorded as test execution. The pre-existing six probe-review changes remain owned by the earlier task and must be preserved.

## 2. Evidence boundaries and resource controls

The implementation lead ran the local test rounds; the independent reviewer reads the evidence and records it here. The execution context reported for successful test launches is Linux with Node `v26.13.1`, not the workflow's future Windows/Node `22.19.0` environment.

Each valid local round uses the shared lock `/data/qt-phase3/logs/verify.lock` with a 15-second acquisition bound, then a transient systemd service with CPU quota 50%, memory limit 384 MiB, swap disabled, task limit 64, runtime limit 90 seconds, and user/group `nobody`/`nogroup`. The retained manifests independently show:

```text
uid = 65534
cpu.max = 50000 100000
memory.max = 402653184
memory.swap.max = 0
pids.max = 64
```

A lock-acquisition or service-start failure is not a test failure. A Git preflight failure before `exec node` is not a failing regression assertion. Where a raw log lacks the command or OS exit status, this report preserves that gap instead of inventing a receipt.

## 3. Local execution ledger

### R0 — Git preflight refused; tests did not start

Evidence: [initial red log](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t195-helper-red.log), 1,757 bytes, SHA-256 `ccab90772ab3ec65a2a5872c5348c901e18bed32bfdf9f7fb3b3943e93365934`.

The Python wrapper attempted `git rev-parse HEAD` under the restricted test identity. Git returned status 128 with:

```text
fatal: detected dubious ownership in repository at '/data/qt-phase3/eac/wt/t194-probe-pid-r4'
```

The wrapper stopped before starting Node tests. Result: **preflight failure / not run**, not a behavioral red result. No test count is assigned to this attempt.

### R1 — Initial behavior red; original raw assertion output was lost

The lead's coordination receipt reports the initial helper suite produced **0 passed / 9 failed / 0 skipped**, duration **116.57774 ms**. The historical helper test SHA was `dc48548c4601065eef7e9b06d30efcdd5e49e43a5c802b01e76ef93426f64803`.

The intended helper-only command was:

```text
node --test --test-concurrency=1 reports/t188-evidence/windows-native-acceptance.selfcheck.mjs
```

**Evidence gap:** the original [behavior-red path](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t195-helper-red-behavior.log) was overwritten by a later `tee` after reusing a loaded transient service name. The retained 121-byte file, SHA-256 `c5023a36c867156895e21ad1759c2fd1d65e44517e00537298a5b24491ff187c`, contains only:

```text
Failed to start transient service unit: Unit t195-helper-red-behavior.service was already loaded or has a fragment file.
```

That retained content proves a later service-start failure; it is **not** the raw evidence of the nine failing assertions. The nine-failure result is attributed to the lead's earlier execution receipt. A current source hash must never be substituted for an uncaptured historical implementation hash. Exact wrapper text and historical OS exit status are pending the lead's supplemental receipt.

### R2 — Initial implementation green; superseded by later boundary edits

Evidence: [initial green log](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t195-helper-green-1.log), 5,212 bytes, SHA-256 `30bb4c8e3de1b104c54f0043c27f03c18191a7328f09e5757becdf91043a62d7`.

Retained Node result: **50 tests / 50 passed / 0 failed / 0 skipped / 0 cancelled**, duration **10281.972746 ms**. The manifest contains the actual UID, HEAD, Node version, cgroup values, and these source SHA-256 values:

| Source | SHA-256 at R2 |
| --- | --- |
| [Acceptance helper](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/windows-native-acceptance.mjs) | `b129d0b5be50fcdb34227419646040d292712d9979a55f67a8428ec4f8af243a` |
| [Helper selfchecks](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/windows-native-acceptance.selfcheck.mjs) | `dc48548c4601065eef7e9b06d30efcdd5e49e43a5c802b01e76ef93426f64803` |
| [A/B probe](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.mjs) | `4b843d38b3d41161abfb237b9192ec703d1108e62ea7671f2571490aef622ff7` |
| [Original probe selfchecks](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.selfcheck.mjs) | `4b792f5380a74d7042cb7de64a7883c4d4ad85b1f670b2040c1e7a050dff6507` |
| [Review selfchecks](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.review.selfcheck.mjs) | `7b1df1355a7bc0657c190f77106ff4d5f434386e80108788c35ee59ccb5c4e64` |

The test names show that all three selfcheck files executed. The complete expected suite command is:

```text
node --test --test-concurrency=1 reports/t188-evidence/first-window-ab.selfcheck.mjs reports/t188-evidence/first-window-ab.review.selfcheck.mjs reports/t188-evidence/windows-native-acceptance.selfcheck.mjs
```

The retained log does not include the full wrapper/argv or an explicit OS exit-code line; the command above records the suite scope, with exact invocation/order and exit receipt pending lead confirmation. These 50 passing cases certify only the R2 hashes, not the later implementation or expanded tests.

### R3 — Boundary regression red; raw assertions retained

Evidence: [boundary-red log](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t195-boundary-red-1.log), 4,560 bytes, SHA-256 `3410370b714c224a5056d1910fed0f7b3cb5c366388c480b645cd0c669ad0f8d`.

Retained result: **5 tests / 0 passed / 5 failed / 0 skipped / 0 cancelled**, duration **287.223939 ms**. Manifest HEAD is the baseline above and actual cgroup/UID values match §2. R3 helper SHA is still `b129d0b5be50fcdb34227419646040d292712d9979a55f67a8428ec4f8af243a`; expanded helper-test SHA is `57e9b14f4d7f443052863658cd368895896e5ef1656871afee82d014fa13d9d5`.

The five retained failures demonstrate:

1. Coercible non-string SHA pins/provenance were accepted (`Missing expected exception.`).
2. Equally missing A/B fields still passed (`'passed' !== 'failed'`, field `cwd`).
3. Unconfirmed or prematurely exited child state still passed (`'passed' !== 'failed'`).
4. Missing native schema or terminal state still passed (`'passed' !== 'failed'`).
5. A stale record could substitute for a missing fresh run record (CLI status `0 !== 1`).

Only the helper selfcheck file's five named boundary cases ran in this round. The retained log lacks the exact `--test-name-pattern` argv and wrapper/OS exit-code receipt; these are pending lead confirmation. Fixes are in progress and no later green result is implied here.

## 4. Independent static review — interim findings

Reviewed [workflow](/data/qt-phase3/eac/wt/t194-probe-pid-r4/.github/workflows/windows-native-probe.yml), [helper](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/windows-native-acceptance.mjs), [helper tests](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/windows-native-acceptance.selfcheck.mjs), and [cross-platform test changes](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.selfcheck.mjs). No additional tests were run by this reviewer.

At the interim snapshot, the workflow SHA is `415ccd8a447dfa794a466b97bda4737589d00e17cd3cbbdce544ebbdf40544a4`. The helper changes concurrently; the last read-only hash snapshot was `271887a89baa5bb8c2c480efee5f68c2fc29f5b3ee9b39feb75189f7e7c73623`. This is a review snapshot, not a passing-test manifest.

### F195-R1 — P2: equally missing A/B metadata can pass

Initial helper lines 44–59 compare both arms' `cwd` and `envOverrides` for equality but do not validate their existence/types. Deleting the same field from both otherwise valid arms leaves `undefined === undefined` in the equality check and can yield acceptance. Required fix: validate `cwd` as a string and `envOverrides` as a non-null, non-array object with string values in addition to comparing A/B settings. R3 retains a failing assertion for this class. Status: **pending final-source re-review and green evidence**.

### F195-R2 — P2: killed flag bypasses malformed child status

Initial helper lines 52–69 do not validate `child.exitCode`; when `killed === true`, the spontaneous-exit expression skips exit-code checks. Unknown strings/objects can therefore be normalized to `null` in safe output while the gate still passes. Required fix: validate numeric status and confirmed lifecycle, preserve the expected post-observation taskkill case, and reject premature/unconfirmed exits. R3 retains the related child-lifecycle failure. Status: **pending final-source re-review and green evidence**.

### F195-R3 — P2: malformed SHA types can bypass the intended strict boundary

Initial SHA checks use `RegExp.test` directly, permitting array coercion; a regex with `$` alone also permits a terminal line break. Required fix: require string type and exact length (40 for commit SHA, 64 for SHA-256) before the lowercase hexadecimal pattern, including provenance output fields. R3 retains the non-string regression failure. Status: **pending final-source re-review and green evidence**.

### Additional lead-owned boundary regressions

R3 also covers native schema/terminal-state completeness and stale-record reuse. A fresh per-run raw directory/record is needed so an old success can never be accepted for a new missing output. These are tracked as meaningful behavior tests, not merely source-text guards. Status: **pending final-source re-review and green evidence**.

## 5. Static constraints already observed

At the interim workflow snapshot:

- Trigger is only `workflow_dispatch`; runner is `windows-2022`; token permission is `contents: read`.
- Source repository/full SHA come from a constrained lock reader; checkout is independently compared with expected HEAD and credentials are not persisted.
- Build is direct native CMake with VS2022 x64, Qt `6.7.3`, WebEngine disabled, Release target `dsh-qt-app`, parallelism two. No TS/N-API build is introduced.
- Deployment calls `windeployqt --release --qmldir <source>/qml --dir <runtime>` and checks DLLs, Windows QPA plugin and QtQuick/Controls/Layouts directories.
- Real enumeration remains the original probe's `powershell.exe`/Win32 boundary; the future Windows workflow does not replace it with a synthetic record.
- `hidden`, `absent`, `uncertain` and other known diagnostic states are not visibility pass conditions. Partial/unavailable enumeration and inconsistent A/B data are intended to fail.
- Safe files are initialized before setup/build; upload uses `always()`, explicitly names only `summary.json` and `acceptance.log`, and retains them three days. No broad raw-directory upload is present.
- The two fake-child plumbing cases now use explicit `--enumerator none` and expect `disabled`. This removes their Linux-only `not-windows` assumption; it does not prove native Windows behavior.

These are static observations, not YAML validation, build success, deployed runtime success, or Actions execution.

## 6. Not run and remaining evidence gaps

- Windows, Windows PowerShell 5.1, actual Qt executable, C++ compilation/linking, `windeployqt`, native Win32 enumeration, and runner GUI/session behavior: **not run locally**.
- GitHub Actions: **not dispatched**; no remote CI pass is claimed.
- `actionlint`, a YAML parser and PowerShell parsing are unavailable in the local environment reported by the lead; no tool installation is authorized. Static reading is not parser validation.
- Product-wide `npm test` and its prerequisite TypeScript build: **not run by this CI-only task**. No stale disk/dependency observation is presented as a fresh product preflight.
- R1 raw assertion output was overwritten; preserve the gap and historical test SHA. Do not label the remaining service-start error as the nine-test red log.
- R0–R3 exact command wrappers and exit receipts need lead supplementation where absent from raw logs.
- Final syntax checks, expanded suite results, final source hashes, documentation update, final finding disposition and independent conclusion: **pending**.

## 7. Final append-only disposition

The implementation lead froze the executable code, supplied the final logs, and then repaired only the operational document's trailing blank line. The reviewer re-read the final implementation, tests, workflow, operational documentation and all three final logs. The draft above is retained as history; this section closes its pending review/test statuses. No implementation file or test was changed or executed by the independent reviewer.

### 7.1 Supplemental command/exit receipts for R0–R3

The following details were supplied in the implementation lead's final coordination receipt. They supplement the retained raw logs; they are not represented as lines recovered from the missing original R1 assertion log or from early logs that did not record wrappers.

| Attempt | Unit / command details supplied by lead | OS result and interpretation |
| --- | --- | --- |
| R0 | Initial Git preflight; exact historical wrapper not retained | Wrapper exit 1; inner `git rev-parse HEAD` exit 128; Node tests not started. |
| R1a | Initial helper-only behavior run, helper test SHA `dc48548c4601065eef7e9b06d30efcdd5e49e43a5c802b01e76ef93426f64803` | Exit 1; 0 passed / 9 failed / 0 skipped, 116.57774 ms, attributed to the lead's earlier execution receipt. Original raw assertions were lost. |
| R1b | Reused `t195-helper-red-behavior.service`; the later `tee` overwrote R1a's raw path | Exit 1 before tests; retained content is the already-loaded service error. This is a separate launch failure, not another nine-test run. |
| R2 | Unit `t195-helper-green-1`; Node argv below | Exit 0; retained raw manifest and 50 passing cases support the R2 hashes only. |
| R3 | Unit `t195-boundary-red-1`; Node argv below | Exit 1; retained raw assertions show 0 passed / 5 failed / 0 skipped. |

R2 actual Node argv, in lead-confirmed order:

```text
node --test --test-concurrency=1 reports/t188-evidence/windows-native-acceptance.selfcheck.mjs reports/t188-evidence/first-window-ab.selfcheck.mjs reports/t188-evidence/first-window-ab.review.selfcheck.mjs
```

R3 actual Node argv:

```text
node --test --test-concurrency=1 '--test-name-pattern=SHA pins|equally missing|a child must|missing native schema|CLI captures' reports/t188-evidence/windows-native-acceptance.selfcheck.mjs
```

The lead confirms the same shared-lock acquisition bound and hard resource settings from §2 for valid early launches. Their complete Python wrapper bodies were not preserved in the early raw logs; this remains a provenance gap rather than a reason to backfill them from a newer run.

### 7.2 R4 — Final manifest preflight failed on file permissions

Evidence: [first final attempt](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t195-final-1.log), 2,332 bytes, SHA-256 `dba50e7da7d725f436891b63cc458137357f5a05857528dd51f916beb5e116b8`.

Unit: `t195-final-1`. The raw wrapper prefix includes `--collect`, the shared `flock -w 15`, and all hard resource properties from §2. The actual manifest confirms UID 65534, Node `v26.13.1`, baseline HEAD and the expected cgroup values. Before any `RUN` test command, reading the new workflow for the source manifest raised:

```text
PermissionError: [Errno 13] Permission denied: '.github/workflows/windows-native-probe.yml'
```

The lead's receipt confirms wrapper exit 1. Result: **preflight failure / tests not run**. The lead corrected the new-file permissions before the next attempt; no passing assertion is attributed to R4.

### 7.3 R5 — Final code checks pass; complete wrapper exits 2 on document whitespace

Evidence: [second final attempt](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t195-final-2.log), 7,515 bytes, SHA-256 `560360b39138af517b35c0f85810b2885919cba7d3dd3cf8e0004faa0810c485`.

Unit: `t195-final-2`. The retained wrapper prefix is:

```text
flock -w 15 /data/qt-phase3/logs/verify.lock systemd-run --quiet --wait --pipe --collect --unit=t195-final-2 -p CPUQuota=50% -p MemoryMax=384M -p MemorySwapMax=0 -p TasksMax=64 -p RuntimeMaxSec=90 -p User=nobody -p Group=nogroup -p WorkingDirectory=/data/qt-phase3/eac/wt/t194-probe-pid-r4 python3 [this sequential verification program]
```

The bracketed Python-program description is exactly a placeholder in the retained log, not a fully preserved Python body. The log does retain every actual verification `RUN` and corresponding `EXIT`:

```text
node --check reports/t188-evidence/first-window-ab.mjs
node --check reports/t188-evidence/first-window-ab.selfcheck.mjs
node --check reports/t188-evidence/first-window-ab.review.selfcheck.mjs
node --check reports/t188-evidence/windows-native-acceptance.mjs
node --check reports/t188-evidence/windows-native-acceptance.selfcheck.mjs
node reports/t188-evidence/first-window-ab.mjs --self-check
node --test --test-concurrency=1 reports/t188-evidence/first-window-ab.selfcheck.mjs reports/t188-evidence/first-window-ab.review.selfcheck.mjs reports/t188-evidence/windows-native-acceptance.selfcheck.mjs
git -c safe.directory=/data/qt-phase3/eac/wt/t194-probe-pid-r4 diff --check
```

The five syntax checks, built-in self-check and complete three-file suite each exit 0. The suite result is **55 tests / 55 passed / 0 failed / 0 skipped / 0 cancelled**, duration **10104.309175 ms**. This includes the five boundary-regression cases that failed in R3; the final child-status test additionally covers private-string and object exit codes.

The subsequent document check returns:

```text
reports/t188-windows-first-window-ab-probe.md:284: new blank line at EOF.
EXIT: 2
VERIFICATION_EXIT=2
```

Therefore **the R5 wrapper as a whole failed with exit 2** even though the code's syntax, built-in and behavior tests passed. R6 below records the independent whitespace/lock recheck after a documentation-only correction; it does not rewrite R5 as exit 0.

Fresh local preflight in R5 reports `actionlint=None`, `pwsh=None`, `product_node_modules=False`, and `/data` free bytes `1026228224`. The old zero-free-space observation is not the current reason for product tests remaining unrun. No dependency installation or product-wide test/build was performed in this scope.

### 7.4 R6 — Separate document/format/lock verification passes

Evidence: [separate final format/provenance check](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t195-final-diff-1.log), 1,457 bytes, SHA-256 `c88c60cd24b66995429f944d714cdab5128f85eece30e60514a5af20dae1b404`.

Unit: `t195-final-diff-1`. The raw wrapper prefix uses the same hard limits, UID/group and lock, including `--collect`; actual cgroup values match §2. The retained checks are:

```text
new-files-format-check EXIT: 0
RUN: git -c safe.directory=/data/qt-phase3/eac/wt/t194-probe-pid-r4 diff --check
EXIT: 0
RUN: git -c safe.directory=/data/qt-phase3/eac/wt/t194-probe-pid-r4 diff --exit-code -- dsh-desktop/scripts/qt-artifacts.lock.json
EXIT: 0
VERIFICATION_EXIT=0
```

The implementation lead also confirms the outer command exit was 0. R6 is a format/provenance verification round; it did not rerun behavior tests. Final helper, helper-test and workflow hashes match R5 exactly. Only the operational document's trailing blank line was removed, changing its SHA-256 from the R5 manifest's `04d14a1de4d7dde75b381b5f9480073c9b240c4b561ed070c824ae14184b948c` to `d6bd806eb6e9ba5e290700763155e225902f665bb581fff9b2dfd7750a7421f1`.

### 7.5 Frozen-code and evidence manifest

The independent reviewer recomputed these file hashes with read-only metadata operations after reading the final sources. They match R5/R6 as applicable:

| File | Final SHA-256 |
| --- | --- |
| [Workflow](/data/qt-phase3/eac/wt/t194-probe-pid-r4/.github/workflows/windows-native-probe.yml) | `415ccd8a447dfa794a466b97bda4737589d00e17cd3cbbdce544ebbdf40544a4` |
| [Acceptance helper](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/windows-native-acceptance.mjs) | `4faab5d35f060130fa3692c55c6e41db834af2f91716cdded5305dab565c8c72` |
| [Helper selfchecks](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/windows-native-acceptance.selfcheck.mjs) | `0c1cead7c6bffa6897222f8aeb389f07ac0b1be8066487c1716be0a3902c1132` |
| [A/B probe](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.mjs) | `4b843d38b3d41161abfb237b9192ec703d1108e62ea7671f2571490aef622ff7` |
| [Original probe selfchecks](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.selfcheck.mjs) | `4b792f5380a74d7042cb7de64a7883c4d4ad85b1f670b2040c1e7a050dff6507` |
| [Review selfchecks](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.review.selfcheck.mjs) | `7b1df1355a7bc0657c190f77106ff4d5f434386e80108788c35ee59ccb5c4e64` |
| [Native enumerator](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/enum-top-level-windows.ps1) | `bc60dbd877a8418bef73c47ed2dc776943610d82281b9c4977645f3f6e86c3e8` |
| [Operational documentation](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-windows-first-window-ab-probe.md) | `d6bd806eb6e9ba5e290700763155e225902f665bb581fff9b2dfd7750a7421f1` |
| [Unchanged source/artifact lock](/data/qt-phase3/eac/wt/t194-probe-pid-r4/dsh-desktop/scripts/qt-artifacts.lock.json) | `b6395029d912c4a3882b6757286168e1a84c4ed2e14d0e81ecf57d5855539dba` |

The design hash remains `cca6f2718ff4b2630762a391d9d1b116e91248f765433326e4ee4709a655e312`. The progress plan is `0206c61525c7ff1d7a023c73e49634ef49959d80155d1de27e11489ad7ff5b9e` at R6 and may change when the lead checks the final review-completion box. A plan/progress-document hash is not a tested executable-code hash.

### 7.6 Final finding dispositions

- **F195-R1 closed.** Final helper lines 50–55 require a nonempty string `cwd`, a non-null/non-array `envOverrides` object with string values, string arguments and exact pipe stdio, after comparing the complete A/B settings at lines 47–49. Equally missing fields no longer satisfy acceptance. The matching R3 regression is green in R5.
- **F195-R2 closed.** Final helper lines 58–61 reject malformed exit codes and lifetimes; lines 82–83 require an integer confirmed exit, sufficient lifetime for the hold period, no spawn errors and no spontaneous nonzero failure. Expected taskkill after observation remains accepted. String/object/null exit and premature successful exit cases are green in R5.
- **F195-R3 closed.** Final helper lines 17–18 require string type, exact length and lowercase hexadecimal characters; source-pin validation and all emitted provenance SHA fields use those predicates at lines 20–36. Array coercion and terminal-line-break bypasses are statically excluded. The non-string and null-provenance regressions are green in R5.
- **Native completeness boundary closed in scope.** Final helper lines 72–80 require enumerator schema 3, consistent positive depth, arm/window metadata and nonempty untruncated samples, with first/last states consistent with first/last samples. Missing schema/terminal state fails and the regression is green in R5.
- **Stale-record boundary closed.** Final helper lines 151–152 create a new `run-*` directory for every native invocation, so an older root-level success cannot supply the next run's missing output. The actual helper CLI test substitutes only the external probe process and verifies safe output plus stale-record failure; it is green in R5 and is explicitly not native-Windows proof.
- **Non-Windows evidence stays honest.** Final helper lines 145–147 fail with the fixed native-platform reason without inventing an executable digest. The local refusal path still writes safe failure artifacts.

The final workflow still meets the static constraints in §5: manual Windows2022 job; constrained full source pin and checkout-HEAD verification; Qt6.7.3/MSVC2022 native build with WebEngine off and parallelism two; QML/Windows plugin deployment checks; actual existing PowerShell/Win32 probe; and exactly two safe artifact paths retained three days, including failure initialization. The final operational documentation accurately distinguishes source rebuild from original-candidate verification and diagnostic visibility from infrastructure acceptance.

### 7.7 Independent conclusion and remaining unverified scope

**No outstanding blocker or Important static finding was found in the scoped final change.** The three reported findings and two additional behavior boundaries are closed by final-source inspection and the lead's retained R5 test evidence. Linux syntax/built-in/55-case behavior verification passed; the separate document/format/unchanged-lock checks passed in R6. R0, R1b and R4 are launch/preflight failures; R3 is an intentional behavior-red round; R5 remains a wrapper exit 2 despite passing code checks. R1's lost raw assertions remain an explicit evidence gap.

Windows/PowerShell 5.1/Qt compilation and deployment, Win32 execution, runner GUI/session behavior, GitHub Actions parsing/execution, YAML/actionlint validation, original candidate validation, product-wide tests, painting and product-root-cause acceptance remain **unverified/not run**. Slow native enumeration, desktop/session observability, and version-specific Qt behavior must be assessed from the first authorized real Windows run. The local CLI boundary simulation does not prove any of them.

This review/report task changed only this report and did not run tests, install or build software, commit, push, dispatch Actions, or modify the current GUI service. Future commits/pushes/remote dispatch remain outside this task's authorization.
