# T198：首窗 Draft PR 的来源与范围

本分支基于个人 fork `lbn2011/DSH-Desktop-EAC` 的 `main`（`f97635e`）创建，便于正常比较和审查。历史首窗测试分支 `ci/first-window-native-20261205` 与 fork 的 `main` 没有共同祖先，GitHub compare 返回 `No common ancestor`；因此未合并两套仓库历史，也未改写原测试分支。

迁入的 96 个文件来自历史测试分支提交 `72041698fa9206899ed0de3758606af5188fb767`：相对测试基线 `06dff419c671a0826f94c87106fa0973c45db8ba` 的任务文件，加上工作流依赖的原有 Qt 来源锁。来源锁保持原值，仍指向 Qt `1991826503f066ed26ab514bb6464ac24e090f0b`，不代表已经分发首窗修复。

- [Windows 逐轮记录](t196-native-ci/windows-rounds.md#r4--正常-gui-入口下-true-最后-hiddenfalse-最后-visible)：R4 正常 GUI 入口下，`windowsHide:true` 最后 hidden，false 最后 visible；CI 通过只表示完整采样。
- [原始测试运行](https://github.com/lbn2011/DSH-Desktop-EAC/actions/runs/47499277726)：EAC `185323ea83d086c146f93d2fdc2a281ad77cfd07`，Windows 自检 57 pass / 2 skip / 0 fail。
- [Qt 修复提交](https://github.com/lbn2011/dsh-qt-app/commit/2229c95)：真实 launcher 改为 `windowsHide:false`，本地回归先红后绿、最终 12/12、类型检查通过；[修复验收记录](https://github.com/lbn2011/dsh-qt-app/blob/2229c95/reports/t197-first-window-launcher-results.md)。

本 PR 交付诊断工作流、探针、来源锁和历史证据，不修改 EAC 产品启动逻辑，不更新 Qt 分发产物。修改后的真实 launcher 在 Windows 完整产品及安装包上的验收仍待完成，因此保持 Draft。

工作流 push 过滤仍只匹配原测试分支；推送本 PR 分支不触发该原生构建。历史报告中部分邻接工作树或早期任务文档链接记录当时环境，不保证在 fork 中可用；当前审查以本索引、Windows 逐轮记录和保留的原始证据为准。迁入文件逐字节与来源 Git blob 核对，未因迁入而重复运行测试或构建，也不把旧 SHA 上的通过记录写成本 PR 新 SHA 的运行结果。
