'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const packageId = 'shanghai-tech-bank';
const schemaVersion = '3.1.0';
const digestPattern = /^[a-f0-9]{64}$/;
const localPublication = Object.freeze({ scope: 'owner_authorized_local_projects_read_only', stage: 'local_validated' });
const cloudPublication = Object.freeze({ scope: 'private_cvm_authorized_projects_read_only', stage: 'cloud_validated' });
const paths = Object.freeze({
  search: 'retrieval/search.py',
  chunks: 'retrieval/chunks.json',
  match: 'tests/match.py',
  knowledge: 'data/knowledge.json',
  inputSchema: 'schemas/match-input.schema.json',
  outputSchema: 'schemas/match-output.schema.json'
});

function requireCondition(ok, code) {
  if (!ok) throw new Error(code);
}

function hash(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function parse(bytes) { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }

function inside(root, relative, directory = false) {
  requireCondition(typeof relative === 'string' && relative.length <= 512, 'INVALID_PACKAGE_PATH');
  const parts = relative.split('/');
  requireCondition(parts.every(part => /^[a-zA-Z0-9_.-]+$/.test(part) && part !== '.' && part !== '..'), 'INVALID_PACKAGE_PATH');
  let candidate = root;
  for (const [index, part] of parts.entries()) {
    candidate = path.join(candidate, part);
    const stat = fs.lstatSync(candidate);
    requireCondition(index < parts.length - 1 || directory ? stat.isDirectory() : stat.isFile(), 'UNSAFE_PACKAGE_PATH');
  }
  return candidate;
}

function readBounded(file, limit) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd);
    requireCondition(stat.isFile() && stat.size > 0 && stat.size <= limit, 'FILE_SIZE_INVALID');
    const buffer = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = fs.readSync(fd, buffer, length, buffer.length - length, null);
      if (count === 0) break;
      length += count;
    }
    requireCondition(length === stat.size, 'FILE_SIZE_CHANGED');
    return buffer.subarray(0, length);
  } finally {
    fs.closeSync(fd);
  }
}

function cloudBundleRoot(final) {
  const base = path.dirname(final);
  requireCondition(path.basename(final) === 'FINAL' && fs.realpathSync(base) === base &&
    fs.lstatSync(final).isSymbolicLink(), 'UNSAFE_CLOUD_KB_POINTER');
  const target = path.resolve(base, fs.readlinkSync(final));
  const relative = path.relative(base, target);
  requireCondition(/^releases\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\/bundle\/FINAL$/.test(relative), 'UNSAFE_CLOUD_KB_POINTER');
  return inside(base, relative, true);
}

function discover(kbRoot, { cloud = false } = {}) {
  const requested = path.resolve(kbRoot);
  const { scope, stage } = cloud ? cloudPublication : localPublication;
  const root = cloud ? cloudBundleRoot(requested) : requested;
  requireCondition(fs.realpathSync(root) === root && fs.lstatSync(root).isDirectory(), 'UNSAFE_KB_ROOT');
  const rootRead = (relative, cap = 256 * 1024) => readBounded(inside(root, relative), cap);
  const currentBytes = rootRead('CURRENT.json');
  const catalogBytes = rootRead('KNOWLEDGE_CATALOG.json');
  const current = parse(currentBytes);
  const catalog = parse(catalogBytes);
  requireCondition(Array.isArray(catalog.packages) && catalog.packages.length === 1, 'UNEXPECTED_KB_CATALOG');
  const [entry] = catalog.packages;
  requireCondition(entry.package_id === packageId && entry.package_root === '.' &&
    entry.current_entry === 'CURRENT.json' && entry.knowledge_attribute === 'fictional_simulation', 'WRONG_KB_PACKAGE');
  requireCondition(current.consume_scope === scope && entry.consume_scope === scope &&
    current.publication_status === 'approved_for_scope' && entry.publication_status === current.publication_status &&
    current.stage === stage && entry.stage === current.stage, 'KB_SCOPE_NOT_APPROVED');
  requireCondition(typeof current.knowledge_version === 'string' && /^\d+\.\d+\.\d+$/.test(current.knowledge_version) &&
    entry.current_version === current.knowledge_version && entry.schema_version === schemaVersion &&
    current.schema_version === schemaVersion, 'KB_VERSION_OR_SCHEMA_MISMATCH');
  const releasePath = current.version_path;
  requireCondition(releasePath === entry.version_tree + '/' + current.knowledge_version &&
    current.manifest === releasePath + '/manifest.json' && entry.manifest === current.manifest, 'INVALID_KB_RELEASE_PATH');
  requireCondition(digestPattern.test(current.manifest_sha256) && entry.manifest_sha256 === current.manifest_sha256, 'KB_MANIFEST_DIGEST_MISMATCH');
  const release = inside(root, releasePath, true);
  const manifestBytes = rootRead(current.manifest);
  requireCondition(hash(manifestBytes) === current.manifest_sha256, 'KB_MANIFEST_DIGEST_MISMATCH');
  const manifest = parse(manifestBytes);
  requireCondition(manifest.package_id === packageId && manifest.knowledge_version === current.knowledge_version &&
    manifest.schema_version === schemaVersion, 'KB_MANIFEST_IDENTITY_MISMATCH');
  requireCondition(manifest.consume_scope === scope && manifest.stage === current.stage &&
    manifest.publication_status === current.publication_status, 'KB_SCOPE_NOT_APPROVED');
  requireCondition(Array.isArray(manifest.files), 'INVALID_KB_MANIFEST');
  const entries = new Map();
  for (const { path: relative, bytes, sha256 } of manifest.files) {
    requireCondition(typeof relative === 'string' && !entries.has(relative) &&
      Number.isSafeInteger(bytes) && bytes > 0 && digestPattern.test(sha256), 'INVALID_KB_MANIFEST');
    entries.set(relative, { bytes, sha256 });
  }
  const identity = Object.freeze({ package_id: packageId, knowledge_version: current.knowledge_version,
    schema_version: schemaVersion, manifest_sha256: current.manifest_sha256 });
  const used = new Map();
  function asset(relative) {
    const listed = entries.get(relative);
    requireCondition(listed, 'UNLISTED_KB_ASSET');
    const file = inside(inside(root, releasePath, true), relative);
    const bytes = readBounded(file, 4 * 1024 * 1024);
    requireCondition(bytes.length === listed.bytes && hash(bytes) === listed.sha256, 'KB_ASSET_DIGEST_MISMATCH');
    used.set(relative, listed.sha256);
    return { file, bytes };
  }
  function verify() {
    requireCondition(fs.realpathSync(root) === root && rootRead('CURRENT.json').equals(currentBytes) &&
      rootRead('KNOWLEDGE_CATALOG.json').equals(catalogBytes) &&
      rootRead(current.manifest).equals(manifestBytes), 'KB_RELEASE_CHANGED');
    for (const relative of used.keys()) asset(relative);
    return Object.fromEntries(used);
  }
  return Object.freeze({ identity, release, asset, verify });
}

module.exports = { discover, paths, inside, readBounded, parse, hash, digestPattern, requireCondition };
