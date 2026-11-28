# 内核依赖找回：306 个 vendor/kernel tarball 的完整恢复

日期：2026-11-28。任务 t179。基线提交 `87757bb`（父 `7cf3b36`），隔离工作树
`/data/qt-phase3/eac/wt/t141-lock`，分支 `phase3/t141-lock`。

## 1. 结论

1. **锁需要的 306 个内核 tarball 已全部找回并逐项校验**，导出到任务私有目录
   `/dev/shm/t179/run/cache/vendor/kernel/0.2.1-rc.2/`：306 个文件、23 656 255 B（22.6 MiB），
   sha512 integrity 不符 **0**、size 不符 **0**、tarball 内 `package/package.json` 的
   name+version 与锁不符 **0**。可复现脚本随报告提交：
   `reports/kernel-dependency-recovery-evidence/recover-kernel-tarballs.mjs`。
2. 恢复是按 **integrity** 做的，不是按文件名猜：`dsh-desktop/package-lock.json` 里
   `resolved` 为 `file:vendor/kernel/…` 的条目恰 306 条、对应 306 个不同文件与 306 个不同 sha512；
   npm cacache 的 `index-v5` 对这 306 个 integrity **命中 306/306**，`content-v2` 存在 **306/306**。
3. 两个独立来源互证：`/data/qt-phase3/tmp/t52/vendor-entries.json` 恰 306 条
   （键 `name,file,integrity,version`），其 integrity 集合与当前锁 **完全相同**（交集 306，
   双方独有 0）。t52 记录的「306/306」指的就是锁里全部内核 tarball（含传递依赖），
   与 `package.json` 里 35 个直接 `file:` 依赖不是一回事。
4. registry 侧同一缓存覆盖 **487/661**（253.3 MiB）；缺的 **174** 条在锁里全部
   `optional: true`，且都是其它平台或 libc 的变体（含 3 个 linux-x64 的 `libc:["musl"]`）。
   本机 Debian 13 / glibc 2.41，musl 变体不需要，故 **linux-x64 glibc 所需的 registry 包
   487/487 全在缓存**。
5. 因此「内核包缺失」不再是阻塞。下一个阻塞是**磁盘**：`npm ci` 展开 `dsh-desktop/node_modules`
   按旧包实测为 49 999 文件 / 641.2 MiB，而 `/data` 只剩 1.2 GiB；此外 `vendor/npm`、
   `vendor/pnpm`（`fetch-npm`/`fetch-pnpm`）与 Windows 侧的 `windeployqt` 产物、`node.exe`、
   `vc_redist.x64.exe` 仍未就位。

## 2. 基线与资源

| 项 | 值 |
| --- | --- |
| 提交 | `87757bb`（`git log -1`） |
| `dsh-desktop/scripts/qt-artifacts.lock.json` | sha256 `b6395029d912c4a3882b6757286168e1a84c4ed2e14d0e81ecf57d5855539dba` |
| `dsh-desktop/package-lock.json` | sha256 `1d93770a1874c80369ca7fbe9941c034549aa98a2c5c0138ad999b9b8bb3f522` |
| `dsh-desktop/package.json` | sha256 `f88354aa2181514f47d8daad520b1eab08b259eae4d8232ab2d45d1dead47ba1` |
| npm cacache | `/usr/local/lib/nodejs/cache/_cacache`，`du -sh` 773M（`npm config get cache` 指向这里，不是 `~/.npm`） |
| 运行时 | Node v26.13.1、npm 11.20.0、pnpm 12.16.1、7z 25.01 |
| 主机 | Debian GNU/Linux 13 (trixie)，glibc 2.41 |
| 磁盘 | `/data` 20G 用 18G（剩 **1.2G**，94%）；`/dev/shm` 2.0G 用 564M（剩 **1.4G**） |
| 权限与限额 | uid 65534（nobody），`flock -w 900 /data/qt-phase3/logs/verify.lock`，`systemd-run --scope -p CPUQuota=200% -p MemoryMax=4G`；cgroup 实测 `cpu.max = 200000 100000`、`memory.max = 4294967296` |

## 3. 包个数与 SHA 的核实

- `dsh-desktop/package.json` 的直接内核依赖是 **35** 个 `file:vendor/kernel/0.2.1-rc.2/*.tgz`
  （此前 t178 记录里的「306 个 file: 依赖」是数量口径误记）。
- `dsh-desktop/package-lock.json` 里 `resolved` 以 `file:vendor/kernel/` 开头的条目：
  **306 条 / 306 个不同 integrity / 306 个不同文件**，全部落在 `vendor/kernel/0.2.1-rc.2/`。
  内核包之间也用同一 vendor 目录互引，所以锁里是整棵内核，而不是 35 个直接依赖。
- `vendor/` 被忽略（`dsh-desktop/.gitignore:3:/vendor/`、根 `.gitignore:11:dsh-desktop/vendor/`），
  所以这 306 个文件在干净检出里必然缺失 —— 这就是 t178 记下的那个「真正的阻塞」。

## 4. 证据链（按 integrity 定位）

| 步骤 | 命令 | 结果 |
| --- | --- | --- |
| 取锁内内核条目 | 解析 `package-lock.json` 的 `packages[*].resolved` | 306 条，306 个不同 sha512 |
| 与 t52 记录交叉核对 | 读 `/data/qt-phase3/tmp/t52/vendor-entries.json` | 306 条，integrity 集合与当前锁完全相同（交集 306，独有 0/0） |
| 缓存索引命中 | `grep -rqF '<integrity>' /usr/local/lib/nodejs/cache/_cacache/index-v5` 逐条 | **306/306 命中** |
| 缓存内容存在 | `content-v2/sha512/<h0:2>/<h2:4>/<rest>` 逐条 `stat` | **306/306 存在**，合计 23 656 255 B |
| 导出并复算 | `recover-kernel-tarballs.mjs` | 306 导出，sha512 不符 0，size 不符 0 |
| 包身份 | 逐包 gunzip+tar 读 `package/package.json` | name+version **306 ok / 0 bad** |
| npm 自身接受性 | `npm cache add <3 个 tgz> --cache <私有>` | exit 0（写入 128K） |

`content-v2` 文件权限 `-rw-r--r-- root:root`，nobody 可读，故非特权用户即可完成导出。

> 自查记录：第一版校验脚本拿锁行的 `.size` 比较，而锁里没有 size 字段，导致 306 条全部误报
> size 失败；改为与导出清单里的实际 size 比较后 306/306 通过。这不是数据问题。

## 5. registry 侧覆盖与缺件分类

| 项 | 数量 | 说明 |
| --- | --- | --- |
| 锁内 registry 包（`resolved` 为 https） | 661 | 全部带 integrity |
| 缓存中已存在 | **487** | 265 569 150 B（253.3 MiB） |
| 缺失 | 174 | **全部 `optional: true`** |
| 缺失项按包名平台标记 | darwin 30 / freebsd 24 / linux 64 / openbsd 16 / win32 36 / netbsd 2 / sunos 1 / 无标记 9 | 其中 linux 64 项里 61 项是 arm64/ia32/loong64/riscv64 等非 x64 变体 |
| 缺失项里的 linux-x64 | 3 | `@img/sharp-libvips-linuxmusl-x64`、`@img/sharp-linuxmusl-x64`、`node-addon-require-builtin-linux-x64-musl`，锁里均 `libc:["musl"]` |

本机是 glibc 2.41，npm 会把 `libc:["musl"]` 的可选依赖视为不匹配而跳过。因此
**linux-x64 glibc 上 `npm ci` 所需的 registry 包 487/487 全在缓存**；174 个缺件不构成阻塞。

## 6. 可执行路径（最短顺序）

```bash
# 0) 私有 scratch（不复用 /data，避免撑爆 1.2G 余量）
SCRATCH=/dev/shm/<task>
mkdir -p "$SCRATCH" && chmod 777 "$SCRATCH"

# 1) 找回 306 个内核 tarball（只读缓存，写 scratch）
node reports/kernel-dependency-recovery-evidence/recover-kernel-tarballs.mjs \
  --lock dsh-desktop/package-lock.json \
  --cache /usr/local/lib/nodejs/cache/_cacache \
  --out "$SCRATCH/cache" \
  --report "$SCRATCH/recovery-summary.json"        # 期望：306/306, 0 missing, exit 0

# 2) 放进被忽略的 vendor 目录（22.6 MiB）
mkdir -p dsh-desktop/vendor/kernel
cp -a "$SCRATCH/cache/vendor/kernel/0.2.1-rc.2" dsh-desktop/vendor/kernel/

# 3) 离线安装（展开约 641.2 MiB；先确认目标盘余量 ≥ 0.7 GiB）
cd dsh-desktop && npm ci --offline --no-audit --no-fund \
  --cache /usr/local/lib/nodejs/cache/_cacache

# 4) 编译与后续（仍需各自输入）
npm run build            # tsc -> lib/**
npm run fetch-npm        # vendor/npm  —— 需要网络或锁内 npm 条目已在缓存
npm run fetch-pnpm       # vendor/pnpm —— 同上
```

预算：内核 22.6 MiB + registry 253.3 MiB（已在缓存，不必再复制）+ 展开后
`node_modules` 约 641.2 MiB。`/data` 剩 1.2 GiB 属于「勉强够」，`/dev/shm` 剩 1.4 GiB 但
tmpfs 会占用 MemoryMax=4G 的一部分，故第 3 步建议放到磁盘而非 tmpfs。

## 7. 「已有可复用目录」的可行性

- 全机 `find / -maxdepth 7 -type d -name '0.2.1-rc.2'` → **0 命中**；`dsh-desktop/vendor` 不存在。
  没有可直接验证的已解包内核目录。
- `/data/qt-phase3/tmp/t52/` 有 `vendor-entries.json`（306 条 integrity 记录）、`specs.txt`、
  `dsh-v0.2.1-rc.2.tar.gz`（内核源码包，不是打包产物）。前者可作为交叉核对来源，不能当 tarball 用。
- t140 旧安装包里有 `dsh-desktop/node_modules/@deepseek-ai/...`（已展开产物），但 `npm ci` 需要的是
  `file:` 指向的 **tarball**，展开目录不能替代；旧包也未包含 `vendor/kernel/`。
- 结论：npm cacache 是本机唯一完整、且能逐包对 integrity 的来源；已用它完成恢复。

## 8. 未执行 / 未证明

- **未运行 `npm ci`**（预算与任务范围）：离线安装是否整体成功、`postinstall`（`tsc` + patch-deps +
  patch-session-manage）能否在 Node 26 下跑通，均未验证。`node_modules` 641.2 MiB 是从 t140 旧包
  统计出的估算，不是本机实测展开值。
- **未验证 registry 侧缺件的「不需要」结论在 npm 实际行为下成立**：结论来自锁的 `optional` 标记与
  `libc` 字段，未在 `npm ci --offline` 里实跑。
- **`vendor/npm`、`vendor/pnpm` 未就位**：`fetch-npm.ts` 要求锁内 npm 条目版本与 integrity，
  `fetch-pnpm.ts` 要求 `pnpm@11.28.2`；本机 `pnpm` 是 12.16.1，缓存里是否有这两个运行时包未逐条核实。
- **Windows 侧输入仍缺**：`windeployqt` 产物、真实 `node.exe`、`vc_redist.x64.exe`、`licenses/`。
  这些不能从 cacache 得到，仍须 Windows 构建机或已授权的只读制品。
- 未下载任何 artifact，未展开旧安装包做整树复制，未改动生产服务，未提交缓存内容。

## 9. 命令与日志

- 恢复与校验：`/dev/shm/t179/run/`（`recovery-summary.json` 与 `cache/`）。每次重型命令都包在
  `flock -w 900 /data/qt-phase3/logs/verify.lock` + `systemd-run --scope -p CPUQuota=200% -p MemoryMax=4G`
  + `setpriv --reuid=65534 --regid=65534 --clear-groups` 里；在其中读到的 `cpu.max = 200000 100000`、
  `memory.max = 4294967296`、`uid = 65534`。
- registry 覆盖统计：`/dev/shm/t179/registry-coverage.mjs`、`/dev/shm/t179/missing-analysis.mjs`
  （输出 `/dev/shm/t179/registry-missing.json`、`/dev/shm/t179/missing-required.json`，后者为空）。
- 随本报告提交的仓内文件：`reports/kernel-dependency-recovery-evidence/`
  （`recover-kernel-tarballs.mjs`、`recovery-summary.json`、`SHA256SUMS`）。
  脚本只读锁与缓存、只写 `--out` 与 `--report`，无网络、无 shell、无 `git` 调用。
