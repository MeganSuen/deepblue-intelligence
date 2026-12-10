'use strict';

const path = require('node:path');
const { parseArgs } = require('node:util');
const { inside, readBounded } = require('../simbank/release.cjs');
const { historicalSnapshot } = require('../simbank/adapter.cjs');
const { applyEnrichment, sourceLink } = require('../../miniprogram/utils/intel-enrichment');
const { industries } = require('../../miniprogram/utils/config');
const { openDictionaries } = require('./archive.cjs');
const { placeLabels } = require('../../miniprogram/utils/intel-geography');
const { supportsActor, sourceIdentity, dictionaryContext } = require('./context.cjs');

const entityDictionaries = ['enterprise-parks', 'enterprise-chain', 'enterprise-sasac', 'invest-institutions', 'cluster-parks'];
const repo = path.resolve(__dirname, '../..');
const enrichmentPath = 'miniprogram/demo-data/active-enrichment.js';
const enrichmentHeader = "'use strict';\n// Local archive metadata, excluded from Git.\nmodule.exports = ";

function isHistoricalVisible(record) {
  return record.admission === 'APPROVED_PRIVATE' && !record.rejected && !record.isHidden && !record.isReverseExample &&
    record.reviewStatus !== 'rejected';
}

function metadata(dataset) {
  try {
    const data = readBounded(inside(repo, enrichmentPath), 4 * 1024 * 1024);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data);
    if (!text.startsWith(enrichmentHeader) || !text.endsWith(';\n')) return null;
    const prepared = JSON.parse(text.slice(enrichmentHeader.length, -2));
    const { intel } = applyEnrichment(dataset, dataset.intel, prepared, [...new Set([...industries, ...dataset.industryTags])]);
    return intel === dataset.intel ? null : intel;
  } catch {
    return null;
  }
}

function createHistoricalReview(dataset, dictionaries, enriched) {
  if (dataset.mode !== 'HISTORICAL') throw new Error('HISTORICAL_MODE_REQUIRED');
  const approved = new Map(dataset.intel.filter(isHistoricalVisible).map(row => [row._id, row]));
  const records = enriched === undefined ? metadata(dataset) : enriched;
  const enrichment = new Map(records?.map(row => [row._id, row]));
  function record(id, rejected) {
    const source = approved.get(id);
    if (!source || rejected.has(id)) throw new Error('SOURCE_UNAVAILABLE');
    return enrichment.get(id) ?? source;
  }
  function entity(value, basis) {
    return { basis, lookups: Object.fromEntries(entityDictionaries.map(kind => [kind, (dictionaries.subject || dictionaries.lookup)(kind, value)])) };
  }
  function forIntel(id, rejected) {
    const row = record(id, rejected);
    const { subjectCompany, park, district, city, originalUrl } = row;
    const original = sourceLink(originalUrl);
    return {
      id, metadata: enrichment.has(id) ? 'AVAILABLE' : 'UNAVAILABLE',
      archiveGeography: { city, district, park },
      subject: subjectCompany?.trim() ? entity(subjectCompany, 'ARCHIVE_SUBJECT') : null,
      park: placeLabels(park).map(label => dictionaries.lookup('cluster-parks', label)),
      originalSource: original ? dictionaries.lookup('trusted-domains', original) : null
    };
  }
  function forDraft(id, subject, rejected) {
    record(id, rejected);
    return entity(subject, 'SOURCE_ANCHORED_DRAFT_SUBJECT');
  }
  function acceptsActor(id, actor, quote, rejected) {
    return supportsActor({ ...approved.get(id), ...record(id, rejected) }, actor, quote, dictionaries);
  }
  function samePrincipal(id, subject, rejected) {
    const row = record(id, rejected);
    return sourceIdentity({ ...approved.get(id), ...row }, row.subjectCompany, subject, dictionaries);
  }
  function forContext(ids, question, rejected, { articleOnly = false, advice, actor } = {}) {
    const rows = ids.slice(0, 3).map(id => {
      const { title, summary, detail, city, district, subjectCompany } = record(id, rejected);
      // Never attach the counterparty's corporate background to the acting party.
      const principal = actor !== undefined && samePrincipal(id, actor, rejected) !== true ? '' : subjectCompany;
      return { city, district, principal, bound: true, advice,
        text: [title, summary, detail?.split('【AI 分析')[0]].join('\n') };
    });
    if (question && !articleOnly) rows.unshift({ text: question.slice(0, 550) });
    return dictionaryContext(dictionaries, rows);
  }
  return { forIntel, forDraft, forContext, acceptsActor, samePrincipal };
}

if (require.main === module) {
  try {
    const { values } = parseArgs({ options: {
      assets: { type: 'string' }, dictionary: { type: 'string' }, exact: { type: 'string' },
      'intel-id': { type: 'string' }, 'dataset-sha256': { type: 'string' }
    } });
    const dictionaries = openDictionaries(values.assets);
    const direct = values.dictionary !== undefined || values.exact !== undefined;
    if (direct === Boolean(values['intel-id']) || direct && (!values.dictionary || !values.exact)) throw new Error('QUERY_REQUIRED');
    const result = direct ? dictionaries.lookup(values.dictionary, values.exact)
      : createHistoricalReview(historicalSnapshot(values['dataset-sha256']), dictionaries).forIntel(values['intel-id'], new Set());
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } catch (error) {
    process.stderr.write((/^[A-Z_]{3,48}$/.test(error.message) ? error.message : 'LOCAL_DICTIONARY_QUERY_FAILED') + '\n');
    process.exitCode = 1;
  }
}

module.exports = { createHistoricalReview, isHistoricalVisible };
