'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { inside, readBounded, parse, hash, requireCondition: check } = require('../simbank/release.cjs');
const { readRecords } = require('./literal.cjs');

const sourceVersion = '2026-08-14';
const frozen = Object.freeze({
  'enterprise-parks': [21990659, 75464, '43a5e1581022cd91479c636480fe08e2098d069ea6d8a7392669e069322ac0f3'],
  'enterprise-sasac': [2192063, 6738, 'f1f985bdfedb784cfbffac3fdebf312b4b34efc06bf22eb14421542c6562ae1c'],
  'enterprise-chain': [89348, 322, '1eea3d1779907d3adef386550347af70419922e5b5eba6720bfe3d253b3c1831'],
  'invest-institutions': [53311, 225, '56fee6d0850c365d459fc33fccb30fc39b8c0be76706f71e2e5f2db69480da86'],
  'cluster-parks': [11828, 86, '344747cf9767f52463377072462118e9317947d70aca083f94ea77e401fb3c2f'],
  'trusted-domains': [7704, 136, '1a7a0db405736b4890e5f9c96c8ce6d9817052cd261312994022b5992f2df3f0']
});
const oldSasac = [71817, 158, 'e5969248e725d919b097afbefd30083c9146d29e1f36c95140365d7c494234fd'];
const oldPath = 'dictionaries/variants/2026-06-21-pre-dict/enterprise-sasac.js.backup-20260621-pre-dict';
const fields = Object.freeze({
  'enterprise-parks': ['city', 'district', 'park', 'industryClass'],
  'enterprise-sasac': ['industry', 'parentGroup', 'sasacRelevance'],
  'enterprise-chain': ['tag', 'industry', 'city', 'bigCategory', 'subField'],
  'invest-institutions': ['fullName', 'lists', 'fields', 'tags'],
  'cluster-parks': ['city', 'district'],
  'trusted-domains': ['host']
});
const verificationErrors = new Set(['DICTIONARY_MANIFEST_MISMATCH', 'DICTIONARY_DIGEST_MISMATCH', 'DICTIONARY_COUNT_MISMATCH',
  'FILE_SIZE_INVALID', 'FILE_SIZE_CHANGED', 'UNSAFE_PACKAGE_PATH', 'INVALID_DICTIONARY_LITERAL', 'INVALID_DICTIONARY_RECORD']);

const { nameKey } = require('../../server/crawl-recovery/dedupe/index.cjs');

function hostKey(text) {
  if (typeof text !== 'string' || text.length > 4096 || /[\s\\\p{Cc}\p{Cf}]/u.test(text)) return '';
  const authority = /^https?:\/\/([a-z0-9.-]+)(?=\/|\?|#|$)/i.exec(text)?.[1] ?? text;
  const host = authority.toLowerCase();
  if (host.length > 253 ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(host)) return '';
  return host;
}

const strength = { EXACT_ALIAS: 0, REGISTERED_FULL_NAME: 1, EXACT_NAME: 2, EXACT_HOST: 2 };
function addKey(index, key, entity, basis, ordinal) {
  if (!key) return;
  const hits = index.get(key);
  if (!hits) {
    index.set(key, [{ entity, basis, matchedRows: [ordinal] }]);
    return;
  }
  const hit = hits.find(row => row.entity === entity);
  if (!hit) hits.push({ entity, basis, matchedRows: [ordinal] });
  else if (strength[basis] > strength[hit.basis]) Object.assign(hit, { basis, matchedRows: [ordinal] });
  else if (hit.basis === basis && hit.matchedRows.at(-1) !== ordinal) hit.matchedRows.push(ordinal);
}

function buildIndex(kind, consume) {
  const entities = new Map();
  const keys = new Map();
  const shortKeys = new Map();
  const count = consume((row, ordinal) => {
    const name = nameKey(row.name);
    const primary = kind === 'trusted-domains' ? hostKey(row.host) : name;
    check(primary && name && (kind === 'trusted-domains' || Array.isArray(row.name_shorts)), 'INVALID_DICTIONARY_RECORD');
    const fullName = kind === 'invest-institutions' ? nameKey(row.fullName) : '';
    const identity = kind === 'trusted-domains' ? primary + '\0' + name : (fullName || primary);
    let entity = entities.get(identity);
    if (!entity) {
      entity = { name: row.name, variants: [] };
      entities.set(identity, entity);
    }
    const values = Object.fromEntries(fields[kind].filter(key => row[key] !== undefined && row[key] !== '')
      .map(key => [key, row[key]]));
    const fingerprint = JSON.stringify(values);
    let variant = entity.variants.find(row => row.fingerprint === fingerprint);
    if (!variant) {
      variant = { fingerprint, values, rows: [] };
      entity.variants.push(variant);
    }
    variant.rows.push(ordinal);
    // A later canonical row takes precedence over the same entity's alias.
    addKey(keys, primary, entity, kind === 'trusted-domains' ? 'EXACT_HOST' : 'EXACT_NAME', ordinal);
    if (fullName !== primary) addKey(keys, fullName, entity, 'REGISTERED_FULL_NAME', ordinal);
    for (const alias of row.name_shorts ?? []) {
      const key = nameKey(alias);
      const length = key.match(/[\p{Script=Han}a-z0-9]/gu)?.length ?? 0;
      if (length >= 4) addKey(keys, key, entity, 'EXACT_ALIAS', ordinal);
      else if (length >= 2) addKey(shortKeys, key, entity, 'EXACT_ALIAS', ordinal);
    }
  });
  return { keys, shortKeys, entities, count };
}

const history = 'HISTORICAL_REFERENCE';
const candidate = ({ entity, basis, matchedRows }) => ({
  name: entity.name, basis, matchedRows, variants: entity.variants.map(({ values, rows }) => ({ values, rows }))
});
function find(index, key, source) {
  const hits = index.keys.get(key);
  if (!hits) return { status: 'NO_MATCH', use: history, source, count: 0, candidates: [] };
  const candidates = hits.slice(0, 20).map(candidate);
  const status = hits.length > 1 ? 'AMBIGUOUS' : candidates[0].variants.length > 1 ? 'CONFLICT' : 'MATCH';
  return structuredClone({ status, use: history, source, count: hits.length, candidates });
}

function archiveRoot(directory) {
  check(typeof directory === 'string' && directory.length > 0, 'DICTIONARY_ASSETS_REQUIRED');
  const root = path.resolve(directory);
  check(!root.split(path.sep).some(part => part.toLowerCase() === 'backup') &&
    fs.lstatSync(root).isDirectory() && fs.realpathSync(root) === root, 'UNSAFE_DICTIONARY_ROOT');
  return root;
}

function archiveIdentity(entry, [size, count, sha256], relative) {
  return entry?.archiveRelativePath === relative && entry.size === size &&
    entry.recordCount === count && entry.sha256 === sha256;
}

function openDictionaries(directory) {
  const root = archiveRoot(directory);
  const manifest = parse(readBounded(inside(root, 'ASSET_MANIFEST.json'), 512 * 1024));
  check(Array.isArray(manifest.archivedAssets), 'INVALID_DICTIONARY_MANIFEST');
  const cache = new Map();
  function load(kind, old = false) {
    const relative = old ? oldPath : 'dictionaries/' + sourceVersion + '/' + kind + '.js';
    if (cache.has(relative)) return cache.get(relative);
    const spec = old ? oldSasac : frozen[kind];
    const [size, records, sha256] = spec;
    const listed = manifest.archivedAssets.filter(entry => entry?.archiveRelativePath === relative);
    const source = { dictionary: kind, version: old ? '2026-06-21-pre-dict' : sourceVersion, sha256, records };
    let result;
    try {
      check(listed.length === 1 && archiveIdentity(listed[0], spec, relative), 'DICTIONARY_MANIFEST_MISMATCH');
      const bytes = readBounded(inside(root, relative), size);
      check(bytes.length === size && hash(bytes) === sha256, 'DICTIONARY_DIGEST_MISMATCH');
      const index = buildIndex(kind, visit => readRecords(bytes, visit));
      check(index.count === records, 'DICTIONARY_COUNT_MISMATCH');
      result = { source, index };
    } catch (error) {
      const status = error.code === 'ENOENT' ? 'MISSING' : 'INVALID_ASSET';
      const reason = verificationErrors.has(error.message) ? error.message : 'DICTIONARY_NOT_READABLE';
      result = { source, status, reason };
    }
    cache.set(relative, result);
    return result;
  }
  function lookup(kind, value, allowShort = false) {
    check(Object.hasOwn(frozen, kind), 'UNKNOWN_DICTIONARY');
    const key = kind === 'trusted-domains' ? hostKey(value) : nameKey(value);
    if (!key) return { status: 'INVALID_QUERY', use: history, count: 0, candidates: [] };
    const active = load(kind);
    if (!active.index) return { status: active.status, reason: active.reason, use: history,
      source: active.source, count: 0, candidates: [] };
    const index = active.index;
    const result = find(allowShort && !index.keys.has(key) ? { keys: index.shortKeys } : index, key, active.source);
    if (kind !== 'enterprise-sasac' || result.count !== 1) return result;
    const old = load(kind, true);
    const [{ name, variants }] = result.candidates;
    if (!old.index) return { ...result, comparison: { status: old.status, reason: old.reason, source: old.source } };
    // Old aliases do not participate in either lookup or identity resolution.
    const exact = old.index.entities.get(nameKey(name));
    const candidates = exact ? [structuredClone(candidate({ entity: exact, basis: 'EXACT_NAME',
      matchedRows: exact.variants.flatMap(row => row.rows) }))] : [];
    const priorGroups = new Set(candidates.flatMap(item => item.variants.map(row => row.values.parentGroup)));
    const currentGroups = new Set(variants.map(row => row.values.parentGroup));
    const conflict = priorGroups.size && (priorGroups.size !== currentGroups.size ||
      [...priorGroups].some(group => !currentGroups.has(group)));
    return { ...result, ...(conflict ? { status: 'CONFLICT' } : {}),
      comparison: { status: conflict ? 'GROUP_DIFFERS' : candidates.length ? 'GROUP_UNCHANGED' : 'NO_EXACT_HISTORICAL_NAME',
        source: old.source, candidates } };
  }
  function subject(kind, value) {
    const result = lookup(kind, value, true);
    if (result.status !== 'MATCH') return result;
    if (['MISSING', 'INVALID_ASSET'].includes(result.comparison?.status)) {
      return { ...result, status: result.comparison.status, candidates: [] };
    }
    return result;
  }
  function mentions(kind, value, limit) {
    const active = load(kind);
    if (!active.index) return lookup(kind, 'archive-check');
    const { index } = active;
    const text = String(value ?? '').slice(0, 3500).normalize('NFKC').toLowerCase();
    const hits = [];
    for (const [key, candidates] of index.keys) {
      if (key.length < 4 || kind === 'enterprise-parks' && !candidates.some(item => item.basis === 'EXACT_NAME')) continue;
      const start = text.indexOf(key);
      if (start < 0 || /^[a-z0-9]/.test(key) && /[a-z0-9]/.test(text.charAt(start - 1)) ||
        /[a-z0-9]$/.test(key) && /[a-z0-9]/.test(text.charAt(start + key.length))) continue;
      hits.push({ key, start });
    }
    if (kind !== 'enterprise-parks') {
      for (const key of index.shortKeys.keys()) {
        const start = text.indexOf(key);
        if (start >= 0 && !/[\p{L}\p{N}]/u.test(text.charAt(start - 1)) &&
          /^(?:集团|股份|控股|有限|总公司)/u.test(text.slice(start + key.length))) hits.push({ key, start });
      }
    }
    hits.sort((a, b) => a.start - b.start || b.key.length - a.key.length);
    const names = new Map();
    const unresolved = new Set();
    let end = -1;
    for (const { key, start } of hits) {
      if (start < end) continue;
      end = start + key.length;
      const result = subject(kind, key);
      if (result.status === 'MATCH') {
        const [candidate] = result.candidates;
        names.set(candidate.name, candidate);
      } else unresolved.add(result.status);
      if (names.size >= limit) break;
    }
    const status = names.size ? 'MATCH' : unresolved.values().next().value || 'NO_MATCH';
    return { status, candidates: [...names.values()], ...(unresolved.size && { unresolved: [...unresolved] }) };
  }
  function trusted(value) {
    const host = hostKey(value).replace(/^www\./, '');
    const result = lookup('trusted-domains', host);
    if (!host || result.status !== 'NO_MATCH') return result;
    const { index } = load('trusted-domains');
    const domain = [...index.keys.keys()].find(value => {
      const suffix = value.replace(/^www\./, '');
      return host === suffix || host.endsWith('.' + suffix);
    });
    return domain ? lookup('trusted-domains', domain) : result;
  }
  function sameEntity(left, right) {
    if (!nameKey(left) || !nameKey(right)) return false;
    if (nameKey(left) === nameKey(right)) return true;
    let common = false;
    for (const kind of ['enterprise-parks', 'enterprise-chain', 'enterprise-sasac', 'invest-institutions']) {
      const a = subject(kind, left), b = subject(kind, right);
      if ([a,b].some(result => ['AMBIGUOUS','CONFLICT'].includes(result.status))) return false;
      if (a.status !== 'MATCH' || b.status !== 'MATCH') continue;
      if (a.candidates[0].name !== b.candidates[0].name) return false;
      common = true;
    }
    return common;
  }
  function edition() {
    const sources = [...Object.keys(frozen).map(kind => load(kind)), load('enterprise-sasac', true)];
    check(sources.every(entry => entry.index), 'DICTIONARY_EDITION_INCOMPLETE');
    return hash(JSON.stringify(sources.map(entry => entry.source)));
  }
  return { lookup, subject, mentions, trusted, edition, sameEntity };
}

module.exports = { nameKey, openDictionaries, buildIndex, find, archiveRoot };
