#!/usr/bin/env node
// Qt-native Windows installer recipe — the version-controlled replacement for the two
// hand-made installers (t75, t140), whose NSIS sources lived in a build machine's
// temporary directory and were edited per build.
//
// This driver owns every path in the build. It reads the staged tree's own
// `stage-manifest.json` (written by dsh-desktop/scripts/stage-windows-native.mjs) and
// derives the shortcut target, the node used by the launcher stub, the entry script, the
// Qt runtime directory, the licence page and the version from it — then refuses to compile
// when the tree does not contain what the manifest promised. Nothing is downloaded, nothing
// is installed, and no absolute build path is ever written into the NSIS sources.
//
// It also generates the ownership record that ships inside the installer: one line per
// payload file, plus the directories deepest-first. The uninstaller deletes from that record
// and nothing else, so user data in the install directory is never touched.
//
// Works on Linux (cross-compile, which is how the existing installers were built) and on
// Windows, because it only needs Node and makensis on PATH.
//
// Usage: build.mjs --payload <dir> --out <file> [--version <v>] [--work <dir>]
//                  [--makensis <path>] [--license <file>] [--stub-only] [--dry-run]
// Exit codes: 0 built (or dry run), 1 refused/failed, 2 usage.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const INSTALLER_NSI = path.join(HERE, 'installer.nsi');
const LAUNCHER_NSI = path.join(HERE, 'launcher.nsi');

const APP_ID = 'com.deepseek.dsh.desktop';
const APP_NAME = 'EAC Qt';
const MANIFEST_NAME = 'stage-manifest.json';
const OWNED_NAME = '.eac-qt-owned.txt';
const STAGE_KIND = 'windows-native-stage';
const STAGE_PLATFORM = 'windows-x64';
// The Qt deployment ships its own icon when the NSIS contribution is available; the stub
// falls back to the stock icon when it is not, so a Windows build without that path works.
const DEFAULT_ICON = '/usr/share/nsis/Contrib/Graphics/Icons/nsis3-install-alt.ico';
// The licence page must show the product's own install notice, not whichever licence file
// sorts first. The staged licence set also carries third-party notices (Qt, Node, npm); they
// ship with the payload but are not the page a first-time user reads.
const PRODUCT_LICENSE = '安装许可说明.txt';

const USAGE = `usage: build.mjs --payload <staged dir> --out <file> [options]

  --payload <dir>     tree written by scripts/stage-windows-native.mjs (required)
  --out <file>        installer to write (never overwrites an existing file)
  --version <v>       version shown to the user (default: payload dsh-desktop/package.json)
  --work <dir>        keep generated files and the makensis log here
  --makensis <path>   makensis to run (default: $MAKENSIS or makensis on PATH)
  --license <file>    licence page text (default: the staged ${PRODUCT_LICENSE})
  --stub-only         build the launcher stub (EAC-Qt.exe) instead of the installer
  --dry-run           validate the payload and print the plan; compile nothing
  --help              this text

Exit codes: 0 built, 1 refused, 2 usage.`;

class UsageError extends Error {}
class RefusalError extends Error {}

function usage(message) {
  throw new UsageError(message);
}
function refuse(message) {
  throw new RefusalError(message);
}

// ---------------------------------------------------------------------------
// arguments
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = {
    payload: null,
    out: null,
    version: null,
    work: null,
    makensis: process.env.MAKENSIS ?? 'makensis',
    stubOnly: false,
    dryRun: false,
    help: false,
  };
  const takesValue = new Set(['--payload', '--out', '--version', '--work', '--makensis', '--license']);
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (takesValue.has(arg)) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) usage(`${arg} needs a value`);
      index += 1;
      if (arg === '--payload') opts.payload = value;
      else if (arg === '--out') opts.out = value;
      else if (arg === '--version') opts.version = value;
      else if (arg === '--work') opts.work = value;
      else if (arg === '--license') opts.license = value;
      else opts.makensis = value;
    } else if (arg === '--stub-only') opts.stubOnly = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg.startsWith('-')) usage(`unknown option ${arg}`);
    else usage(`unexpected argument ${arg}`);
  }
  return opts;
}

// ---------------------------------------------------------------------------
// the staged tree
// ---------------------------------------------------------------------------

function requirePayloadDir(dir) {
  if (dir === null) usage('--payload is required');
  const absolute = path.resolve(dir);
  if (!fs.existsSync(absolute) || !fs.statSync(absolute).isDirectory()) {
    refuse(`--payload is not a directory: ${absolute}`);
  }
  return absolute;
}

function readManifest(payload) {
  const file = path.join(payload, MANIFEST_NAME);
  if (!fs.existsSync(file)) {
    refuse(`--payload has no ${MANIFEST_NAME}: this is not a tree written by scripts/stage-windows-native.mjs`);
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    refuse(`${MANIFEST_NAME} is not valid JSON: ${error.message}`);
  }
  if (manifest.kind !== STAGE_KIND) {
    refuse(`${MANIFEST_NAME}.kind is ${JSON.stringify(manifest.kind)}, expected ${JSON.stringify(STAGE_KIND)}`);
  }
  if (manifest.platform !== STAGE_PLATFORM) {
    refuse(`${MANIFEST_NAME}.platform is ${JSON.stringify(manifest.platform)}, expected ${JSON.stringify(STAGE_PLATFORM)}`);
  }
  return manifest;
}

// Every path the recipe uses is a relative POSIX path inside the payload. It must be
// relative (a staged tree is relocatable), it must exist, and it must not escape.
function requirePayloadPath(payload, field, value) {
  if (typeof value !== 'string' || value === '') refuse(`${MANIFEST_NAME}.${field} is missing`);
  if (path.isAbsolute(value) || /^[A-Za-z]:/.test(value)) {
    refuse(`${MANIFEST_NAME}.${field} must be relative to the payload: ${value}`);
  }
  const normalized = value.split('\\').join('/');
  if (normalized.split('/').includes('..')) refuse(`${MANIFEST_NAME}.${field} escapes the payload: ${value}`);
  const absolute = path.join(payload, ...normalized.split('/'));
  if (!fs.existsSync(absolute)) refuse(`${MANIFEST_NAME}.${field} is not in the payload: ${value}`);
  return normalized;
}

// The same for a field that names a directory. Kept separate from requirePayloadPath so the
// type of every field is checked where it is used: a directory where a file is promised (or
// the other way round) is a broken staging tree, not a path to normalise.
function requirePayloadDirectory(payload, field, value) {
  const normalized = requirePayloadPath(payload, field, value);
  const absolute = path.join(payload, ...normalized.split('/'));
  let stats;
  try {
    stats = fs.lstatSync(absolute);
  } catch {
    refuse(`${MANIFEST_NAME}.${field} is not in the payload: expected a directory at ${absolute}`);
  }
  if (!stats.isDirectory()) refuse(`${MANIFEST_NAME}.${field} is not a directory: ${absolute}`);
  return normalized;
}

// A file the manifest promises, resolved under `root`. `lstat` on purpose: a staged tree is
// link-free (stage-native-common.mjs validates that), so a link here means the manifest and
// the tree disagree and the installer would ship something it cannot vouch for.
function requirePayloadFile(root, field, value) {
  if (typeof value !== 'string' || value === '') refuse(`${MANIFEST_NAME}.${field} is missing`);
  if (path.isAbsolute(value) || /^[A-Za-z]:/.test(value) || value.startsWith('/') || value.startsWith('\\')) {
    refuse(`${MANIFEST_NAME}.${field} must be relative: ${value}`);
  }
  const normalized = value.split('\\').join('/');
  if (normalized.split('/').includes('..')) refuse(`${MANIFEST_NAME}.${field} escapes its directory: ${value}`);
  const absolute = path.join(root, ...normalized.split('/'));
  let stats;
  try {
    stats = fs.lstatSync(absolute);
  } catch {
    refuse(`${MANIFEST_NAME}.${field} is not in the payload: expected a regular file at ${absolute}`);
  }
  if (!stats.isFile()) refuse(`${MANIFEST_NAME}.${field} is not a regular file: ${absolute}`);
  return normalized;
}

// The assembler (scripts/stage-windows-native.mjs, checkQtTree) records the Qt runtime as
// three different shapes, and the recipe has to read them as they are rather than reshape
// them: `app` is the list of deployed files, `addon` is the one .node prebuild, `plugin` is
// the one npm tarball. A string-typed `app` — which an earlier revision of this recipe
// accepted — never comes out of the real assembler, so accepting it hid a real mismatch.
function deriveQt(payload, manifest) {
  const qt = manifest.qt;
  if (qt === null || typeof qt !== 'object' || Array.isArray(qt)) {
    refuse(`${MANIFEST_NAME}.qt is null: a Qt-native installer needs the Qt runtime in the payload`);
  }
  const cache = requirePayloadDirectory(payload, 'qt.cache', qt.cache);
  const cacheDir = path.join(payload, ...cache.split('/'));

  if (!Array.isArray(qt.app) || qt.app.length === 0) {
    refuse(
      `${MANIFEST_NAME}.qt.app must be the assembler's non-empty array of deployed files ` +
        `(each one relative to ${cache}/app), not ${JSON.stringify(qt.app)}`,
    );
  }
  const appRoot = path.join(cacheDir, 'app');
  const app = qt.app.map((entry, index) => requirePayloadFile(appRoot, `qt.app[${index}]`, entry));
  if (!app.some((file) => /\.exe$/i.test(file))) {
    refuse(`${MANIFEST_NAME}.qt.app lists no executable (.exe): the Qt application binary is missing from ${appRoot}`);
  }
  if (!app.some((file) => /\.dll$/i.test(file))) {
    refuse(`${MANIFEST_NAME}.qt.app lists no .dll: the deployed Qt libraries are missing from ${appRoot}`);
  }
  if (!app.some((file) => /(^|\/)qt\.conf$/i.test(file))) {
    refuse(`${MANIFEST_NAME}.qt.app lists no qt.conf: the deployed Qt runtime is not usable`);
  }

  // The package kind is checked before the file is resolved: a manifest that names the wrong
  // kind of file is a different mistake from one whose file is absent, and the message has to
  // say which one happened.
  const addonRoot = path.join(cacheDir, 'addon');
  if (typeof qt.addon !== 'string' || !/\.node$/i.test(qt.addon)) {
    refuse(`${MANIFEST_NAME}.qt.addon must be the .node prebuild, not ${JSON.stringify(qt.addon)}`);
  }
  const addon = requirePayloadFile(addonRoot, 'qt.addon', qt.addon);
  const pluginRoot = path.join(cacheDir, 'plugin');
  if (typeof qt.plugin !== 'string' || !/\.tgz$/i.test(qt.plugin)) {
    refuse(`${MANIFEST_NAME}.qt.plugin must be the .tgz npm tarball, not ${JSON.stringify(qt.plugin)}`);
  }
  const plugin = requirePayloadFile(pluginRoot, 'qt.plugin', qt.plugin);

  return { cache, app, addon, plugin };
}

function derivePlan(payload, opts) {
  const manifest = readManifest(payload);

  // The shortcut target. This is the one path a mistake would turn into "double-clicking
  // the desktop icon opens Notepad", so the .exe requirement is explicit and the JS entry
  // is named in the error rather than silently accepted.
  const installerStub = requirePayloadFile(payload, 'installerStub', manifest.installerStub);
  if (!/\.exe$/i.test(installerStub)) {
    refuse(
      `installerStub must be an .exe (the staged launcher stub); ` +
        `${MANIFEST_NAME}.installerStub is ${installerStub}. ` +
        `The launcher JS (${manifest.launcher}) is not an executable and must not be the shortcut target.`,
    );
  }
  // These four are files, not just names: the launcher stub, the two copies of node.exe the
  // stub and desktop-launch.js run on, and the VC++ redistributable the installer executes.
  // A directory here would still satisfy "the path exists" and then ship an installer that
  // cannot start, so each one is resolved to a regular file before makensis is called.
  const stubNode = requirePayloadFile(payload, 'stubNode', manifest.stubNode);
  const bundledNode = requirePayloadFile(payload, 'bundledNode', manifest.bundledNode);
  const entry = requirePayloadFile(payload, 'launcher', manifest.launcher);
  const vcRedist = requirePayloadFile(payload, 'vcRedist', manifest.vcRedist);

  const qt = deriveQt(payload, manifest);

  // The licence page is compiled into the installer, so its file has to be named now.
  const license = deriveLicense(payload, manifest, opts);

  const version = deriveVersion(payload, manifest, opts.version);
  const out = requireOut(opts, payload, installerStub);

  const owned = walkPayload(payload);
  return {
    payload,
    out,
    version,
    installerStub,
    stubNode,
    bundledNode,
    entry,
    qtCache: qt.cache,
    qtApp: qt.app,
    qtAddon: qt.addon,
    qtPlugin: qt.plugin,
    license,
    vcRedist,
    appId: APP_ID,
    appName: APP_NAME,
    ownedFiles: owned.files,
    ownedDirs: owned.dirs,
    stubOnly: opts.stubOnly,
    dryRun: opts.dryRun,
  };
}

function deriveLicense(payload, manifest, opts) {
  if (opts.license !== undefined) {
    const chosen = path.resolve(opts.license);
    const relative = path.relative(payload, chosen);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      refuse(`--license must point inside the payload: ${chosen}`);
    }
    if (!fs.existsSync(chosen)) refuse(`--license does not exist: ${chosen}`);
    if (!fs.lstatSync(chosen).isFile()) refuse(`--license is not a regular file: ${chosen}`);
    return chosen;
  }

  const staged = (manifest.fixedInputs ?? []).filter((entry) => entry.role === 'license');
  const resolved = staged.map((entry) => requirePayloadPath(payload, 'fixedInputs[license].dest', entry.dest));
  const matches = resolved.filter((relative) => relative.split('/').pop() === PRODUCT_LICENSE);
  if (matches.length === 1) return path.join(payload, ...matches[0].split('/'));
  if (matches.length > 1) {
    refuse(`the payload stages ${matches.length} licence files named ${PRODUCT_LICENSE}: ${matches.join(', ')}`);
  }

  // The assembler may also fill licenses/ without a fixed input; accept the notice there.
  const fallback = path.join(payload, 'licenses', PRODUCT_LICENSE);
  if (fs.existsSync(fallback) && fs.lstatSync(fallback).isFile()) return fallback;

  refuse(
    `the installer page needs the product install notice ${PRODUCT_LICENSE}, but the payload stages none: ` +
      `${resolved.length === 0 ? 'no fixedInputs[role=license] at all' : resolved.join(', ')}; ` +
      `add it as a fixed input or pass --license`,
  );
}

function deriveVersion(payload, manifest, override) {
  let version = override;
  if (version === null) {
    const packageFile = path.join(payload, 'dsh-desktop', 'package.json');
    if (fs.existsSync(packageFile)) {
      try {
        version = JSON.parse(fs.readFileSync(packageFile, 'utf8')).version ?? null;
      } catch {
        version = null;
      }
    }
  }
  if (version === null) {
    refuse('no version: pass --version, or stage a payload whose dsh-desktop/package.json has one');
  }
  if (!/^\d+(\.\d+){1,3}$/.test(version)) refuse(`version ${JSON.stringify(version)} is not numeric x.y[.z[.w]]`);
  void manifest;
  return version;
}

function requireOut(opts, payload, installerStub) {
  const out = opts.out === null ? null : path.resolve(opts.out);
  if (out === null) usage('--out is required');
  if (!/\.exe$/i.test(out)) refuse(`--out must be a .exe path: ${out}`);
  if (fs.existsSync(out)) {
    // A delivered Setup.exe is the only artefact of this project that cannot be rebuilt
    // byte for byte (NSIS embeds a timestamp); never silently replace one.
    refuse(`--out exists: ${out}. Refusing to overwrite an existing installer; remove it first or pick another name.`);
  }
  const relative = path.relative(payload, out);
  if (!relative.startsWith('..') && !path.isAbsolute(relative)) {
    refuse(`--out is inside the payload it is packaging: ${out}`);
  }
  if (opts.stubOnly && path.basename(out).toLowerCase() !== path.basename(installerStub).toLowerCase()) {
    refuse(
      `--stub-only writes the launcher stub, so --out should be named ${installerStub} ` +
        `(the name the installer and the inputs lock expect): ${out}`,
    );
  }
  return out;
}

// ---------------------------------------------------------------------------
// ownership record
// ---------------------------------------------------------------------------

// The list the uninstaller may delete from. Relative POSIX paths, files sorted, directories
// deepest first so a directory is empty by the time it is removed.
function walkPayload(payload) {
  const files = [];
  const dirs = [];
  const queue = [''];
  while (queue.length > 0) {
    const relative = queue.shift();
    const absolute = relative === '' ? payload : path.join(payload, ...relative.split('/'));
    for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
      const childRelative = relative === '' ? entry.name : `${relative}/${entry.name}`;
      const childAbsolute = path.join(payload, ...childRelative.split('/'));
      if (entry.isDirectory()) {
        dirs.push(childRelative);
        queue.push(childRelative);
      } else if (entry.isFile()) {
        files.push(childRelative);
      } else {
        // A staged tree is link-free (stage-native-common.mjs validates that); a link here
        // would make the ownership record lie about what gets written to disk.
        refuse(`payload contains something that is not a regular file or directory: ${childRelative}`);
      }
      auditOwnedName(childRelative);
    }
  }
  files.sort();
  dirs.sort((left, right) => {
    const depth = right.split('/').length - left.split('/').length;
    return depth !== 0 ? depth : left.localeCompare(right);
  });
  return { files, dirs };
}

// The record this file writes is validated by installer.nsi's `un.eac_check_path` before
// anything is deleted, so the two sides have to agree on one path contract: every entry this
// builder writes must be one the uninstaller accepts, otherwise the recipe produces an
// install that can never be cleanly removed. The checks below are therefore the builder half
// of that contract, and they run at packaging time, while the mistake is still cheap.
const MAX_OWNED_PATH = 240;

function auditOwnedName(relative) {
  const windowsPath = relative.split('/').join('\\');
  // The uninstaller refuses a path longer than this outright, so one over-long entry would
  // make the whole record unusable rather than just that entry.
  if (windowsPath.length > MAX_OWNED_PATH) {
    refuse(
      `payload path is longer than the ${MAX_OWNED_PATH} characters the uninstaller accepts ` +
        `(${windowsPath.length}): ${windowsPath}`,
    );
  }
  for (const part of relative.split('/')) {
    if (part === '' || part === '.' || part === '..') {
      refuse(`payload path has a "." or ".." component, which the uninstaller refuses: ${JSON.stringify(relative)}`);
    }
    // Characters Windows forbids in a name. They can exist in a Linux staging tree, which is
    // exactly how they would reach a Windows installer.
    if (/[*?:|<>]/.test(part)) {
      refuse(`payload name contains a character Windows forbids: ${JSON.stringify(relative)}`);
    }
    if (/[\x00-\x1f]/.test(part)) refuse(`payload name contains a control character: ${JSON.stringify(relative)}`);
    if (/[\r\n"]/.test(part)) refuse(`payload name contains a character the NSIS script cannot quote: ${relative}`);
    if (part !== part.trim()) refuse(`payload name has leading or trailing whitespace: ${JSON.stringify(relative)}`);
    if (/[. ]$/.test(part)) refuse(`payload name ends with a dot or space, which Windows drops: ${JSON.stringify(relative)}`);
  }
  if (relative.startsWith('-')) refuse(`payload name starts with a dash: ${relative}`);
}

// The list the uninstaller may delete from. Windows-relative paths with backslashes, files
// sorted, directories deepest first so a directory is empty by the time it is removed.
//
// Encoding is not a detail: NSIS `FileRead` reads the system ANSI code page, which cannot
// represent a Chinese licence name (the payload really ships one), so the record is written
// as UTF-16LE with a BOM and read back with `FileReadUTF16LE` after seeking past the BOM.
// The `# end` trailer is what lets the uninstaller tell a complete record from a truncated
// one before it deletes anything.
function writeOwnedRecord(file, owned) {
  const windowsPath = (relative) => relative.split('/').join('\\');
  const lines = [
    '# EAC Qt installer ownership record (UTF-16LE with BOM, CRLF, backslash separators).',
    '# Written by installer/windows/build.mjs from the payload it packaged.',
    '# The uninstaller deletes from this list and nothing else:',
    '#   F <relative path>  a file this installer wrote',
    '#   D <relative path>  a directory this installer created (deepest first)',
    ...owned.files.map((relative) => `F ${windowsPath(relative)}`),
    ...owned.dirs.map((relative) => `D ${windowsPath(relative)}`),
    '# end',
  ];
  const text = `\ufeff${lines.join('\r\n')}\r\n`;
  fs.writeFileSync(file, Buffer.from(text, 'utf16le'));
  return lines.length;
}

// ---------------------------------------------------------------------------
// makensis
// ---------------------------------------------------------------------------

function definesFor(plan, ownedRecord) {
  const version4 = `${plan.version}${(plan.version.split('.').length < 4 ? '.0' : '')}`;
  const common = [
    `-DEAC_APP_NAME=${plan.appName}`,
    `-DEAC_APP_ID=${plan.appId}`,
    `-DEAC_APP_VERSION=${plan.version}`,
    `-DEAC_APP_VERSION4=${version4}`,
    `-DEAC_STUB_NODE=${plan.stubNode}`,
    `-DEAC_ENTRY_JS=${plan.entry}`,
    `-DEAC_QT_CACHE=${plan.qtCache}`,
  ];
  if (plan.stubOnly) {
    return [`-DEAC_STUB_OUT=${plan.out}`, ...common];
  }
  return [
    `-DEAC_PAYLOAD=${plan.payload}`,
    `-DEAC_OUTFILE=${plan.out}`,
    `-DEAC_STUB=${plan.installerStub}`,
    `-DEAC_LICENSE_FILE=${plan.license}`,
    `-DEAC_FILES_MANIFEST=${ownedRecord}`,
    ...common,
  ];
}

function compile({ makensis, script, defines, out, log }) {
  if (!fs.existsSync(script)) refuse(`${path.basename(script)} is missing next to build.mjs`);
  const args = ['-NOCD', '-V2', ...defines];
  if (process.platform !== 'win32' && fs.existsSync(DEFAULT_ICON)) args.push(`-DEAC_ICON=${DEFAULT_ICON}`);
  args.push(script);

  // makensis writes the output file itself and will not create the directory for it.
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const result = spawnSync(makensis, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  if (result.error !== undefined) {
    refuse(`could not run ${makensis}: ${result.error.message}`);
  }
  const text = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  fs.writeFileSync(log, `$ ${makensis} ${args.join(' ')}\n\n${text}`);
  process.stderr.write(text);
  if (result.status !== 0) {
    refuse(`${makensis} exited ${result.status}; see ${log}`);
  }
  if (!fs.existsSync(out)) refuse(`${makensis} reported success but ${out} does not exist`);
  return fs.statSync(out).size;
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }

  const payload = requirePayloadDir(opts.payload);
  const plan = derivePlan(payload, opts);
  const log = (line) => process.stderr.write(`[installer] ${line}\n`);

  const ownWork = opts.work === null;
  const work = ownWork ? fs.mkdtempSync(path.join(os.tmpdir(), 'eac-qt-installer-')) : path.resolve(opts.work);
  fs.mkdirSync(work, { recursive: true });
  const ownedRecord = path.join(work, OWNED_NAME);
  writeOwnedRecord(ownedRecord, { files: plan.ownedFiles, dirs: plan.ownedDirs });

  log(`payload ${plan.payload}`);
  log(`installer stub ${plan.installerStub} (shortcut target), node ${plan.stubNode}`);
  log(`entry ${plan.entry}, Qt ${plan.qtCache}`);
  log(`version ${plan.version}, licence ${plan.license}`);
  log(`ownership record ${ownedRecord}: ${plan.ownedFiles.length} files, ${plan.ownedDirs.length} directories`);

  const defines = definesFor(plan, ownedRecord);
  const script = plan.stubOnly ? LAUNCHER_NSI : INSTALLER_NSI;

  if (plan.dryRun) {
    process.stdout.write(
      `${JSON.stringify(
        {
          payload: plan.payload,
          out: plan.out,
          version: plan.version,
          installerStub: plan.installerStub,
          stubNode: plan.stubNode,
          bundledNode: plan.bundledNode,
          entry: plan.entry,
          qtCache: plan.qtCache,
          qtAppFiles: plan.qtApp.length,
          qtAddon: plan.qtAddon,
          qtPlugin: plan.qtPlugin,
          license: plan.license,
          vcRedist: plan.vcRedist,
          appId: plan.appId,
          appName: plan.appName,
          script,
          makensis: opts.makensis,
          work,
          ownedFiles: plan.ownedFiles.length,
          ownedDirs: plan.ownedDirs.length,
          ownedRecord,
          defines,
          stubOnly: plan.stubOnly,
        },
        null,
        2,
      )}\n`,
    );
    log('dry run: plan only, nothing compiled');
    return 0;
  }

  const size = compile({ makensis: opts.makensis, script, defines, out: plan.out, log: path.join(work, 'makensis.log') });
  log(`${plan.stubOnly ? 'stub' : 'installer'} ${plan.out} (${size} bytes)`);
  if (ownWork) {
    // Keep the log next to nothing on success: the artefact is the output.
    log(`build log ${path.join(work, 'makensis.log')}`);
  }
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  if (error instanceof UsageError) {
    process.stderr.write(`build: ${error.message}\n\n${USAGE}\n`);
    process.exitCode = 2;
  } else if (error instanceof RefusalError) {
    process.stderr.write(`build: refused: ${error.message}\n`);
    process.exitCode = 1;
  } else {
    throw error;
  }
}
