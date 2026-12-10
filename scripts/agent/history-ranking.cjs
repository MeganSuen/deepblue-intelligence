'use strict';

const { existsSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { parseArgs } = require('node:util');
const { digestPattern, hash, inside, parse, readBounded, requireCondition: check } = require('../simbank/release.cjs');
const { openDictionaries } = require('../dictionaries/archive.cjs');
const { relationFields, effectiveFields } = require('../dictionaries/context.cjs');

const { SUBJECTS } = require('../../server/crawl-recovery/dictionary/interface.cjs');
const sourceSha256 = 'c3cd2dd0ce08713a49c8c935e2bc3b786396deeb42d10c022052156237256d82';
const localDay = milliseconds => new Date(milliseconds + 8 * 3600000).toISOString().slice(0, 10);
const safeName = value => typeof value === 'string' && value.length <= 1000 && !/[\p{Cc}\p{Cf}]/u.test(value);
// Private evidence stays outside the mobile dataset and its baseline digest.
function withEvidence(item, evidence) {
  const extra = evidence?.get(item._id);
  if (!extra) return item;
  const { ingestedAt, ...facts } = extra;
  return { ...item, ...facts, ...(ingestedAt && { createdAt: new Date(ingestedAt).toISOString() }) };
}

function projectRanking(history, source, dictionaries, corrections = []) {
  // Reviewed corrections are input to this one build, never a second runtime overlay.
  const pending = new Map(corrections.map(change => [change.id, change]));
  check(pending.size === corrections.length, 'DUPLICATE_REVIEW');
  check(hash(source) === sourceSha256, 'RANKING_SOURCE_DIGEST_MISMATCH');
  const json = source.toString('utf8').trim();
  const rows = json.startsWith('[') ? JSON.parse(json) : json.split(/\r?\n/).map(line => JSON.parse(line));
  const archived = new Map(rows.map(row => [row._id, row]));
  check(archived.size === rows.length, 'RANKING_SOURCE_IDS_INVALID');
  const entries = [];
  for (const item of history.data.dataset.intel) {
    const row = archived.get(item._id);
    check(row && row.city === item.city && row.published === true && !row.rejected && row.reviewStatus !== 'rejected',
      'RANKING_SOURCE_ROW_MISMATCH');
    const ingestedAt = typeof row.createdAt === 'number' ? row.createdAt : Date.parse(row.createdAt?.$date);
    check(Number.isSafeInteger(ingestedAt) && localDay(ingestedAt) === item.ingestedDate, 'RANKING_SOURCE_DATE_MISMATCH');
    const change = pending.get(item._id);
    if (change) {
      check(change.before === hash(JSON.stringify(row)) && change.reason?.trim() &&
        (change.subject === undefined || (change.subject === '' || SUBJECTS.includes(change.subject))) &&
        (change.subjectCompany === undefined || change.subjectCompany === ''), 'INVALID_HISTORY_REVIEW');
      pending.delete(item._id);
    }
    const entry = { id: item._id, ingestedAt, subject: change?.subject ?? row.subject ?? '', sourceCount: row.sourceCount,
      eventFingerprint: row.eventFingerprint || '', ...effectiveFields({ ...item, subjectCompany: change?.subjectCompany ?? row.subjectCompany }, dictionaries) };
    entries.push(entry);
  }
  check(!pending.size, 'UNADMITTED_HISTORY_REVIEW');
  return { schema: 2, reviewSha256: hash(JSON.stringify(corrections)), dictionarySha256: dictionaries.edition(), baselineSha256: history.digest, sourceSha256, entries };
}

function openHistoryRanking(directory, digest, history, dictionaries) {
  if (!digest) return undefined;
  check(digestPattern.test(digest), 'HISTORY_RANKING_DIGEST_INVALID');
  const bytes = readBounded(inside(directory, 'history-ranking-' + digest + '.json'), 256 * 1024);
  check(hash(bytes) === digest, 'HISTORY_RANKING_DIGEST_MISMATCH');
  const asset = parse(bytes);
  const allowed = new Map(history.data.dataset.intel.map(item => [item._id, item]));
  check(asset.schema === 2 && digestPattern.test(asset.reviewSha256) && dictionaries && asset.dictionarySha256 === dictionaries.edition() && asset.baselineSha256 === history.digest && asset.sourceSha256 === sourceSha256 &&
    Array.isArray(asset.entries) && asset.entries.length === allowed.size, 'HISTORY_RANKING_BASELINE_MISMATCH');
  const evidence = new Map();
  for (const row of asset.entries) {
    const item = allowed.get(row.id);
    check(item && !evidence.has(row.id) && Number.isSafeInteger(row.ingestedAt) && row.ingestedAt > 0 &&
      row.ingestedAt < 8640000000000000 - 8 * 3600000 && localDay(row.ingestedAt) === item.ingestedDate &&
      safeName(row.subject) && safeName(row.subjectCompany) && safeName(row.eventFingerprint) &&
      Number.isSafeInteger(row.sourceCount) && row.sourceCount >= 0 &&
      Object.keys(relationFields).every(field => Array.isArray(row[field]) && row[field].length <= 1 &&
        row[field].every(name => name && safeName(name))) &&
      Object.keys(row).length === 8, 'HISTORY_RANKING_ENTRY_INVALID');
    const verified = effectiveFields({ ...item, subjectCompany: row.subjectCompany }, dictionaries);
    check(verified.subjectCompany === row.subjectCompany && Object.keys(relationFields).every(field =>
      JSON.stringify(verified[field]) === JSON.stringify(row[field])), 'HISTORY_RELATION_MISMATCH');
    const { ingestedAt, subject, subjectCompany, eventFingerprint, sourceCount, chainHits, sasacHits } = row;
    evidence.set(row.id, { ingestedAt, subject, subjectCompany, eventFingerprint, sourceCount, chainHits, sasacHits });
  }
  return evidence;
}

if (require.main === module) {
  const { values } = parseArgs({ options: {
    history: { type: 'string' }, baseline: { type: 'string' }, source: { type: 'string' },
    corrections: { type: 'string' }, dictionaries: { type: 'string' }, output: { type: 'string' }
  } });
  const { openHistory } = require('./cvm-business.cjs');
  const history = openHistory(values.history, values.baseline);
  const dictionaries = openDictionaries(values.dictionaries);
  const asset = projectRanking(history, readBounded(values.source, 4 * 1024 * 1024), dictionaries,
    values.corrections ? parse(readBounded(values.corrections, 256 * 1024)) : []);
  const bytes = Buffer.from(JSON.stringify(asset));
  const digest = hash(bytes);
  const output = join(values.output, 'history-ranking-' + digest + '.json');
  if (!existsSync(output)) writeFileSync(output, bytes, { flag: 'wx', mode: 0o600 });
  openHistoryRanking(values.output, digest, history, dictionaries);
  console.log(JSON.stringify({ digest, entries: asset.entries.length,
    chain: asset.entries.filter(row => row.chainHits.length).length, sasac: asset.entries.filter(row => row.sasacHits.length).length }));
}

module.exports = { projectRanking, openHistoryRanking, withEvidence };
