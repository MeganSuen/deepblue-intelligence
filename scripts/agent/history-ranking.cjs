'use strict';

const { existsSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { parseArgs } = require('node:util');
const { digestPattern, hash, inside, parse, readBounded, requireCondition: check } = require('../simbank/release.cjs');
const { openDictionaries } = require('../dictionaries/archive.cjs');
const { placeLabels } = require('../../miniprogram/utils/intel-geography');

const sourceSha256 = 'c3cd2dd0ce08713a49c8c935e2bc3b786396deeb42d10c022052156237256d82';
const localDay = milliseconds => new Date(milliseconds + 8 * 3600000).toISOString().slice(0, 10);
const fieldIsSafe = value => value === undefined || typeof value === 'string' && value.length <= 100 &&
  !/[\p{Cc}\p{Cf}@0-9]/u.test(value) && placeLabels(value).length === 1;

function projectRanking(history, source, dictionaries) {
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
    const entry = { id: item._id, ingestedAt, chain: Boolean(row.chainHits?.length), sasac: Boolean(row.sasacHits?.length) };
    // Only the archived principal, independently mentioned in the admitted card, may supply Shanghai backfill.
    const name = row.subjectCompany?.trim();
    if (item.city === '上海' && (!item.district || !item.park) && name?.length >= 4 &&
        [item.title, item.summary, item.detail].some(text => text?.includes(name))) {
      const result = dictionaries.subject('enterprise-parks', name);
      if (result.status === 'MATCH') {
        const [{ variants: [{ values }] }] = result.candidates;
        if (values.city === item.city && values.district &&
            (!item.district || placeLabels(item.district).includes(values.district))) {
          if (!item.district && fieldIsSafe(values.district)) entry.district = values.district;
          if (!item.park && values.park && fieldIsSafe(values.park)) entry.park = values.park;
        }
      }
    }
    entries.push(entry);
  }
  return { schema: 1, baselineSha256: history.digest, sourceSha256, entries };
}

function openHistoryRanking(directory, digest, history) {
  if (!digest) return undefined;
  check(digestPattern.test(digest), 'HISTORY_RANKING_DIGEST_INVALID');
  const bytes = readBounded(inside(directory, 'history-ranking-' + digest + '.json'), 256 * 1024);
  check(hash(bytes) === digest, 'HISTORY_RANKING_DIGEST_MISMATCH');
  const asset = parse(bytes);
  const allowed = new Map(history.data.dataset.intel.map(item => [item._id, item]));
  check(asset.schema === 1 && asset.baselineSha256 === history.digest && asset.sourceSha256 === sourceSha256 &&
    Array.isArray(asset.entries) && asset.entries.length === allowed.size, 'HISTORY_RANKING_BASELINE_MISMATCH');
  const evidence = new Map();
  for (const row of asset.entries) {
    const item = allowed.get(row.id);
    check(item && !evidence.has(row.id) && Number.isSafeInteger(row.ingestedAt) && row.ingestedAt > 0 &&
      row.ingestedAt < 8640000000000000 - 8 * 3600000 && localDay(row.ingestedAt) === item.ingestedDate &&
      typeof row.chain === 'boolean' && typeof row.sasac === 'boolean' &&
      fieldIsSafe(row.district) && fieldIsSafe(row.park) &&
      (row.district === undefined || item.city === '上海' && !item.district) &&
      (row.park === undefined || item.city === '上海' && !item.park), 'HISTORY_RANKING_ENTRY_INVALID');
    const { id, ingestedAt, chain, sasac, district, park } = row;
    evidence.set(id, { ingestedAt, chain, sasac, district, park });
  }
  return evidence;
}

if (require.main === module) {
  const { values } = parseArgs({ options: {
    history: { type: 'string' }, baseline: { type: 'string' }, source: { type: 'string' },
    dictionaries: { type: 'string' }, output: { type: 'string' }
  } });
  const { openHistory } = require('./cvm-business.cjs');
  const history = openHistory(values.history, values.baseline);
  const asset = projectRanking(history, readBounded(values.source, 4 * 1024 * 1024), openDictionaries(values.dictionaries));
  const bytes = Buffer.from(JSON.stringify(asset));
  const digest = hash(bytes);
  const output = join(values.output, 'history-ranking-' + digest + '.json');
  if (!existsSync(output)) writeFileSync(output, bytes, { flag: 'wx', mode: 0o600 });
  openHistoryRanking(values.output, digest, history);
  console.log(JSON.stringify({ digest, entries: asset.entries.length,
    chain: asset.entries.filter(row => row.chain).length, sasac: asset.entries.filter(row => row.sasac).length,
    shanghaiDistrict: asset.entries.filter(row => row.district).length, shanghaiPark: asset.entries.filter(row => row.park).length }));
}

module.exports = { projectRanking, openHistoryRanking };
