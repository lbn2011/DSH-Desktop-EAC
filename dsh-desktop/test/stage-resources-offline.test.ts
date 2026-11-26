import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// t156：这四条断言属于「装配脚本（tauri-shell/stage-resources.mjs）的离线安装契约」，
// 与内核清单工具（dsh-desktop/scripts/stage-kernel-manifest.mjs）没有关系。t154 把工具
// 迁出 tauri-shell/ 后，把它们留在 stage-kernel-manifest.test.ts 里会让「内核清单回归」
// 这个用例集在 tauri-shell/ 目录缺席时整片 ENOENT 失败（t155 F1）。所以整体搬到这里：
//   - 仍然读取**真实的**打包脚本（不是副本、不是夹具），断言因此持续有效；
//   - 文件名落在默认发现 glob（test/*.test.ts）内，npm test 与 CI 都会跑到。
const stageResources = readFileSync(
  new URL('../../tauri-shell/stage-resources.mjs', import.meta.url),
  'utf8',
);

test('staging blocks lifecycle scripts and explicitly reapplies dependency patches', () => {
  // P0 修订（ADR 0004）：装配不再在 staged 树里跑 npm ci —— lockfile 中
  // file:vendor/kernel 条目的 integrity 与磁盘 tarball 不一致，npm ci 必然
  // EINTEGRITY，并在回滚时撞 EPERM。生产依赖改为从 dsh-desktop/node_modules
  // 离线复制（stage-node-modules.mjs），因此「禁止生命周期脚本」这条约束
  // 改为断言：装配路径里不存在任何 npm 安装调用，且补丁仍显式重放。
  assert.doesNotMatch(stageResources, /execSync\(\s*[`'"]npm (ci|install)/, '不得在装配期执行 npm ci/install');
  assert.doesNotMatch(stageResources, /--ignore-scripts/);
  assert.match(stageResources, /stageProductionNodeModules/);
  assert.match(stageResources, /patch-deps\.js/);
});

test('the packaging script is the real one, not a fixture copy', () => {
  // 搬迁后最容易发生的退化是「把脚本内容抄进测试」。这里断言读到的是真实文件：
  // 它以 'use strict' 开头、引用同目录的 stage-node-modules.mjs，并自带装配期
  // 的前置检查文案（缺 node_modules 时直接报错），这些都是原脚本独有特征。
  assert.match(stageResources, /^'use strict';/);
  assert.match(stageResources, /from '\.\/stage-node-modules\.mjs'/);
  assert.match(stageResources, /生产依赖源树不存在/);
});

test('the kernel manifest test no longer reads the old shell directory', () => {
  // 这条守卫固化 t156 的拆分本身：内核清单用例集必须能在没有旧壳目录的环境里
  // 独立运行，因此它不得再引用该目录下的任何文件路径（注释里提及历史演进不算）。
  const kernelManifestTest = readFileSync(
    new URL('./stage-kernel-manifest.test.ts', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(
    kernelManifestTest,
    /\.\.\/\.\.\/tauri-shell/,
    '内核清单用例集不得再按相对路径读取旧壳目录',
  );
  assert.doesNotMatch(kernelManifestTest, /readFileSync\(\s*new URL\(\s*'\.\.\/\.\.\//);
});