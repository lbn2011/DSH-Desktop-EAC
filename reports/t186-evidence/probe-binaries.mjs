// t186: 用交付插件（tgz 解包，sha256 与锁一致）里真实的 launcher.js 复现
// 「已安装布局下 Qt 二进制如何被解析」——纯路径逻辑，与平台无关。
import { discoverQtBinaries, resolveQtBinary, launchQtHost, QtLaunchError } from '/tmp/t186plug/package/lib/host/launcher.js';
import { existsSync } from 'node:fs';
const root = '/tmp/t186plug/package';           // 插件在 profile 里的落位根（模拟已安装场景）
const env = {};                                  // 没有 DSH_QT_APP_BINARY
console.log('candidates:', JSON.stringify(discoverQtBinaries({ root, env }), null, 0));
console.log('resolveQtBinary ->', resolveQtBinary({ root, env }));
try { launchQtHost({ root, env }); } catch (error) {
  console.log('launchQtHost threw:', error.name, '|', error.message, '| code =', error.code);
}
console.log('payload app actually lives at:', '/INSTALL/dsh-desktop/vendor/qt/windows-x64/app/dsh-qt-app.exe');
console.log('is that path among the candidates?', discoverQtBinaries({ root, env }).some(c => c.path.includes('vendor')));
