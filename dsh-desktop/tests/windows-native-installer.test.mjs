// Red/green tests for installer/windows/ — the Qt-native NSIS recipe.
//
// The two test installers that exist today (t75, t140) were produced by hand: the NSIS
// sources lived in a build machine's temporary directory, the payload path and the output
// name were edited by hand, and nothing in the repository said which files the uninstaller
// was allowed to delete. This suite pins the replacement: a small recipe that reads the
// staged tree's own `stage-manifest.json`, derives every path from it, and refuses to build
// when the tree does not match what the assembler promised.
//
// Everything runs offline on KB-scale fixtures. The real NSIS compiler is exercised (Linux
// cross-compile, which is how the existing installers were built) and its output is opened
// with 7z so the assertions are about the bytes in the archive, not about the script text.
// Windows-side behaviour that a Linux cross-compile cannot show — the shortcut actually
// launching, the uninstaller running — is asserted statically and called out as such.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INSTALLER_DIR = path.join(REPO, 'installer', 'windows');
const BUILD = path.join(INSTALLER_DIR, 'build.mjs');
const INSTALLER_NSI = path.join(INSTALLER_DIR, 'installer.nsi');
const LAUNCHER_NSI = path.join(INSTALLER_DIR, 'launcher.nsi');
const README = path.join(INSTALLER_DIR, 'README.md');

const MAKENSIS = process.env.MAKENSIS ?? 'makensis';
const SEVENZ = process.env.SEVENZ ?? '7z';
const HAVE_MAKENSIS = spawnSync(MAKENSIS, ['-VERSION'], { encoding: 'utf8' }).status === 0;
const HAVE_7Z = spawnSync(SEVENZ, ['i'], { encoding: 'utf8' }).status === 0;
const NEEDS_NSIS = HAVE_MAKENSIS && HAVE_7Z
  ? false
  : `needs a real ${MAKENSIS} and ${SEVENZ} on PATH (Linux cross-compile)`;

const APP_ID = 'com.deepseek.dsh.desktop';
const STUB = 'EAC-Qt.exe';
const STUB_NODE = 'node/node.exe';
const BUNDLED_NODE = 'dsh-desktop/vendor/node/node.exe';
const ENTRY = 'dsh-desktop/scripts/desktop-launch.js';
const QT_CACHE = 'dsh-desktop/vendor/qt/windows-x64';
const VC_REDIST = 'vc_redist.x64.exe';
const LICENSE = 'licenses/许可说明.txt';
const OWNED = '.eac-qt-owned.txt';

// ---------------------------------------------------------------- helpers

const tmps = [];
function tmpdir(prefix = 't164-installer-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmps.push(dir);
  return dir;
}
process.on('exit', () => {
  for (const dir of tmps) fs.rmSync(dir, { recursive: true, force: true });
});

function writeFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

// A PE file is only ever inspected, never executed here: the MZ header plus a payload of
// distinct bytes is enough to prove the archive carries the pinned input unchanged.
function peBytes(size = 2048, fill = 0x5a) {
  const buffer = Buffer.alloc(size, fill);
  buffer.write('MZ', 0, 'latin1');
  return buffer;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    ...options,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    text: `${result.stdout ?? ''}${result.stderr ?? ''}`,
  };
}

function runBuild(args, options = {}) {
  return run(process.execPath, [BUILD, ...args], options);
}

// ---------------------------------------------------------------- fixtures

// The tree `scripts/stage-windows-native.mjs` writes, cut down to the shape the recipe
// consumes. The manifest is the same document the assembler emits; the files below are the
// ones its own self-check requires, plus two names that exist to exercise quoting: a
// directory with a space in it, an extensionless file, and a Chinese file name (the t140
// installer already shipped one, so this is not a hypothetical).
function makePayload(root, overrides = {}) {
  const files = {
    [STUB]: peBytes(2048, 0x11),
    [STUB_NODE]: peBytes(3072, 0x22),
    [BUNDLED_NODE]: peBytes(3072, 0x22),
    [VC_REDIST]: peBytes(4096, 0x33),
    [LICENSE]: Buffer.from('EAC Qt 安装许可说明\n\nfixture licence text\n', 'utf8'),
    [ENTRY]: Buffer.from("'use strict';\n// fixture launcher\n", 'utf8'),
    'dsh-desktop/package.json': Buffer.from('{"name":"dsh-desktop","version":"6.1.0"}\n', 'utf8'),
    [`${QT_CACHE}/app/dsh-qt-app.exe`]: peBytes(5120, 0x44),
    [`${QT_CACHE}/addon/qt-bridge.node`]: peBytes(1536, 0x55),
    [`${QT_CACHE}/plugin/plugins/platforms/qwindows.dll`]: peBytes(1024, 0x66),
    'dsh-desktop/assets/noext': Buffer.from('extensionless\n', 'utf8'),
    'dsh-desktop/assets/dir with space/with space.txt': Buffer.from('spaced\n', 'utf8'),
  };
  const paths = [];
  for (const [relative, bytes] of Object.entries(files)) {
    const file = path.join(root, ...relative.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    paths.push(relative);
  }

  const manifest = {
    schemaVersion: 1,
    kind: 'windows-native-stage',
    generatedAt: '2026-01-01T00:00:00.000Z',
    platform: 'windows-x64',
    runtimeRoot: '/build/runtime',
    lock: 'dsh-desktop/scripts/qt-artifacts.lock.json',
    launcher: ENTRY,
    entry: `node ${ENTRY}`,
    installerStub: STUB,
    bundledNode: BUNDLED_NODE,
    stubNode: STUB_NODE,
    vcRedist: VC_REDIST,
    fixedInputs: [
      { role: 'launcher', source: 'EAC-Qt.exe', dest: STUB, size: 2048, sha256: sha256(files[STUB]) },
      { role: 'node', source: 'node.exe', dest: BUNDLED_NODE, size: 3072, sha256: sha256(files[BUNDLED_NODE]) },
      { role: 'vc-redist', source: 'vc_redist.x64.exe', dest: VC_REDIST, size: 4096, sha256: sha256(files[VC_REDIST]) },
      { role: 'license', source: '许可说明.txt', dest: LICENSE, size: files[LICENSE].length, sha256: sha256(files[LICENSE]) },
    ],
    qt: {
      platform: 'windows-x64',
      cache: QT_CACHE,
      app: 'dsh-qt-app.exe',
      addon: 'qt-bridge.node',
      plugin: 'plugin',
    },
    entries: [],
    selected: {},
    ...overrides.manifest,
  };
  writeFile(path.join(root, 'stage-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return { root, files, manifest, paths };
}

function rewriteManifest(root, mutate) {
  const file = path.join(root, 'stage-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  mutate(manifest);
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
}

// ---------------------------------------------------------------- 7z inspection

// `7z l -slt` on an NSIS installer lists the archive's own members, so the payload layout
// inside the finished Setup.exe can be checked without running it. Paths come back with
// backslashes, as Windows will see them.
function listArchive(archive) {
  const result = run(SEVENZ, ['l', '-slt', archive]);
  assert.equal(result.status, 0, `7z l failed: ${result.text}`);
  const entries = new Map();
  let current = null;
  for (const line of result.stdout.split('\n')) {
    if (line.startsWith('Path = ')) {
      current = line.slice('Path = '.length).trim();
      entries.set(current, { path: current });
    } else if (current !== null && line.startsWith('Size = ')) {
      entries.get(current).size = Number(line.slice('Size = '.length).trim());
    }
  }
  entries.delete(archive);
  const normalized = new Map();
  for (const entry of entries.values()) {
    normalized.set(entry.path.replace(/\\/g, '/').toLowerCase(), entry);
  }
  return normalized;
}

function extract(archive, member, dir) {
  const result = run(SEVENZ, ['x', '-y', `-o${dir}`, archive, member]);
  assert.equal(result.status, 0, `7z x ${member} failed: ${result.text}`);
  const file = path.join(dir, ...member.split('\\'));
  assert.ok(fs.existsSync(file), `7z x reported success but ${file} is missing`);
  return file;
}

// ---------------------------------------------------------------- recipe text

function readNsi(file) {
  assert.ok(fs.existsSync(file), `${path.relative(REPO, file)} is missing`);
  return fs.readFileSync(file, 'utf8');
}

// Strip comments so "the script never does X" assertions cannot be satisfied or broken by
// a comment that merely mentions X.
function nsiCode(text) {
  return text
    .split('\n')
    .map((line) => line.replace(/^\s*;.*$/, ''))
    .join('\n');
}

// ---------------------------------------------------------------- 1. the recipe exists

test('the installer recipe is version-controlled where the contract says', () => {
  for (const file of [INSTALLER_NSI, LAUNCHER_NSI, BUILD, README]) {
    assert.ok(fs.existsSync(file), `${path.relative(REPO, file)} is missing`);
    assert.ok(fs.statSync(file).size > 0, `${path.relative(REPO, file)} is empty`);
  }
});

test('installer.nsi refuses to compile without the defines build.mjs injects', () => {
  const code = nsiCode(readNsi(INSTALLER_NSI));
  for (const name of [
    'EAC_PAYLOAD',
    'EAC_OUTFILE',
    'EAC_APP_VERSION',
    'EAC_STUB',
    'EAC_STUB_NODE',
    'EAC_ENTRY_JS',
    'EAC_QT_CACHE',
    'EAC_LICENSE_FILE',
    'EAC_FILES_MANIFEST',
  ]) {
    assert.match(code, new RegExp(`!ifndef\\s+${name}\\b`), `${name} has no !ifndef guard`);
  }
  // A bare `!define` of a build machine path is exactly what the hand-made installers did.
  assert.doesNotMatch(code, /!define\s+EAC_PAYLOAD\s+["']?[/\\]/, 'EAC_PAYLOAD must not be defaulted to a path');
});

test('no NSIS source carries a build machine path or the old test identity', () => {
  for (const file of [INSTALLER_NSI, LAUNCHER_NSI]) {
    const code = nsiCode(readNsi(file));
    assert.doesNotMatch(code, /\/(data|var\/tmp|home|tmp|dev\/shm)\//, `${path.basename(file)} names a build path`);
    assert.doesNotMatch(code, /EACQtTest/, `${path.basename(file)} still uses the test-only identity`);
  }
  assert.match(nsiCode(readNsi(INSTALLER_NSI)), new RegExp(APP_ID.replace(/\./g, '\\.')));
});

// ---------------------------------------------------------------- 2. payload consumption

test('build.mjs derives every define from stage-manifest.json (dry run)', () => {
  const payload = makePayload(path.join(tmpdir(), 'payload'));
  const out = path.join(tmpdir(), 'out', `${STUB}.exe`);
  const result = runBuild(['--payload', payload.root, '--out', out, '--dry-run']);

  assert.equal(result.status, 0, result.text);
  const plan = JSON.parse(result.stdout.slice(result.stdout.indexOf('{')));
  assert.equal(plan.payload, payload.root);
  assert.equal(plan.installerStub, STUB);
  assert.equal(plan.stubNode, STUB_NODE);
  assert.equal(plan.entry, ENTRY);
  assert.equal(plan.qtCache, QT_CACHE);
  assert.equal(plan.appId, APP_ID);
  assert.equal(plan.version, '6.1.0', 'version defaults to the payload dsh-desktop/package.json');
  assert.equal(plan.license, path.join(payload.root, ...LICENSE.split('/')));
  assert.equal(plan.out, out);
  assert.equal(fs.existsSync(out), false, 'a dry run writes nothing');
  // Every staged file plus the stage manifest itself, which is part of the payload.
  assert.equal(plan.ownedFiles, payload.paths.length + 1, 'every payload file is claimed by the installer');
});

test('the ownership record lists exactly the payload files, as relative paths', () => {
  const payload = makePayload(path.join(tmpdir(), 'payload'));
  const work = tmpdir('t164-work-');
  const out = path.join(tmpdir(), 'out', 'setup.exe');
  const result = runBuild(['--payload', payload.root, '--out', out, '--work', work, '--dry-run']);
  assert.equal(result.status, 0, result.text);

  const record = fs.readFileSync(path.join(work, OWNED), 'utf8');
  const lines = record.split('\n').filter((line) => line !== '' && !line.startsWith('#'));
  const claimed = lines.filter((line) => line.startsWith('F ')).map((line) => line.slice(2));
  assert.deepEqual(claimed.sort(), [...payload.paths, 'stage-manifest.json'].sort());

  for (const line of lines) {
    assert.match(line, /^[FD] [^/\\][^\\]*$/, `ownership line must be a relative POSIX path: ${line}`);
    assert.doesNotMatch(line, /(^|\/)\.\.(\/|$)/, `ownership line escapes the install directory: ${line}`);
  }
  // Directories are removed after their contents, so they must be listed deepest first.
  const dirs = lines.filter((line) => line.startsWith('D ')).map((line) => line.slice(2));
  const depths = dirs.map((dir) => dir.split('/').length);
  assert.deepEqual(depths, [...depths].sort((a, b) => b - a), `directories are not deepest-first: ${dirs}`);
  assert.ok(dirs.includes('dsh-desktop'), 'the tree roots are owned too');
});

test('build.mjs refuses a payload that is missing a file the manifest promises', () => {
  const payload = makePayload(path.join(tmpdir(), 'payload'));
  fs.rmSync(path.join(payload.root, STUB));
  const result = runBuild(['--payload', payload.root, '--out', path.join(tmpdir(), 'out', 's.exe'), '--dry-run']);
  assert.equal(result.status, 1, result.text);
  assert.match(result.text, /installerStub/);
  assert.match(result.text, new RegExp(STUB.replace('.', '\\.')));
});

test('build.mjs refuses a directory that is not a staged tree', () => {
  const payload = makePayload(path.join(tmpdir(), 'payload'));
  fs.rmSync(path.join(payload.root, 'stage-manifest.json'));
  const result = runBuild(['--payload', payload.root, '--out', path.join(tmpdir(), 'out', 's.exe'), '--dry-run']);
  assert.equal(result.status, 1, result.text);
  assert.match(result.text, /stage-manifest\.json/);
  assert.match(result.text, /stage-windows-native/);
});

test('build.mjs refuses to use the launcher JS as the shortcut target', () => {
  const payload = makePayload(path.join(tmpdir(), 'payload'));
  rewriteManifest(payload.root, (manifest) => {
    manifest.installerStub = ENTRY;
  });
  const result = runBuild(['--payload', payload.root, '--out', path.join(tmpdir(), 'out', 's.exe'), '--dry-run']);
  assert.equal(result.status, 1, result.text);
  assert.match(result.text, /installerStub/);
  assert.match(result.text, /\.exe/);
});

test('build.mjs refuses a manifest that is not a windows-native stage', () => {
  const payload = makePayload(path.join(tmpdir(), 'payload'));
  rewriteManifest(payload.root, (manifest) => {
    manifest.kind = 'tauri-stage';
  });
  const bad = runBuild(['--payload', payload.root, '--out', path.join(tmpdir(), 'out', 's.exe'), '--dry-run']);
  assert.equal(bad.status, 1, bad.text);
  assert.match(bad.text, /windows-native-stage/);

  const other = makePayload(path.join(tmpdir(), 'payload2'));
  rewriteManifest(other.root, (manifest) => {
    manifest.platform = 'linux-x64';
  });
  const wrongPlatform = runBuild(['--payload', other.root, '--out', path.join(tmpdir(), 'out', 's.exe'), '--dry-run']);
  assert.equal(wrongPlatform.status, 1, wrongPlatform.text);
  assert.match(wrongPlatform.text, /windows-x64/);
});

test('build.mjs refuses to overwrite an existing installer', () => {
  const payload = makePayload(path.join(tmpdir(), 'payload'));
  const out = writeFile(path.join(tmpdir(), 'out', 'delivered-setup.exe'), 'previous delivery\n');
  const result = runBuild(['--payload', payload.root, '--out', out, '--dry-run']);
  assert.equal(result.status, 1, result.text);
  assert.match(result.text, /exists/);
  assert.equal(fs.readFileSync(out, 'utf8'), 'previous delivery\n', 'the delivered file is untouched');
});

test('build.mjs refuses an output inside the payload it is packaging', () => {
  const payload = makePayload(path.join(tmpdir(), 'payload'));
  const result = runBuild(['--payload', payload.root, '--out', path.join(payload.root, 'setup.exe'), '--dry-run']);
  assert.equal(result.status, 1, result.text);
  assert.match(result.text, /inside the payload/);
});

test('usage errors exit 2', () => {
  assert.equal(runBuild([]).status, 2);
  assert.equal(runBuild(['--payload']).status, 2);
  assert.equal(runBuild(['--nonsense']).status, 2);
  assert.equal(runBuild(['--help']).status, 0);
});

// ---------------------------------------------------------------- 3. real NSIS build

test('a real makensis build produces an installer that carries the payload', { skip: NEEDS_NSIS }, () => {
  const payload = makePayload(path.join(tmpdir(), 'payload'));
  const outDir = tmpdir('t164-out-');
  const out = path.join(outDir, 'EAC-Qt-Setup.exe');
  const work = tmpdir('t164-work-');
  const result = runBuild(['--payload', payload.root, '--out', out, '--work', work]);
  assert.equal(result.status, 0, result.text);
  assert.ok(fs.existsSync(out), 'no installer was written');
  assert.ok(fs.statSync(out).size > 4096, 'the installer is implausibly small');

  const listing = listArchive(out);
  const paths = [...listing.keys()];
  // The uninstaller is not an archive member: NSIS generates it at install time from data 7z
  // does not expose as a file (measured on this build — the listing carries the payload and
  // the plugin DLLs only). Its existence is therefore pinned on the script.
  assert.match(
    nsiCode(readNsi(INSTALLER_NSI)),
    /WriteUninstaller\s+"\$INSTDIR\\Uninstall\.exe"/,
    'the installer never writes an uninstaller',
  );

  // Every payload file is present at the same relative path, with the same size.
  for (const relative of payload.paths) {
    const member = listing.get(relative.toLowerCase());
    assert.ok(member !== undefined, `${relative} is not in the installer`);
    assert.equal(member.size, payload.files[relative].length, `${relative} changed size in the archive`);
  }
  // The two names that only exist to exercise quoting survived.
  assert.ok(listing.has('dsh-desktop/assets/dir with space/with space.txt'), 'spaced path missing from archive');
  assert.ok(listing.has('dsh-desktop/assets/noext'), 'extensionless file missing from archive');
  assert.ok(listing.has(LICENSE.toLowerCase()), 'non-ASCII licence name missing from archive');

  // The pinned bytes are the bytes that ship: extract and compare digests.
  const extracted = tmpdir('t164-x-');
  for (const relative of [STUB, STUB_NODE, `${QT_CACHE}/addon/qt-bridge.node`, LICENSE]) {
    const member = listing.get(relative.toLowerCase()).path;
    const file = extract(out, member, path.join(extracted, sha256(Buffer.from(relative)).slice(0, 8)));
    assert.equal(sha256(fs.readFileSync(file)), sha256(payload.files[relative]), `${relative} did not survive the archive`);
  }
});

test('the installer carries an ownership record that matches the payload', { skip: NEEDS_NSIS }, () => {
  const payload = makePayload(path.join(tmpdir(), 'payload'));
  const out = path.join(tmpdir(), 'out', 'setup.exe');
  const result = runBuild(['--payload', payload.root, '--out', out]);
  assert.equal(result.status, 0, result.text);

  const listing = listArchive(out);
  const member = listing.get(OWNED);
  assert.ok(member !== undefined, `${OWNED} is not in the installer`);

  const file = extract(out, member.path, tmpdir('t164-owned-'));
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter((line) => line !== '');
  const claimed = lines.filter((line) => line.startsWith('F ')).map((line) => line.slice(2));
  assert.deepEqual(claimed.sort(), [...payload.paths, 'stage-manifest.json'].sort());
  assert.ok(claimed.includes(STUB), 'the shortcut target must be owned by the installer');
  assert.ok(!claimed.includes(OWNED.slice(1)), 'the ownership record itself is deleted explicitly, not claimed');
});

test('paths with spaces survive both the payload root and the output name', { skip: NEEDS_NSIS }, () => {
  const base = tmpdir('t164 spaced ');
  const payload = makePayload(path.join(base, 'payload with space'));
  const out = path.join(base, 'out dir with space', 'EAC Qt Setup.exe');
  const result = runBuild(['--payload', payload.root, '--out', out]);
  assert.equal(result.status, 0, result.text);
  assert.ok(fs.existsSync(out), 'the installer was not written to a spaced path');

  const listing = listArchive(out);
  for (const relative of payload.paths) {
    assert.ok(listing.has(relative.toLowerCase()), `${relative} missing when the payload root has spaces`);
  }
});

test('the launcher stub builds on its own and reads the payload manifest', { skip: NEEDS_NSIS }, () => {
  const payload = makePayload(path.join(tmpdir(), 'payload'));
  const out = path.join(tmpdir(), 'out', 'EAC-Qt.exe');
  const result = runBuild(['--payload', payload.root, '--out', out, '--stub-only']);
  assert.equal(result.status, 0, result.text);
  assert.ok(fs.existsSync(out), 'no stub was written');
  assert.ok(fs.statSync(out).size > 1024, 'the stub is implausibly small');

  const listing = listArchive(out);
  // A stub is a single silent executable, not a tree.
  assert.deepEqual([...listing.keys()].filter((name) => !name.startsWith('$')), []);
});

// ---------------------------------------------------------------- 4. what Windows will do

// These assertions are static on purpose: a Linux cross-compile cannot show a shortcut
// launching or an uninstaller running. They pin the contract the Windows run must satisfy.

test('the shortcut points at the staged stub, in the install directory, as working directory', () => {
  const code = nsiCode(readNsi(INSTALLER_NSI));
  const shortcuts = [...code.matchAll(/^\s*CreateShortCut\s+"([^"]+)"\s+"([^"]+)"(.*)$/gm)];
  assert.ok(shortcuts.length >= 2, 'expected desktop and start menu shortcuts');

  for (const [, link, target, rest] of shortcuts) {
    assert.match(link, /\.lnk$/i, `shortcut without a .lnk name: ${link}`);
    // The uninstall shortcut is recognised by what it points at, not by its label: the
    // label is localised, the target is not.
    if (/Uninstall\.exe/i.test(target)) {
      assert.match(target, /\$INSTDIR\\Uninstall\.exe/, `uninstall shortcut target: ${target}`);
      continue;
    }
    assert.equal(target, '$INSTDIR\\${EAC_STUB}', `desktop shortcut target must be the staged stub: ${target}`);
    assert.doesNotMatch(target, /\.js/i, 'the launcher JS is not an executable');
    assert.doesNotMatch(rest, /\.js/i);
  }

  // NSIS takes a shortcut's working directory from $OUTDIR, so the shortcut must be created
  // while the output directory is the install directory.
  const shortcutAt = code.search(/^\s*CreateShortCut\s+"\$DESKTOP/m);
  assert.ok(shortcutAt > 0, 'no desktop shortcut');
  const before = code.slice(0, shortcutAt);
  const lastSetOutPath = before.lastIndexOf('SetOutPath');
  assert.ok(lastSetOutPath > 0, 'no SetOutPath before the desktop shortcut');
  assert.match(before.slice(lastSetOutPath, lastSetOutPath + 40), /SetOutPath\s+"\$INSTDIR"/);

  // The install directory the shortcut lives in is a path with a space in it, by default.
  const installDir = code.match(/^\s*InstallDir\s+"([^"]+)"/m);
  assert.ok(installDir !== null, 'no default InstallDir');
  assert.match(installDir[1], /EAC Qt/, `the default install path should contain a space: ${installDir[1]}`);
});

test('the stub runs the bundled node on desktop-launch.js with --node', () => {
  const code = nsiCode(readNsi(LAUNCHER_NSI));
  const exec = code.match(/nsExec::Exec\s+'(.*)'/);
  assert.ok(exec !== null, 'the stub does not exec anything');
  const line = exec[1];
  assert.match(line, /"\$EXEDIR\\\$\{EAC_STUB_NODE\}"/, `node path must be quoted and payload-relative: ${line}`);
  assert.match(line, /"\$EXEDIR\\\$\{EAC_ENTRY_JS\}"/, `entry must be quoted and payload-relative: ${line}`);
  assert.match(line, /--node\s+"\$EXEDIR\\\$\{EAC_STUB_NODE\}"/, `the node is passed to the launcher: ${line}`);
  assert.match(code, /QT_PLUGIN_PATH/, 'the Qt plugin path is set for the Qt process');
  assert.match(code, /\$\{EAC_QT_CACHE\}/, 'the Qt plugin path comes from the manifest, not a literal');
});

test('uninstall removes only what the installer owns and keeps user data', () => {
  const code = nsiCode(readNsi(INSTALLER_NSI));
  const uninstall = code.slice(code.search(/Section\s+"?Uninstall"?/i));
  assert.ok(uninstall.length > 0, 'no uninstall section');

  // The dangerous primitive the hand-made installers used.
  assert.doesNotMatch(uninstall, /RMDir\s+\/r\s+"?\$INSTDIR/i, 'RMDir /r $INSTDIR would delete user files');
  assert.doesNotMatch(uninstall, /RMDir\s+\/r\s+"?\$PROFILE/i);

  // Ownership record drives the deletion, and its absence stops it.
  assert.match(uninstall, /\$\{EAC_OWNED\}"/, 'the ownership record path must be used by name');
  assert.match(uninstall, /FileOpen[^\n]*\$INSTDIR\\\$\{EAC_OWNED\}/, 'the uninstaller reads the record');
  assert.match(uninstall, /FileRead/, 'the uninstaller walks the record');
  assert.match(uninstall, /StrCmp\s+\$2\s+"F "/, 'file entries are deleted');
  assert.match(uninstall, /StrCmp\s+\$2\s+"D "/, 'directory entries are removed');
  assert.match(uninstall, /RMDir\s+"\$INSTDIR\\\$3"/, 'owned directories are removed one by one');

  // User data is named, not touched: the profile directories hold the DSH home.
  for (const userPath of ['$PROFILE', '$APPDATA', '$LOCALAPPDATA', '$DOCUMENTS']) {
    const touched = new RegExp(`(Delete|RMDir)\\s+"?${userPath.replace(/\$/g, '\\$')}`, 'i');
    assert.doesNotMatch(uninstall, touched, `the uninstaller must not delete ${userPath}`);
  }
  assert.match(code, /\.dsh/, 'the installer must tell the user that %USERPROFILE%\\.dsh is kept');
});

test('install and uninstall share one identity, and uninstall checks it', () => {
  const code = nsiCode(readNsi(INSTALLER_NSI));
  const writes = [...code.matchAll(/WriteRegStr\s+HKLM\s+"([^"]+)"\s+"([^"]+)"/g)].map((m) => `${m[1]}::${m[2]}`);
  assert.ok(writes.length > 0, 'nothing is written to the registry');
  // The registry key is written through the app id define, so the identity lives in exactly
  // one place — and the default it falls back to is the release identity, not the t75 test one.
  assert.match(code, /!define\s+EAC_APP_ID\s+"com\.deepseek\.dsh\.desktop"/, 'the default app id is not the release identity');
  assert.ok(
    writes.some((write) => write === 'Software\\${EAC_APP_ID}::InstallDir'),
    `the install directory is not recorded under the app id: ${writes.join(', ')}`,
  );
  assert.ok(
    writes.some((write) => write.includes('Uninstall\\${EAC_APP_ID}')),
    'no uninstall entry under the app id',
  );

  const uninstall = code.slice(code.search(/Section\s+"?Uninstall"?/i));
  assert.match(uninstall, /ReadRegStr[^\n]*Software\\\$\{EAC_APP_ID\}[^\n]*InstallDir/, 'uninstall does not verify the install directory');
  assert.match(uninstall, /IfFileExists\s+"\$INSTDIR\\\$\{EAC_OWNED\}"/, 'uninstall does not verify the ownership record');
  assert.match(uninstall, /DeleteRegKey\s+HKLM\s+"Software\\\$\{EAC_APP_ID\}"/, 'uninstall leaves the app key behind');
});
