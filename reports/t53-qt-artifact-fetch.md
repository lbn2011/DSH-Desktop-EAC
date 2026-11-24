# t53 — 固定 Qt 产物的获取与完整性校验

日期：2026-11-25
状态：本地实现与验证完成；未推送，未改动生产树。
工作树：`/data/qt-phase3/eac/wt/qt-artifact-fetch`（分支 `phase3/qt-artifact-fetch`，基线 `bfc6373`）

## 1. 目标与边界

本任务为已验收的 Qt 桌面产物提供一个**可调用、可审计、离线优先**的获取入口：

- 锁定 t50 已验收的 app/addon 提交、CI run 和 artifact 身份；
- 只从操作者提供的本地 staging 目录取文件，校验固定大小与 SHA-256 后写入本地缓存；
- 缓存命中时重新校验，损坏/被篡改的缓存不会静默复用；
- 不引入下载 URL、不联网、不执行取到的二进制、不改 semver；
- 归档、应用二进制、addon 预编译插件分别标记可用性，macOS 明确不可用。

不包含：自动从 GitHub 下载、发布流程接入、安装器实际运行、Qt 运行时完整性验证、签名验证。

## 2. 锁定来源

`dsh-desktop/scripts/qt-artifacts.lock.json` 记录：

- app：`lbn2011/dsh-qt-app@43d15d59ebea6b6b075f014f93f72b403ff2bbd1`（t50 被测 SHA）
- addon：`lbn2011/dsh-qt-napi@87084a6901297a4fe9af997d4b8cdf9d829b0f67`
- 测试 run：`45432445005`；构建 run：`45432444889`
- 平台：`linux-x64`、`windows-x64` = `verified`；`macos-arm64` = `unavailable`，原因写明 macOS job 在步骤前被取消，t50 无 macOS 构建、测试或产物证据。

所有 artifact 只记录 `artifactName` / `stagedPath` / `artifactId` / `size` / `sha256` / origin run，不含任何 `http(s)://` 下载地址。

### 2.1 产物矩阵

| id | 平台 | 类型 | 文件 | 大小 | SHA-256 |
| --- | --- | --- | --- | ---: | --- |
| `linux-x64-archive-tar-gz` | linux-x64 | archive (tar.gz) | `dsh-qt-app-0.1.0-Linux-x86_64.tar.gz` | 186310 | `eb9c293ed9ae14181a85762d95035c9f8d9f65f8539cd5f5046197fa1682c4dd` |
| `linux-x64-archive-zip` | linux-x64 | archive (zip) | `dsh-qt-app-0.1.0-Linux-x86_64.zip` | 187043 | `c07663a74fd31b042b8daf198c496e42f746cd8180390f30c40f80b6625286f4` |
| `linux-x64-app` | linux-x64 | app (ELF) | `dsh-qt-app` | 425992 | `f586cc5a2ee71a9481f5f2382ca03f07bb0e766191c2ba122cc129337d6b904f` |
| `linux-x64-addon` | linux-x64 | addon (ELF) | `qt-bridge.node` | 470504 | `86bdc061d786dcefbb992f54dcef974ee7dc50862575e46fbb626eef6731a60f` |
| `windows-x64-archive-zip` | windows-x64 | archive (zip) | `dsh-qt-app-0.1.0-Windows-AMD64.zip` | 179827 | `04c567bb5d70aa8232ed15dab4eb429ef2362fef169f9a4f5ace533e7a8b7954` |
| `windows-x64-archive-nsis` | windows-x64 | archive (nsis) | `dsh-qt-app-0.1.0-Windows-AMD64.exe` | 377001 | `8947da4e5383c80974dc6347f0d226d36424170bbbe45e5b24716cadb1d0ad92` |
| `windows-x64-app` | windows-x64 | app (PE) | `dsh-qt-app.exe` | 363520 | `04b5f444a2ecc39d90b337440c4faafafa82874dd50a0b0d11cc4c0ecd3d1a08` |
| `windows-x64-addon` | windows-x64 | addon (PE) | `qt-bridge.node` | 449536 | `fc369760336021312ad7404e3544fbe8cf0ca49fa0b7ea1a0cc2da62c17472d4` |

说明：

- 归档与 app/addon 来自不同 artifact：归档来自 test run 的 `dsh-qt-app-package-*`，app 来自 build run 的 `dsh-qt-app-*`，addon 来自 test run 的 `napi-prebuild-*`。
- Windows addon 只存在于 CI artifact 中；addon 仓库在 `87084a6` 本身只有 `prebuild/linux-x64/qt-bridge.node`。
- 锁定的 Linux addon 是 CI artifact 内的 470504 字节文件；本机 addon 仓内 prebuild 为 467128 字节，两者来源不同，未混用。

## 3. 实现

### 3.1 `dsh-desktop/scripts/fetch-qt.mjs`

ESM、零依赖、无网络。流程：

1. 读取并校验 lock：`schemaVersion`、40 位小写提交、`owner/name`、run 为整数、平台状态合法；artifact 的 `id`/`file` 必须是纯文件名，`stagedPath` 必须是相对路径且不得含 `..`；id 与缓存 key 唯一；origin 的 run 类型与 provenance 对应。
2. 选择目标 artifact（可按 `--platform`/`--kind` 过滤）。
3. 缓存命中：重新计算大小和 SHA-256；只有匹配才输出 `cache hit`。
4. 未命中或 `--force`：逐个候选 source 查找 `<source>/<artifactName>/<stagedPath>`；拒绝符号链接；`realpath` 必须位于该 source 根内；校验大小、SHA-256，再按格式检查容器魔数：
   - `tar.gz`：gzip `1f 8b`
   - `zip`：`PK`
   - `pe`/`nsis`：`MZ`
   - `elf`：`7f 45 4c 46`
5. 把已验证源复制到缓存目录内的临时文件，重新校验大小与 SHA-256，`rename` 到最终路径；失败不触碰已有的好缓存。
6. `--check` 只验证缓存，不读取 source，不修复。

CLI：

```text
node scripts/fetch-qt.mjs [--lock FILE] [--source DIR]... [--cache DIR]
                          [--platform NAME] [--kind NAME]
                          [--check] [--list] [--force]
```

- `--source` 可重复，也支持 `DSH_QT_ARTIFACT_SOURCE`（仅 fetch 使用，不改变 `--check` 的纯缓存语义）。
- 默认缓存 `dsh-desktop/vendor/qt`（被 `.gitignore` 忽略）。
- 缓存布局：`<platform>/<kind>/<file>`。
- 退出码：0 成功；1 校验/获取失败；2 用法或 lock 错误。
- `--list` 不创建缓存，也不读取任何 source。

### 3.2 `package.json`

新增：

```json
"fetch-qt": "node scripts/fetch-qt.mjs",
"test:qt-artifacts": "node --test tests/fetch-qt.test.mjs"
```

未改版本号，未新增依赖。

### 3.3 测试

`dsh-desktop/tests/fetch-qt.test.mjs` 覆盖：

1. `--list` 输出矩阵与 macOS 不可用，且不创建缓存；
2. 首次 fetch 写缓存、第二次无 source 时 `cache hit`；
3. source 校验和错误被拒，且不覆盖已有好缓存；
4. 缓存被追加字节后 `--check` 检测大小不符；
5. 大小/摘要正确但容器魔数错误的文件被拒；
6. 符号链接 source 被拒；
7. lock 内 `../` 路径在触碰缓存前被拒；
8. 未知参数为用法错误；
9. `DSH_QT_ARTIFACT_SOURCE` 指向真实 staging 时，8 个 artifact 全部匹配 lock 的大小与 SHA-256，随后 `--check` 全通过。

测试临时目录位于 `dsh-desktop/tests/.tmp-fetch-qt/`，每个用例结束清理。

## 4. 验证

所有命令在 `/data/qt-phase3/eac/wt/qt-artifact-fetch` 执行。

| 命令 | 结果 |
| --- | --- |
| `node --check dsh-desktop/scripts/fetch-qt.mjs` | exit 0 |
| `DSH_QT_ARTIFACT_SOURCE="$PWD/.t53-probe/source" node --test dsh-desktop/tests/fetch-qt.test.mjs` | 9 tests / 9 pass / 0 fail / 0 skipped，exit 0 |
| `node dsh-desktop/scripts/fetch-qt.mjs --source .t53-probe/source --cache .t53-probe/cache` | 8/8 cached，exit 0 |
| `node dsh-desktop/scripts/fetch-qt.mjs --check --cache .t53-probe/cache` | 8/8 check ok，exit 0 |
| `node dsh-desktop/scripts/fetch-qt.mjs --list --platform windows-x64` | 仅输出 4 个 windows artifact；macOS 行仍标 unavailable |
| `tar -tzf dsh-qt-app-package-Linux-X64/dsh-qt-app-0.1.0-Linux-x86_64.tar.gz` | 列出 `bin/dsh-qt-app`、`LICENSE`、`THIRD-PARTY-NOTICES.md` |
| `unzip -l dsh-qt-app-package-Windows-X64/dsh-qt-app-0.1.0-Windows-AMD64.zip` | 列出 `bin/dsh-qt-app.exe`、`LICENSE`、`THIRD-PARTY-NOTICES.md` |
| `git diff --check` | exit 0 |

真实 staging 下缓存文件与 lock 全部一致（linux addon 470504、windows addon 449536 等）。

## 5. 失败史

- 首轮测试 6 pass / 2 fail：测试 fixture 只传 `size`/`sha256`，`writeSource()` 却读取未定义的 `artifactName`/`stagedPath`；另一个断言期望的“not a valid tar.gz”文案未包含在源拒绝消息里。修复：fixture 补默认字段；源拒绝消息补格式上下文。
- 设置 `DSH_QT_ARTIFACT_SOURCE` 后，`--list`/`--check` 被误判为“同时传了 --source”。修复：区分显式 `--source` 与环境默认 source；环境 source 只参与 fetch，`--check` 保持纯缓存语义。
- 首次真实 staging 校验通过后，清理 `.t53-probe` 并从 CI 重新下载同一 artifact 时，Windows addon 的实际 SHA-256 是 `fc369760…72d4`，而不是先前记录的 `423387…c8284`（同名的旧 staging 文件）。fresh download 也复算出 size 449536 不变。已更正 lock 与报告中的哈希；只有重新下载并复算的 artifact 才算证据。
- 给 `--list` 增加平台过滤时，一次文本替换误改了 `validateLock` 的循环变量（`lock.artifacts` → 未定义的 `artifacts`）。`node --check` 抓不到，重新跑测试立即暴露；已修正为 `validateLock` 用 `lock.artifacts`、`listLock(lock, artifacts)` 用过滤后的列表，并加平台过滤断言。

## 6. 未验证 / 限制

1. **没有自动下载**：入口只接受操作者提供的 staging；artifact 是 CI 临时产物，过期后需要重新运行 CI 或从保留位置取得文件，本任务不提供永久 URL。
2. **Windows 文件未在 Windows 上执行**：只验证 PE 魔数、大小与摘要；未运行 `dsh-qt-app.exe`、NSIS 安装器或 Windows `qt-bridge.node`。
3. **macOS 无产物**：`macos-arm64` 明确为 unavailable，未编造哈希或路径。
4. **容器校验是浅校验**：仅魔数，不展开 tar/zip，不验证签名、不验证包内文件；完整许可/哈希验收仍由 app 仓的 `scripts/check-archive.sh` 与打包测试承担。
5. **addon 平台差异**：Windows addon 仅有 CI artifact，未进入 addon 仓；Linux 锁的是 CI artifact（470504），不是仓内 prebuild（467128）。
6. **缓存原子性**：使用同目录临时文件 + rename；Windows 上 rename 覆盖前先 unlink，极端崩溃窗口仍有临时文件残留，`--check` 不受影响但不会自动清理。
7. 未修改 semver、未接入发布流程、未推送、未触碰生产树或其他 agent 工作树。