#!/usr/bin/env node
// Recover the kernel tarballs a locked EAC desktop build needs, from an npm
// cacache, by integrity rather than by file name.
//
// Why: `dsh-desktop/package.json` depends on 306 tarballs under
// `vendor/kernel/0.2.1-rc.2/` through `file:` specifiers, and `vendor/` is
// git-ignored. Without those 306 files `npm ci` cannot resolve, `tsc` cannot
// build, and `fetch-npm`/`fetch-pnpm` refuse to run. The lock file records one
// sha512 integrity per tarball, so the tarballs can be recovered from any npm
// cache that still holds their content.
//
// Usage:
//   node recover-kernel-tarballs.mjs \
//     --lock dsh-desktop/package-lock.json \
//     --cache /usr/local/lib/nodejs/cache/_cacache \
//     --out /dev/shm/<task>/cache \
//     [--report <json>]
//
// Reads only. Writes only under --out (and --report if given). No network.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

function parseArgs(argv) {
  const opts = { lock: null, cache: null, out: null, report: null };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === '--lock') opts.lock = value;
    else if (key === '--cache') opts.cache = value;
    else if (key === '--out') opts.out = value;
    else if (key === '--report') opts.report = value;
    else if (key === '--help' || key === '-h') {
      process.stdout.write('usage: recover-kernel-tarballs.mjs --lock <package-lock.json> --cache <_cacache> --out <dir> [--report <json>]\n');
      process.exit(0);
    } else throw new Error(`unknown argument: ${key}`);
    i += 1;
  }
  for (const field of ['lock', 'cache', 'out']) {
    if (!opts[field]) throw new Error(`missing --${field}`);
  }
  return opts;
}

// A cacache content path is derived from the hex form of the integrity digest.
function contentPathFor(cacheRoot, integrity) {
  const match = /^sha512-([A-Za-z0-9+/=]+)$/.exec(integrity ?? '');
  if (!match) return null;
  const hex = Buffer.from(match[1], 'base64').toString('hex');
  return path.join(cacheRoot, 'content-v2', 'sha512', hex.slice(0, 2), hex.slice(2, 4), hex.slice(4));
}

// Every lock entry that resolves to a `file:vendor/kernel/...` tarball is one
// tarball the build needs. The count is the whole kernel, not just the direct
// dependencies: the kernel packages depend on each other through the same
// vendor directory.
function kernelEntries(lock) {
  const rows = [];
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    if (!entry?.resolved || !String(entry.resolved).startsWith('file:vendor/kernel/')) continue;
    rows.push({
      name: entry.name ?? key.replace(/^node_modules\//, ''),
      version: entry.version ?? null,
      file: String(entry.resolved).slice('file:'.length),
      integrity: entry.integrity ?? null,
    });
  }
  return rows;
}

// The tarball's own package/package.json is the identity check that survives a
// truncated or mislabelled copy: the file name is not authoritative.
function readTarballPackageJson(buffer) {
  const tar = zlib.gunzipSync(buffer);
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) return null;
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const size = Number.parseInt(header.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim(), 8) || 0;
    if (name === 'package/package.json') {
      return JSON.parse(tar.subarray(offset + 512, offset + 512 + size).toString('utf8'));
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return null;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const lock = JSON.parse(fs.readFileSync(opts.lock, 'utf8'));
  const entries = kernelEntries(lock);
  if (entries.length === 0) throw new Error('the lock names no vendor/kernel tarball');

  const missing = [];
  const exported = [];
  let bytes = 0;
  fs.rmSync(opts.out, { recursive: true, force: true });

  for (const entry of entries) {
    const source = contentPathFor(opts.cache, entry.integrity);
    if (!source || !fs.existsSync(source)) {
      missing.push({ file: entry.file, integrity: entry.integrity, reason: 'not in the cache content store' });
      continue;
    }
    const buffer = fs.readFileSync(source);
    const integrity = `sha512-${crypto.createHash('sha512').update(buffer).digest('base64')}`;
    if (integrity !== entry.integrity) {
      missing.push({ file: entry.file, integrity: entry.integrity, reason: 'content does not hash to the locked integrity' });
      continue;
    }
    let identity = null;
    try {
      identity = readTarballPackageJson(buffer);
    } catch (error) {
      missing.push({ file: entry.file, integrity: entry.integrity, reason: `unreadable tarball: ${error.message}` });
      continue;
    }
    if (!identity) {
      missing.push({ file: entry.file, integrity: entry.integrity, reason: 'no package/package.json inside the tarball' });
      continue;
    }
    if (identity.name !== entry.name || identity.version !== entry.version) {
      missing.push({
        file: entry.file,
        integrity: entry.integrity,
        reason: `tarball holds ${identity.name}@${identity.version}, the lock says ${entry.name}@${entry.version}`,
      });
      continue;
    }
    const dest = path.join(opts.out, entry.file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buffer);
    bytes += buffer.length;
    exported.push({ file: entry.file, size: buffer.length, integrity });
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    lock: path.resolve(opts.lock),
    cache: path.resolve(opts.cache),
    out: path.resolve(opts.out),
    required: entries.length,
    exported: exported.length,
    bytes,
    missing,
  };
  if (opts.report) fs.writeFileSync(opts.report, JSON.stringify(summary, null, 1) + '\n');
  process.stdout.write(
    `kernel tarballs: ${exported.length}/${entries.length} recovered, ${bytes} bytes, ${missing.length} missing\n`,
  );
  for (const item of missing) process.stdout.write(`  missing ${item.file}: ${item.reason}\n`);
  process.exit(missing.length === 0 ? 0 : 1);
}

main();
