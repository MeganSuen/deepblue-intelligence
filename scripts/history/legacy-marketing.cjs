'use strict';

const { archiveDate, hash } = require('./transform.cjs');
const { header, archiveModule } = require('../../miniprogram/utils/dataset-fingerprint');
const { businessFields, statuses, validateLegacy } = require('../../miniprogram/utils/legacy-marketing');

const shortHash = (domain, value) => hash(domain + ':' + value).slice(0, 32);

function selected(value, ranges) {
  if (ranges === undefined) return value || '';
  if (!Array.isArray(ranges)) throw new Error('INVALID_ADMISSION_SELECTION');
  let end = 0;
  return ranges.map(range => {
    if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isInteger) ||
        range[0] < end || range[1] <= range[0] || range[1] > value.length) {
      throw new Error('INVALID_ADMISSION_SELECTION');
    }
    end = range[1];
    return value.slice(...range);
  }).join('\n');
}

function projectLegacy(rows, baseline, archiveSha256, decisions) {
  const serialized = baseline.toString('utf8');
  if (!serialized.startsWith(header + 'module.exports = ') || !serialized.endsWith(';\n')) {
    throw new Error('INVALID_HISTORICAL_BASELINE');
  }
  const dataset = JSON.parse(serialized.slice((header + 'module.exports = ').length, -2));
  if (dataset.mode !== 'HISTORICAL' || !Buffer.from(archiveModule(dataset)).equals(baseline)) {
    throw new Error('INVALID_HISTORICAL_BASELINE');
  }
  const visible = new Map(dataset.intel.filter(row => row.admission === 'APPROVED_PRIVATE' && !row.rejected &&
    !row.isHidden && !row.isReverseExample && row.reviewStatus !== 'rejected').map(row => [row._id, row]));
  const ids = new Set();
  const statusCounts = {};
  const admitted = {};
  const excluded = {};
  const fieldsWithheld = {};
  const increment = (counts, key) => { counts[key] = (counts[key] || 0) + 1; };
  const leads = [];
  for (const raw of rows) {
    if (typeof raw._id !== 'string' || !/^[A-Za-z0-9_-]{1,96}$/.test(raw._id) ||
        ids.has(raw._id) || !statuses.includes(raw.status)) throw new Error('INVALID_LEGACY_RECORD');
    ids.add(raw._id);
    increment(statusCounts, raw.status);
    const source = visible.get(raw.sourceIntelId);
    if (!source) {
      increment(excluded, raw.sourceIntelId ? 'SOURCE_NOT_VISIBLE' : 'SOURCE_UNCONFIRMED');
      continue;
    }
    const decision = Object.hasOwn(decisions, raw._id) ? decisions[raw._id] : null;
    if (!decision) {
      increment(excluded, 'CONTENT_NOT_APPROVED');
      continue;
    }
    const lead = {
      _id: 'legacy-' + shortHash('lead', raw._id), sourceIntelId: source._id,
      legacyStatus: raw.status, archiveDate: archiveDate(raw.createdAt), originalInfoDate: raw.infoDate || '',
      urgency: raw.urgency, hasChain: raw.hasChain === true, hasSasac: raw.hasSasac === true,
      group: decision.group ? 'legacy-group-' + shortHash('context', source._id + ':' + decision.group) : '',
      match: decision.match || ''
    };
    for (const field of businessFields) {
      const value = field === 'actionSuggestion' ? raw.actionSuggestion ?? raw.action_suggestion ?? '' : raw[field] ?? '';
      if (typeof value !== 'string') throw new Error('INVALID_LEGACY_TEXT');
      lead[field] = selected(value, decision.keep?.[field]);
      if (lead[field] !== value) increment(fieldsWithheld, field);
    }
    // A source title is available even if the archive headline was withheld.
    if (!lead.title) lead.title = source.title;
    const products = raw.products ?? [];
    if (!Array.isArray(products) || !products.every(value => typeof value === 'string')) throw new Error('INVALID_LEGACY_PRODUCTS');
    const kept = decision.productIndexes ?? products.map((_, index) => index);
    if (!Array.isArray(kept) || new Set(kept).size !== kept.length ||
        !kept.every(index => Number.isInteger(index) && index >= 0 && index < products.length)) {
      throw new Error('INVALID_ADMISSION_SELECTION');
    }
    lead.products = kept.map(index => products[index]);
    if (lead.products.length !== products.length) increment(fieldsWithheld, 'products');
    if (!validateLegacy(lead)) {
      increment(excluded, 'PRIVATE_OR_INVALID_CONTENT');
      continue;
    }
    leads.push(lead);
    increment(admitted, raw.status);
  }
  if (Object.keys(decisions).some(id => !ids.has(id))) throw new Error('DECISION_NOT_IN_ARCHIVE');
  return { data: { schema: 1, mode: dataset.mode, datasetVersion: dataset.version,
    datasetSha256: hash(baseline), archiveSha256, leads },
    summary: { total: rows.length, statusCounts, admitted, excluded, fieldsWithheld,
      actionSuggestions: leads.filter(lead => lead.actionSuggestion).length } };
}

module.exports = { projectLegacy };
