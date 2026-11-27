// Shared helpers for the native directory assemblers (stage-linux-native.mjs and
// stage-windows-native.mjs).
//
// Both entries assemble a relocatable directory from an already-built runtime plus
// staged Qt artifacts, and both must obey the same four rules:
//
//   1. an explicit allowlist decides what ships — never a source tree, never `**`;
//   2. the bundled kernel must resolve from the assembled application root;
//   3. every symlink is judged against the *finished* staging tree before publishing;
//   4. writes land in `<dest>/.staging` and are renamed into place only on success, so
//      a failed run cannot leave a tree that looks installable.
//
// The platform-independent parts of rules 1–4 live here. Each entry keeps its own
// allowlists and its own final self-check, because those are exactly where the two
// platforms differ (node binary name, Qt platform directory, extra fixed payload).

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// Usage errors are about how the script was called (exit 2). Refusals are about the
// inputs themselves — an incomplete runtime, an unsafe link, an occupied destination
// (exit 1), which is what a wrapper script needs to tell apart.
export class UsageError extends Error {}

export class RefusalError extends Error {}

export function fail(message) {
  throw new UsageError(message);
}

export function refuse(message) {
  throw new RefusalError(message);
}

export function absolute(p) {
  return path.resolve(process.cwd(), p);
}

// ---------------------------------------------------------------------------
// Input validation shared by both entries. Every check runs before anything is
// written.
// ---------------------------------------------------------------------------

export function requireDirectory(label, dir) {
  let stat;
  try {
    stat = fs.lstatSync(dir);
  } catch (error) {
    refuse(`${label} does not exist: ${dir}`);
  }
  if (stat.isSymbolicLink()) refuse(`${label} is a symlink, refusing: ${dir}`);
  if (!stat.isDirectory()) refuse(`${label} is not a directory: ${dir}`);
}

export function requireDest(dest) {
  const resolved = absolute(dest);
  let stat = null;
  try {
    stat = fs.lstatSync(resolved);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (stat === null) return resolved;
  if (stat.isSymbolicLink()) refuse(`--dest is a symlink, refusing: ${resolved}`);
  if (!stat.isDirectory()) refuse(`--dest exists and is not a directory: ${resolved}`);
  const entries = fs.readdirSync(resolved);
  if (entries.length > 0) {
    refuse(`--dest already exists and is not empty, refusing to overwrite: ${resolved}`);
  }
  return resolved;
}

// ---------------------------------------------------------------------------
// Copy helpers. All writes go under `staging`, which is renamed into place only
// after every step succeeded.
// ---------------------------------------------------------------------------

export function copyEntry(sourceRoot, relative, destRoot) {
  const from = path.join(sourceRoot, relative);
  const to = path.join(destRoot, relative);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  // `verbatimSymlinks` is load-bearing: without it cpSync rewrites a relative link
  // into an absolute path on the build machine, which both breaks relocatability and
  // pins the tree to a directory that will not exist after installation. Every link
  // that comes through here is checked against the finished staging tree by
  // validateStagingLinks() before anything is published.
  fs.cpSync(from, to, {
    recursive: true,
    dereference: false,
    verbatimSymlinks: true,
    preserveTimestamps: true,
    filter: (src) => path.basename(src) !== '.git',
  });
}

// ---------------------------------------------------------------------------
// Symlink policy.
//
// The tree must stay relocatable, so a link may only point at something inside the
// assembled tree using a relative path that cannot climb out of it. Anything else —
// an absolute target, a `..` escape, a dangling target, a cycle — would either break
// on another machine or silently pull in a file that is not part of the assembly, so
// it is refused outright instead of being copied. Package-internal links (pnpm's own
// `node_modules/.bin` style, or a relative link into a sibling directory of the same
// package) are preserved verbatim.
//
// Two checks cooperate and neither guesses:
//   * the source-side check happens while copying, so an obviously hostile link stops
//     the run before anything is written;
//   * validateStagingLinks walks the *finished* staging tree, which is the only place
//     that can tell whether a link target was actually shipped. A selected file that
//     points at a sibling that was not selected is dangling in the product even though
//     it resolved fine in the runtime.
// ---------------------------------------------------------------------------

export function linkProblem(linkSource, target, root) {
  if (path.isAbsolute(target)) return 'is an absolute target';
  const resolved = path.resolve(path.dirname(linkSource), target);
  const relative = path.relative(root, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return 'points outside the assembled tree';
  return null;
}

export function copySelectedFile(sourceRoot, relative, destRoot) {
  const from = path.join(sourceRoot, relative);
  const to = path.join(destRoot, relative);
  let stat;
  try {
    stat = fs.lstatSync(from);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  if (stat.isSymbolicLink()) {
    const target = fs.readlinkSync(from);
    const problem = linkProblem(from, target, sourceRoot);
    if (problem) {
      refuse(`refusing to ship ${relative}: the link ${problem} (${target})`);
    }
    // Whether the target actually ships is decided by validateStagingLinks() against the
    // finished tree: checking it here would report a cycle or an unselected sibling as
    // "does not exist" and describe the wrong defect.
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.symlinkSync(target, to);
    return true;
  }
  if (!stat.isFile()) {
    refuse(`refusing to ship ${relative}: it is not a regular file`);
  }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  return true;
}

// Every symlink in the finished tree, plus a resolution that stays inside it.
export function listLinks(root, prefix = '') {
  const out = [];
  for (const entry of fs.readdirSync(path.join(root, prefix), { withFileTypes: true })) {
    const relative = prefix ? path.join(prefix, entry.name) : entry.name;
    if (entry.isSymbolicLink()) out.push(relative);
    else if (entry.isDirectory()) out.push(...listLinks(root, relative));
  }
  return out;
}

// Resolve a link chain inside `root`. Returns the final relative target or a problem.
export function resolveInsideTree(root, relative) {
  const seen = new Set();
  let current = relative;
  for (;;) {
    if (seen.has(current)) return { problem: 'is a link cycle' };
    seen.add(current);
    const full = path.join(root, current);
    let stat;
    try {
      stat = fs.lstatSync(full);
    } catch (error) {
      if (error.code === 'ENOENT') return { problem: 'targets a path that is not in the assembled tree' };
      throw error;
    }
    if (!stat.isSymbolicLink()) return { resolved: current };
    const target = fs.readlinkSync(full);
    if (path.isAbsolute(target)) return { problem: `is an absolute target (${target})` };
    const next = path.relative(root, path.resolve(path.dirname(full), target));
    if (next === '' || next.startsWith('..') || path.isAbsolute(next)) {
      return { problem: `points outside the assembled tree (${target})` };
    }
    current = next;
  }
}

export function validateStagingLinks(staging, log) {
  const links = listLinks(staging);
  for (const relative of links) {
    const result = resolveInsideTree(staging, relative);
    if (result.problem) refuse(`refusing to publish ${relative}: the link ${result.problem}`);
  }
  log(`links ${links.length} checked inside the tree`);
  return links;
}

// ---------------------------------------------------------------------------
// Fixed-input verification. A fixed input is a file outside the runtime tree
// (launcher stub, node runtime, VC++ redistributable, licence texts) that the assembler
// may not synthesise. Each one is pinned by byte size and SHA-256 in an input lock and
// copied only after both match, so an upgraded or truncated input is refused instead of
// silently shipped.
// ---------------------------------------------------------------------------

export function fileSize(file) {
  return fs.statSync(file).size;
}

export function sha256File(file) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const read = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

export function writeJsonFile(target, value) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${JSON.stringify(value, null, 2)}\n`);
  return target;
}

// ---------------------------------------------------------------------------
// Staging lifecycle: publish by rename, discard by emptying.
// ---------------------------------------------------------------------------

export function commitStaging(dest, staging) {
  for (const entry of fs.readdirSync(staging)) {
    fs.renameSync(path.join(staging, entry), path.join(dest, entry));
  }
  fs.rmdirSync(staging);
}

export function discardStaging(dest, staging) {
  fs.rmSync(staging, { recursive: true, force: true });
  // Leave the destination empty rather than holding a partial tree.
  for (const entry of fs.readdirSync(dest)) {
    fs.rmSync(path.join(dest, entry), { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Windows path rules, applied while assembling on a non-Windows build machine.
//
// A Windows payload is normally assembled on Linux, where every one of these names is a
// perfectly good filename. Installing such a tree either fails halfway (installer
// aborts on the illegal name) or, worse, lands two entries in the same directory that
// Windows considers identical. Both are caught here, before publishing, instead of on
// the target machine.
// ---------------------------------------------------------------------------

const WINDOWS_RESERVED = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  ...Array.from({ length: 9 }, (_, i) => `com${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `lpt${i + 1}`),
]);

// Names longer than this are reported, not refused: a real node_modules tree contains
// long paths that Windows tolerates at install time only when the install root is short,
// and the install root is the installer's decision, not the assembler's.
export const WINDOWS_LONG_PATH_REPORT = 240;

// Returns null when `relative` (a tree-relative POSIX path) is representable on Windows,
// or a short description of the defect.
export function windowsPathProblem(relative) {
  if (typeof relative !== 'string' || relative.length === 0) return 'is an empty path';
  if (relative.includes('\0')) return 'contains a NUL byte';
  if (path.posix.isAbsolute(relative) || path.win32.isAbsolute(relative)) return 'is an absolute path';
  if (/^[A-Za-z]:/.test(relative)) return 'starts with a drive letter';
  for (const component of relative.split('/')) {
    if (component === '') return 'has an empty path component';
    if (component === '.' || component === '..') return 'contains a relative path component';
    if (/[<>:"|?*]/.test(component)) return `has a character that is illegal on Windows (${component})`;
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f]/.test(component)) return `has a control character (${component})`;
    if (component.endsWith('.') || component.endsWith(' ')) {
      return `ends with a dot or a space, which Windows strips (${component})`;
    }
    if (WINDOWS_RESERVED.has(component.split('.')[0].toLowerCase())) {
      return `uses a reserved Windows device name (${component})`;
    }
  }
  return null;
}

// Walk the finished tree and refuse on any name Windows cannot represent, on any two
// entries that differ only by case inside the same directory (Windows would merge them),
// and report how many paths exceed the comfortable install length.
export function auditWindowsPaths(root, log) {
  const problems = [];
  const long = [];
  const seen = new Map();
  let files = 0;

  const walk = (prefix) => {
    for (const entry of fs.readdirSync(path.join(root, prefix), { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      files += 1;
      const problem = windowsPathProblem(relative);
      if (problem) problems.push(`${relative}: ${problem}`);
      if (relative.length > WINDOWS_LONG_PATH_REPORT) long.push(relative);
      // Directories merge case-insensitively on Windows, so the key is the whole
      // lower-cased path, not just the leaf name.
      const key = relative.toLowerCase();
      const previous = seen.get(key);
      if (previous !== undefined && previous !== relative) {
        problems.push(`${relative}: collides with ${previous} on a case-insensitive file system`);
      } else {
        seen.set(key, relative);
      }
      if (entry.isDirectory() && !entry.isSymbolicLink()) walk(relative);
    }
  };

  walk('');
  if (problems.length > 0) {
    refuse(`assembled tree is not installable on Windows: ${problems.join('; ')}`);
  }
  log(`windows paths ${files} checked, ${long.length} longer than ${WINDOWS_LONG_PATH_REPORT} characters`);
  return { files, long };
}
