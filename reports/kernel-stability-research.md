# DSH 稳定性研究报告：内核缺口与壳层可做的事

- 初版：2026-11-03；**复核修订：2026-11-06**
- 研究对象：`deepseek-ai/deepseek-harness` @ `ce7073d512`（master）
- 工作克隆：`/data/EAC-Desktop/.research/deepseek-harness`（未提交，仅研究用）
- EAC 侧参照：`/data/EAC-Desktop` @ `f97635e8`（钉内核 `dsh-v0.2.1-rc.2`）

---

## 0. 结论（先给三句）

1. **内核（deepseek-harness）本身不是薄弱环节**：`packages` 下非测试 `.ts` 共 3,023 个文件 / 498,404 行（含 `apps` 为 3,536 / 607,190；连测试一起 1,179,294 行），2,020 个测试文件，2,652 篇工程笔记，80+ 子系统文档，4 篇事故复盘（postmortem），还带一份自写的《防御性模式·血泪规则》。绝大多数稳定性契约是明写的、有测试锁的。本次审计仍挖出 13 条缺口，但 12 条是"契约有、某个调用点漏套"的类型；只有 K1 一条属于"机制本身缺失"。
2. **EAC 真正能自己掌控的稳定性提升在壳层**，而壳层该怎么做，内核仓里已经有一份官方答案：`apps/desktop`（`@deepseek-ai/dsh-desktop`，Electron 壳，v0.2.2-alpha.2，191 个测试）+ `apps/desktop-host`（598 行）。EAC 此前审计出的"退出关不掉、更新状态卡死、启动失败无诊断"，官方壳里全都有对应实现（`quit-confirmation.ts`、`fatal-recovery.ts`、`startup-error.ts`、`update-journal.ts`、`host-process.ts` 的退出升级阶梯）。**注意：那是 Electron 壳，接口与运行模型和 EAC 的 Rust/Tauri 壳不同，只能照设计思想，不能照搬代码。**
3. **内核层的缺口受红线约束**：EAC 不改 `@deepseek-ai/*` 已装包源码。所以内核缺口只能走"上游报/提 PR"或"patch-deps 打补丁"两条路；后者正是此前审计里被判为"补丁僵尸化风险最高"的机制。**建议顺序：先把壳层对齐官方设计（纯新增、零风险），再决定内核缺口是上报还是打补丁。**

### 0.1 复核修订记录（2026-11-06）

初版有三处**结论性错误**，本版已改。列出来是因为它们本身说明了"版本收益清单"这类论断有多容易想当然：

| # | 初版说法 | 复核结果 |
| --- | --- | --- |
| R1 | rc.5 收益里有 `fix(desktop): bound diagnostic shutdown`，对 EAC"正对症" | **错**。`36dce6b596` 只改 `apps/desktop/src/*`、`apps/desktop-host/src/fatal-diagnostic.ts`、`apps/desktop/docs/diagnostics/*`、`packages/boot/app-boot/README*`。修的是内核自带 Electron 壳的关停，与 EAC 的 Rust/Tauri 壳**没有任何关系**，不构成升级收益。 |
| R2 | rc.5 收益里有 `fix(compaction): retry oversized summaries with smaller prefixes` | **错**。`e54b1326f8` 根本不在 rc.5（`git merge-base --is-ancestor e54b1326f8 dsh-v0.2.1-rc.5` 为假），它在 rc.5 之后落地，又于 2026-10-23 被 `3081c71bab` "Revert ..."（merge `92b011e57c`）撤销。**一个上线两天就被自己撤掉的补丁，不该写进"升级收益"。** |
| R3 | K2 是"剩余消息永久滞留"的缺陷 | **错**。`docs/subsystems/core.md:386` 明写 reject 丢弃已 claim 的批次是**契约**："claimed messages omitted by the final decision remain removed"。真实后果是"被丢弃"，不是"滞留"。残留问题收窄且降级（见 K2）。 |

另有 2 处定级过重、2 处表述过宽、1 处统计口径错，均已在对应条目与本版正文修正（K5、K8、K9、§2 统计）。

---

## 1. 方法与边界

- 只读审计。**未运行** `pnpm install` / build / tsc / vitest（遵守项目资源硬限制：此前构建曾致服务器 CPU 100% 需重启）。
- 本机无 ripgrep，全部用 `grep -rn` / `find` / `sed` 定位。
- 分两轮：第一轮 6 路并行子代理（生命周期 / 子进程 / 传输 / 持久化 / 资源 / 启动），只有前两路产出；后四路失败，重试 40 分钟无产出后终止，改由我逐个 `grep` 直接查证。
- **核验状态标注**：本文所有行号我都亲自用 `sed -n` 或 `grep -n` 复核过两遍（初版一次、复核一次），不是子代理转述。
- **能力边界**：本报告是静态审计，没有运行时复现。凡"后果"均为从代码路径推导，未经故障注入验证。

---

## 2. 基线：内核已经做对的稳定性资产

这些不是客套，它们决定了"哪些地方不用再花力气"。

| 面 | 证据 |
| --- | --- |
| 退出收尾反向执行 + 失败聚合而非吞掉 | `packages/core/agent-loop/src/index.ts:505-544`，`throwCollectedFailures` |
| teardown 幂等 memo（并发销毁只跑一次） | `index.ts:498` `disposing ??= (async () => {...})()` |
| 崩溃后补写中断的 turn/step | `packages/core/session/src/repair.ts:60-96`、`agent-loop/src/index.ts:802` |
| 进程级 fail-loud：未捕获异常/未处理 rejection 统一诊断后退出，且给终端 2s 归还窗口 | `packages/boot/app-boot/src/index.ts` `installFailLoud`、`FAIL_LOUD_RELEASE_TIMEOUT_MS = 2_000` |
| 诊断用 `util.inspect` 而非 `err.stack`（保留 code/syscall/path/cause 链） | 同上，注释明确写了理由 |
| `/api` 浏览器信任栅栏：防 DNS rebinding，按 Host 判定，`trustedHosts` 严格校验为裸 authority | `packages/client/connection/src/api-request-trust.ts:53,121` |
| 原子写：随机 tmp + rename + fsync 目录 | `packages/storage/storage-json/src/atomic.ts:25-34`、`per-record-unit.ts:217` |
| 外部 runner 的销毁有界 | `packages/subagent/subagent-codex/src/run.ts:405`、`subagent-acp/src/run.ts:390`（`AbortSignal.timeout(disposeGraceMs)`） |
| POSIX 进程树终止有升级阶梯 | `packages/subprocess/subprocess-local/src/spawn.ts:352-368` SIGTERM→graceMs→SIGKILL |
| spill 文件私有权限 + 独占创建 | `subprocess-local/src/output.ts:203-215`（O_EXCL、0600、0700） |
| 每 owner 并发上限 10、spill 缓存按字节精确截尾 | `jobs-local/src/index.ts:218-225`、`output.ts:160-183` |
| 沙箱失败分类先于 denial 判定；探测超时必须正有限 | `packages/sandbox/src/diagnostics.ts:65-87`、`sandbox-local/src/index.ts:196-200,508` |

**结论**：内核的防御性工程水平明显高于 EAC 壳层。缺口集中在"某一个调用点忘了套上已有的机制"。

---

## 3. 已确认的稳定性缺口（13 条）

### P1

**K1. 销毁路径的 `whenIdle()` 无任何时间上限** — 唯一一条属于"机制缺失"而非"没接上"的。
- `packages/core/agent-loop/src/index.ts:511-520`：`machine.cancel({kind:'disposed'},{keepInbox:!ready})` 之后 `await machine.whenIdle()`。
- `whenIdle()` 实现（`packages/core/agent-loop/src/agent.ts:253-258`）是 `do { await activityDone } while (activity !== this.activityDone)` —— 纯粹等 driver promise，**没有 timeout、没有 race**。
- driver 的收敛依赖每个工具在 await 点主动观察 signal（契约 `packages/core/tools/src/contracts.ts:66-69` 是协作式的）。
- 同形无界：`packages/subagent/subagent/src/manager.ts:1136` → `:1171 await idle`。
- 讽刺之处：同仓的外部 runner 已经用 `AbortSignal.timeout(disposeGraceMs)` 做了有界化，本地 driver 反而没有。
- 后果：任何一个不观察 signal 的工具 / 插件 adapter，就能让会话关闭、agent 释放、子代理收尾**永久挂住**，用户侧表现为"点了关闭没反应"，只能 kill -9。EAC 的"退出关不掉"**可能**叠在这条上（未复现，属推测）。
- 修法：teardown 的 whenIdle 加 `disposeGraceMs` 上限；超时后强制收尾并显式抛出"未能收敛"；让 `cancel()` 返回可 await 的收敛句柄。

### P2

**K3. `compactNow` 的 catch-all 把所有降级压成 'busy'** — `packages/compaction/compaction-basic/src/index.ts:440-458`。外层 `catch` 无条件 `throw new ManualCompactionError('busy', 'manual compaction requires an idle agent with no waking queued work', { cause: error })`，而它包住的正是 `agent.runMaintenance(...)` —— 内层 `'cancelled'`（`:442-446`）与 `region.ts:279-299` 的 `'changed'/'summary'/'commit'/'persistence'` 全部被降级成 busy。违背 `docs/subsystems/compaction.md:99` 与 `tool-cordis/src/api-catalog.ts:736` 的公开承诺（后者明写会给出 "busy, agent-cancellation, changed-span, summarization/shrink, commit-stage, or persistence failures"）。其中 `'commit'` 最危险：历史可能已被部分改写（`region.ts:246-249`），用户却只看到"忙"。**这是本次唯一一条"代码明确违背自己文档承诺"的缺口。**

**K4. 悬空的 compaction/start 锁没有恢复路径** — 判锁 `region.ts:300-320`（`assertCompactionInactive`：只要没有更晚的 end-seed 边界就抛 busy）。崩溃修复 `packages/core/session/src/repair.ts` 的 `openTurnClosers` 只处理 `turn/start|turn/end|step/start|step/end`（`default: break` 在 `:75` 与 `:146`），resume 只追加 closers（`agent-loop/src/index.ts:802`），不会新增 `session/end-seed`。后果：一次崩溃就让该会话**永久失去压缩能力**，直到上下文溢出才暴露。

**K6. Windows 终止只发 taskkill，丢弃结果且无 `child.kill()` 兜底** — `spawn.ts:112-124`，注释自己写着 "Outcome deliberately unchecked"；`signalTree` 的 win32 分支直接 return（`:138-160`），只有 POSIX 才有 group→child 兜底；win32 的 `alive()` 只看直接子进程（`:218-221`）；`waitForExit` 是 `while (alive()) await sleepTick()`（`:243-252`）**无 deadline**，且 `sleepTick` 的 15ms 定时器被**有意 ref 住**（`:84-90`，注释解释是为了让 teardown 期间 event loop 不退出）。后果：taskkill 被 AV / AppLocker / PATH 缺失拦下时，进程永不死、waitForExit 永不 resolve、**Node 进程也无法退出**。

**K7. 服务级销毁对 managed range 的 join 无上界** — `packages/subprocess/subprocess-local/src/index.ts:122-153` 里 `handle.waitForExit()` **不传 signal**，而契约 `packages/subprocess/subprocess/src/types.ts:195` 本来就提供了 `waitForExit(signal?: AbortSignal)`；末尾 control channel 的 `once('close')` 也无兜底。同形：`packages/jobs/jobs-local/src/index.ts:674-687` 的 `await Promise.all(all.map(job => job.settled))`，它自己的注释（`:689-693`）就承认 "a cancel that returns without settling ... may stall"。

### P3

**K2. `turn()` 两个提前返回绕过了唤醒协调**（初版定性为"消息滞留"，已修正）— 已 claim 的批次在 reject 时被丢弃是**文档契约**（`docs/subsystems/core.md:386`）。残留问题只剩：claim **之后**新插入的 pending 输入，在 turn 因 reject 结束时拿不到唤醒。`turn()` 两个提前出口 `agent.ts:347-350`（reject → `turnEnds={kind:'blocked'}; return false`）与 `:354-357`（`phase.step===0 && decision.messages.length===0` → `return false`）都绕过了 `:427` 的 `if (!this.inbox.hasPending) return false`；而 `:230-241` 的 `wakeDriver` 在 `phase.kind==='running'` 时故意不 latch（注释 "Live drivers claim queued work themselves"），`kick()`（`:268-284`）的 finally 只在已 latch 时重放。触发条件窄：需要 pre-step 存在拒绝型监听器（如 `packages/api/session-controller/src/archived-session-gate.ts:26-30` 的 `{kind:'reject'}`）。

**K5. `summarizeCompaction` 的 recover 重试是 `for(;;)`**（初版评为"无界重试"，已降级）— `region.ts:398-410` 确实是 `for(;;)`，但每轮都有 `signal?.throwIfAborted()`，且只有 `dependencies.recover(...)` 返回真才继续；`recover` 的 waterfall 兜底是 `() => false`（`index.ts:466-471`），全局唯一监听器 `packages/compaction/compaction-image-offload/src/index.ts:33-42` 每轮至少摘掉一张图后 `return next()`（→ false）。**实际有界**。风险只在于第三方插件注册一个"恒返回 true 且不推进"的监听器。

**K8. 工具取消未完全传播进 job 结算等待**（初版表述过宽，已收窄）— 主等待**是**传了 signal 的：`packages/shell/tool-bash/src/index.ts:314` `registry.wait(attached.id, timeoutMs, owner, exec.signal)`。只有 abort/超限路径上调用的 `stop(reason)` 辅助函数（`:307-311`）用 `registry.wait(attached.id, timeoutMs, owner)` 不带 signal。`jobs-local/src/index.ts:496-528` 的 `waitJob` 到期是 **resolve 不是 reject**（只有 caller abort 才 reject），所以 `stop()` 路径实打实等满 `timeoutMs`（默认 120s）；`:388-396` 的 `activeJobCount` 把 `'stopping'` 算进并发槽，而 `killJob`（`:484-495`）只 `job.cancel(reason)` + 置 `'stopping'`，没有强杀升级。

**K9. subprocess spill 文件按设计长期保留**（初版定性过重，已修正）— `packages/subprocess/subprocess-local/src/output.ts:30-45` 的注释明写 spill 文件是 "retained as full-output recovery artifacts **until an external cleanup**"，即交给 OS tmp cleaner，这是**有意设计**，不是漏了清扫。它的产物在 `<tmp>/dsh-subprocess-<pid>/`（`mkdtempSync` 私有目录，`:203-215`），与 `spill-local` 的 `dsh-spill-XXXXXX` 清扫器（`packages/spill/spill-local/src/cleanup.ts:16-21`）本就不是同一子系统 —— 初版"唯一清扫器永不匹配"的说法有误导性。真实风险只剩：`maxSpillBytes` 默认 64MB/流（`bash-local/src/index.ts:38`），每条大输出命令最多留 128MB 到 `/tmp`；若 OS 不清 `/tmp` 且长期不重启，会累积到 ENOSPC，届时 collector 会降级到纯内存尾窗（有兜底，不会崩）。

**K10. spill 在 `'data'` 监听器里同步 `writeSync` 循环** — `output.ts:184-215`，首次溢出还要重放已缓存 chunk（`for (const prior of this.chunks) writeSync(fd, prior)`）。`yes` 或超大构建日志时把共享事件循环阻塞数秒到数十秒：UI 心跳、取消通道全部停摆，而 CPU 曲线看着不高，极难归因。

**K11. 基础设施失败被折叠成 killed**（初版说"完全静默"，已修正）— `packages/shell/bash-local/src/index.ts:328-341` 把 provider 失败写成 `proc.status='killed'`，但**同时**构造 `providerFailure = { error, note: 'subprocess failed before reporting an outcome: <detail>' }` 传给 `onProcessDone`，信息没丢，只是**分类**被折叠（真实非零退出与基础设施失败在 job 层不可区分）。`packages/shell/tool-bash/src/background.ts:44-49` 自己留了 `TODO(background-infrastructure-outcome)`。违背 `docs/defensive-patterns/general.md` 的"正交结果独立上报"。

**K12. PTY 终止用伪造的 `{exitCode:null, signal:null}` 结算** — `packages/subprocess/subprocess-local/src/terminal.ts:464-478` `settleExitIfGone`，仅 win32，`this.outcome.resolve({ exitCode: null, signal: null })`。注释解释了动机（被外部 taskkill 的 Windows shell 可能永不发 node-pty exit 通知，会让所有消费者永久 await），属**有意的防御**，但代价是与"未知"不可区分，上层投影成一个没有退出码的"完成"。

**K13. inbox 无容量上限，且每次编辑落一条含完整消息体的 durable 事件** — `agent.ts:594-596`、`:600-602`、`inbox.ts:186-231`，`agent/inbox/spliced` 事件字段含 `inserted` 完整消息体（`inbox.ts:215-224`），既无阈值也不被 compaction 折叠。

---

## 4. 结构性发现：内核自带一份官方桌面壳

这是本次研究最有行动价值的部分。`apps/desktop` 不是玩具：

- `electron-builder.config.mjs`、`windows-signing/`、`packaging/`、`installer/`、`publishing/`、`scripts/verify-macos-signature.mjs` —— 完整发布链。
- `apps/desktop-host`（598 行，11 文件）：`platform-session.ts`、`quit-inspection.ts`、`update-tasks.ts`、`fatal-diagnostic.ts`、`operation-diagnostics.ts`。
- 191 个桌面测试，含 `quit-confirmation.spec.ts`、`fatal-recovery.spec.ts`、`single-instance.spec.ts`、`update-journal.spec.ts`、`operation-journal.spec.ts`，还有本地化的期望输出快照（`tests/expected/fatal-dialog-zh-CN.txt` 等）。

### 4.1 退出这条路，官方怎么做

`apps/desktop/src/host-process.ts`：

- `QUIT_INSPECTION_DEADLINE_MS = 2_000`（`:58`）：Host 超过 2s 不回答就**当作"未知有任务在跑"**，弹确认框，而不是静默退出、也不是无限等。
- 关停阶梯（`:352-370`）：先 IPC `shutdown` → 等 10s → `SIGTERM` → 等 5s → `SIGKILL` → 再等 5s → 仍不退出就抛 `dsh desktop host did not exit after SIGKILL`。
- 不干净退出会抛 `DesktopHostUncleanExitError`，诊断里带 exit code、signal、shutdown 是否确认、graceful 是否超时（`:365`）。

`apps/desktop/src/quit-confirmation.ts`：

- `resolveDesktopQuitPrompt('unknown')` 明确返回 `'quitActiveTasks'` —— **探测失败按"有任务"处理，永远不静默退出**（`:17-23`）。
- 重复退出请求会 `focus()` 复用同一个框，不叠窗口（`:56-62`）。

对照 EAC（复核已逐行确认）：`tauri-shell/src/main.rs` 的 `"update.safe-exit"`（`:4885-4886`）先 `UPDATE_PREPARING.store(true)`，再 `SIDECAR_STOPPING.store(true)`（`:4892`），随后三条失败分支——`"[update] sidecar shutdown unconfirmed"`、`"[update] sidecar exit failed"`、30s 循环耗尽后的 `"[update] sidecar remains alive; install will not proceed"`——**全部直接 `return`，两个 atomic 都不复位**。而退出门控在 `!UPDATE_SAFE_EXIT` 时 `api.prevent_exit()`，于是**一次失败就永久关不掉**。**复核新增**：`SIDECAR_STOPPING` 卡住还有第二个后果——`main.rs:2297-2302` 用它决定是否跳过 sidecar 死亡广播，卡住之后连 `boot.server-died` 都不再上报，用户看到的是"窗口在、服务没了、什么提示都没有"。

### 4.2 启动失败这条路，官方怎么做

- `apps/desktop/src/startup-error.ts`：错误状态可序列化，`AggregateError` 会展开成多行诊断。
- `apps/desktop/src/fatal-recovery.ts`：首个致命错误弹原生框，`CRASH_REPORT_WAIT_MS = 1_000` 上限等崩溃报告、报告写盘后给出路径、可"禁用插件后重启"、可"在文件管理器里定位报告"；dialog detail 有 1200 字符预算并保留尾部 8 行。
- 内核侧还有 `installFailLoud`（`packages/boot/app-boot/src/index.ts`）：进程级兜底 + 2s 归还终端。

EAC 侧对应的是 `main.rs` 里 189 个函数、4 个 `#[tauri::command]`、一个 490 行/29 分支的 `handle_shell_method` 巨型 match，以及 `csp: null` —— 启动失败时用户拿不到这种诊断层。

### 4.3 更新这条路，官方怎么做

- `apps/desktop/src/update-journal.ts`：JSONL 逐条 flush，**状态白名单**落盘（只留 phase / targetVersion / 整数进度 / 固定错误码，`ERROR_CODES` 只认 `ETIMEDOUT/ENOSPC/ERR_INTERNET_DISCONNECTED/...`，其它归为 `UNCLASSIFIED`，绝不落错误原文），文件名 `<ts>-<uuid>.jsonl`，`flush: true`、0600。
- `apps/desktop/src/operation-journal.ts`（208 行）同理，记操作历史。

对照 EAC：`UPDATE_PREPARING` 这种纯内存布尔状态在失败分支不复位 —— 一崩就永久卡死，且没有持久证据能事后定位。

---

## 5. 版本落差：要不要升级内核

- EAC 钉 `dsh-v0.2.1-rc.2` = `687f282e86`（2026-10-17）。
- 最新 `dsh-v0.2.1-rc.5` = `b830ec950f`（2026-10-29）；`dsh-v0.2.2-alpha.2` = `f3803c9697`。
- HEAD 距 rc.2 有 **2,527 个提交**，距 rc.5 有 **2,508 个提交**；但 rc.2 → rc.5 之间只有 **19 个提交**，且 `git tag --contains dsh-v0.2.1-rc.2` 直接列出 rc.3/rc.4/rc.5/0.2.2-alpha.2，说明是**同一主线的渐进修复，不是分支分叉**。
- `rc.2..HEAD` 里没有任何 `BREAKING` 提交。

**关于"升级能修好什么"，本版必须收窄，因为初版在这里错了两处（见 §0.1）**：

| 初版列为 rc.5 收益 | 复核结论 |
| --- | --- |
| `fix(desktop): bound diagnostic shutdown`（`36dce6b596`） | **不是 EAC 的收益**。只动 Electron 壳（`apps/desktop`、`apps/desktop-host`）与 `app-boot` 文档，EAC 的 Tauri 壳完全不受影响。 |
| `fix(compaction): retry oversized summaries with smaller prefixes`（`e54b1326f8`） | **不在 rc.5**，且已在 2026-10-23 被 revert（`3081c71bab` / merge `92b011e57c`）。不能计入收益。 |

其余确实在 `rc.2..HEAD` 内的稳定性修复（**但它们大多在 rc.5 之后，属于 2,500 提交那一档，不是"升级 rc.5 就能拿到"**）：`fix(tools): settle cancelled admitted calls through cancellation`、`fix(storage): unify versioned batch writes and deletion recovery`、`fix(forge-session): cancel discovery when Sessions close`、`fix(ptc): align caller cancellation with native tools`、`fix(desktop): await remaining shutdown cleanup after rejection`。

**判断（修订后）**：rc.2 → rc.5 只有 19 个提交、成本极低，但**目前没有证据表明这 19 个提交里有任何一条修的是 EAC 实际遇到的问题**。所以"升级 rc.5"应定位为**低成本保持版本不落后的维护动作**，而不是"稳定性修复"。它不能替代 K1/K6/K7 那类真实缺口，也不能替代壳层改动。跳到 HEAD 的 2,500+ 提交属于另一个量级的变更，不建议现在做。

---

## 6. 路线图

按"风险从低到高 / 收益从快到慢"排序。**注意：所有收益都是推断，第一批落地后应实测确认。**

### 批次 A：壳层对齐官方 exit/更新状态机（纯新增，零内核改动）— 唯一"确定能修好已知问题"的一批
1. EAC 的 `update.safe-exit` 三条失败分支补 `UPDATE_PREPARING` **与 `SIDECAR_STOPPING`** 复位（后者决定 `boot.server-died` 还能不能上报），并按官方做法改成**"失败也要放行退出，但把诊断记下来"**，而不是"失败就 `prevent_exit()` 永久卡死"。
2. 退出前查询改为**有 deadline 的探测**：超时 / 失败 → 当作"有任务在跑"提示用户，而不是沉默（照 `quit-confirmation.ts:17-23`）。
3. 关停改成阶梯：graceful → TERM → 5s → KILL，并产出带 exit code / signal / 各阶段是否超时的诊断（照 `host-process.ts:352-370`）。
- 验收：Rust 侧单测覆盖三条失败分支的复位 + 一个"探测超时仍可退出"的用例；不跑 cargo build 全量。

### 批次 B：壳层补诊断层
4. 引入最小版 fail-loud：未捕获异常 / 未处理 rejection 统一打一行结构化诊断再退出（照 `installFailLoud`）。
5. 致命错误弹原生框 + 落盘崩溃报告 + 给出报告路径（照 `fatal-recovery.ts`），而不是白屏或静默退出。
6. `csp: null` 收紧为显式 `default-src 'self'` 系列（此前审计已列 P1）。

### 批次 C：内核版本跟进 rc.2 → rc.5（维护动作，不是修复动作）
7. 只升 19 个提交的 patch 级 tag，跑现有 110 个测试文件里与 update/boot 相关的那批。
- 风险：`fetch-kernel.ts` 的 `DEFAULT_TAG`、`KERNEL_TAG_COMMITS`、`pnpm-workspace` 版本号是**三处手改**（此前审计已列），本次必须先统一，否则升了等于没升。
- **预期要摆正**：本批不改任何已知故障行为（见 §5 修订）。

### 批次 D：内核缺口处置（需决策）
8. K1/K6/K7 报上游并提 PR（这三条命中"用户可见挂死"，上游接受概率最高；K8 已收窄，价值低于这三条）。
9. K9 不适合按初版那样报（"文件永不回收"会被上游以"documented design"驳回）；若要报，应报"`/tmp` 累积无上限 + ENOSPC 时静默降级"这个真实面。
10. **不建议**用 `patch-deps.ts` 打这类补丁 —— 此前审计已确认 14 个补丁只有 5 个有回归 tripwire，正是"补丁僵尸化"的高危区。

### 暂缓
- K10/K11/K12/K13（P3）、K2/K5（已降级且触发条件窄）、K3/K4（压缩域，需要先在真实会话里复现一次"压缩永久 busy"才有说服力）。

---

## 7. 资源友好的验收方式

遵守硬限制（不擅自跑重型构建）：

- Rust 侧改动：只跑 `cargo test -p <crate> <filter>` 定向用例，前置 `ulimit -v` 与 `nice`，串行，一次一个。
- 内核补丁验证：在 `.research/deepseek-harness` 里只跑受影响包的 `vitest run <单个 spec>`，不跑全量；`pnpm install` 免掉（用已有 node_modules 或纯 tsc 类型检查）。
- 每个批次落地后，测试记录按既定要求写入本仓 `reports/`，含命令、结果、资源限制、失败与偏差，区分"未运行 / 预检拒绝 / 失败 / 通过"。

---

## 8. 需要你决策的两件事

1. **批次 A 是否现在开工？** 我建议从 `update.safe-exit` 复位这一条开始（最小、可单测、直接解决"关不掉"，且 `SIDECAR_STOPPING` 复位是复核时新发现的、连带修 `boot.server-died` 失效）。
2. **内核缺口走哪条路？** 我建议"报上游 + 提 PR"，而不是本地打补丁；如果你希望立刻在 EAC 内见效，那就只能选 patch-deps，但需要同时给它补 tripwire。范围建议收敛到 K1/K6/K7 三条。
