import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  absolutizeKernelFileReferences,
  withAbsolutizedKernelManifests,
} from '../scripts/stage-kernel-manifest.mjs';
import * as kernelManifest from '../scripts/stage-kernel-manifest.mjs';

// t156：本用例集只覆盖内核清单工具本身（纯字符串替换 + 清单临时改写/还原）。
// 「装配期不得跑 npm ci」「补丁必须重放」这类断言读的是 tauri-shell/stage-resources.mjs，
// 属于打包脚本的离线契约，已整体迁到 stage-resources-offline.test.ts —— 那里仍读真实
// 脚本。这样本文件不再触碰旧壳目录，没有 tauri-shell/ 时也能独立通过（t155 F1）。

test('staging manifest uses one absolute kernel root for root and transitive overrides', () => {
  const source = JSON.stringify({
    dependencies: {
      '@deepseek-ai/dsh': 'file:vendor/kernel/0.1.2/deepseek-ai-dsh.tgz',
    },
    overrides: {
      '@deepseek-ai/schemastery': 'file:vendor/kernel/0.1.2/deepseek-ai-schemastery.tgz',
    },
    untouched: 'file:vendor/npm',
  });
  const kernel = path.join('H:\\build root', 'staged-resources', 'vendor', 'kernel');
  const absoluteKernel = path.resolve(kernel).replaceAll('\\', '/');

  const result = absolutizeKernelFileReferences(source, kernel);

  assert.match(result, new RegExp(`file:${escapeRegex(absoluteKernel)}/0\\.1\\.2/deepseek-ai-dsh\\.tgz`));
  assert.match(result, new RegExp(`file:${escapeRegex(absoluteKernel)}/0\\.1\\.2/deepseek-ai-schemastery\\.tgz`));
  assert.match(result, /file:vendor\/npm/);
  assert.doesNotMatch(result, /file:vendor\/kernel\//);
});

test('kernel manifest rewrite is restored after success and failure', () => {
  const temp = mkdtempSync(path.join(os.tmpdir(), 'dsh-kernel-manifest-'));
  try {
    const manifests = [path.join(temp, 'package.json'), path.join(temp, 'package-lock.json')];
    const originals = manifests.map((manifest, index) => JSON.stringify({
      index,
      resolved: 'file:vendor/kernel/0.1.2/example.tgz',
    }) + '\n');
    manifests.forEach((manifest, index) => writeFileSync(manifest, originals[index]));

    withAbsolutizedKernelManifests(manifests, path.join(temp, 'vendor', 'kernel'), () => {
      for (const manifest of manifests) {
        assert.doesNotMatch(readFileSync(manifest, 'utf8'), /file:vendor\/kernel\//);
      }
    });
    manifests.forEach((manifest, index) => assert.equal(readFileSync(manifest, 'utf8'), originals[index]));

    assert.throws(() => withAbsolutizedKernelManifests(
      manifests,
      path.join(temp, 'vendor', 'kernel'),
      () => { throw new Error('expected failure'); },
    ), /expected failure/);
    manifests.forEach((manifest, index) => assert.equal(readFileSync(manifest, 'utf8'), originals[index]));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('the kernel manifest helper lives beside its only product caller', () => {
  // t154：该模块从 tauri-shell/ 迁入 dsh-desktop/scripts/，成为删除 Rust 壳目录的
  // 前置条件。ci:install 是每个 CI job 的必经步骤，所以「跑 ci:install 就必须存在
  // tauri-shell/ 目录」曾是一条产品级耦合。这里把它固化为回归：
  //   1. 调用方与被调用方同目录，不再跨目录引用 tauri-shell；
  //   2. 两个导出名保持不变（跨文件契约）。
  const installer = readFileSync(
    new URL('../scripts/npm-ci-with-kernel.mjs', import.meta.url),
    'utf8',
  );
  assert.match(installer, /from '\.\/stage-kernel-manifest\.mjs'/, '调用方必须与本模块同目录');
  assert.doesNotMatch(installer, /tauri-shell/, 'ci:install 不得再依赖 tauri-shell 目录');
  assert.doesNotMatch(
    readFileSync(new URL('../scripts/stage-kernel-manifest.mjs', import.meta.url), 'utf8'),
    /tauri-shell/,
    '本模块自身不得引用 tauri-shell',
  );
});

test('the helper exports exactly the two names the installer contract needs', () => {
  // 导出面收窄是刻意的：多出来的导出意味着有人开始把壳的职责搬进来。
  assert.deepEqual(
    Object.keys(kernelManifest).sort(),
    ['absolutizeKernelFileReferences', 'withAbsolutizedKernelManifests'],
  );
});

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
