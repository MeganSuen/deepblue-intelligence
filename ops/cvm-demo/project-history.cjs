'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { hash, parse } = require('../../scripts/simbank/release.cjs');
const { archiveModule, header } = require('../../miniprogram/utils/dataset-fingerprint');
const { applyEnrichment } = require('../../miniprogram/utils/intel-enrichment');

const fingerprints = {
  dataset: 'd96f332f7836ea7e9e17ed90c84fdf2a1455ffc8af8528c314bfea5061aa234b',
  marketing: '6fef61a4e3d823b062add1c4bac2a41bffeec40bc4dbfe01bec0914819a29d0b',
  enrichment: 'fe6c810a7f7bee6103fdbccf3282abb55baeeec07f2f67c0a6ef00e6d2d0c0cd',
  'legacy-marketing': 'adb4ae426c6f49e689af9080a7cee8999afbe03552b5c652a50ad9417675ee67'
};
const pick = (object, keys) => Object.fromEntries(keys.map(key => [key, object[key]]));
const sensitive = /仅限内部|不得外传|客户名单|身份证号|微信号|联系电话|联系方式|\b1[3-9]\d{9}\b|[\w.+%-]+@[\w.-]+\.[a-zA-Z]{2,}|BEGIN [A-Z ]*PRIVATE KEY/i;
const legacyBank = /(?:本行|我行|内部经营|本集团)/;

function read(name) {
  const bytes = fs.readFileSync(path.join(__dirname, '../../miniprogram/demo-data/active-' + name + '.js'));
  assert.equal(hash(bytes), fingerprints[name], name);
  const text = bytes.toString('utf8');
  assert(text.startsWith(header) || text.startsWith("'use strict';\n// Local "));
  return parse(Buffer.from(text.slice(text.indexOf('module.exports = ') + 17, -2)));
}

module.exports = { read };

function build() {
  const original = read('dataset'), enrichment = read('enrichment');
  const marketing = read('marketing'), legacy = read('legacy-marketing');
  assert([original, enrichment, marketing, legacy].every(record => record.mode === 'HISTORICAL'));
  assert([enrichment, marketing, legacy].every(record => record.datasetVersion === original.version));
  assert.equal(legacy.datasetSha256, fingerprints.dataset);
  const prepared = applyEnrichment(original, original.intel, enrichment, original.industryTags);
  assert.notEqual(prepared.intel, original.intel);
  const intelFields = ('_id admission category categoryL2 city industries importance title summary detail publishDate publishTime ingestedDate source sources briefDemoted themeExcluded district park originalUrl').split(' ');
  const held = { intelAnalysis: [], briefRoles: [], briefFields: [], legacyProductLabels: [], omittedSourceLinks: [] };
  const intel = prepared.intel.map(item => {
    assert.equal(item.admission, 'APPROVED_PRIVATE');
    assert([item.title, item.summary, item.detail, item.source, ...item.sources.map(row => row.name)].every(text => !sensitive.test(text)), item._id);
    if (item.analysis) held.intelAnalysis.push(item._id);
    if (!item.originalUrl) held.omittedSourceLinks.push(item._id);
    return { ...pick(item, intelFields), analysis: '' };
  });
  const byId = new Map(intel.map(item => [item._id, item]));
  assert.equal(intel.length, 738);
  assert.equal(byId.size, intel.length);
  const briefs = Object.fromEntries(Object.entries(original.briefs).map(([date, brief]) => [date, {
    ...pick(brief, ['date', 'stats', 'featured', 'pool', 'unavailable']),
    briefBullets: Object.fromEntries(Object.entries(brief.briefBullets).map(([category, text]) => {
      if (sensitive.test(text) || legacyBank.test(text)) { held.briefFields.push({ date, category, field: 'bullet' }); return [category, '']; }
      return [category, text];
    })),
    synthCards: Object.fromEntries(Object.entries(brief.synthCards).map(([category, card]) => {
      assert([...(brief.featured[category] || []), ...(brief.pool[category] || [])].every(id =>
        byId.get(id)?.category === category && byId.get(id)?.ingestedDate === date));
      if (!card) return [category, null];
      const output = {};
      for (const field of ['title', 'summary', 'detail']) {
        const value = card[field];
        if (sensitive.test(value) || legacyBank.test(value)) held.briefFields.push({ date, category, field });
        output[field] = sensitive.test(value) || legacyBank.test(value) ? '' : value;
      }
      output.aiAnalysis = Object.fromEntries(Object.keys(card.aiAnalysis).map(role => {
        held.briefRoles.push({ date, category, role });
        return [role, ''];
      }));
      return [category, output];
    }))
  }]));
  assert.equal(Object.keys(briefs).length, 3);
  const dataset = { ...pick(original, ['mode', 'version', 'date', 'industryTags']), intel, briefs };
  const official = { ...pick(marketing, ['mode', 'datasetVersion', 'knowledge']), leads: marketing.leads };
  assert.equal(official.knowledge.package_id, 'shanghai-tech-bank');
  assert(official.leads.every(lead => byId.has(lead.sourceIntelId) && !sensitive.test(JSON.stringify(lead))));
  const legacyProjection = {
    ...pick(legacy, ['schema', 'mode', 'datasetVersion', 'archiveSha256']),
    datasetSha256: hash(archiveModule(dataset)),
    leads: legacy.leads.map(lead => {
      assert(byId.has(lead.sourceIntelId) && !sensitive.test(JSON.stringify(lead)));
      if (lead.products.length) held.legacyProductLabels.push({ id: lead._id, count: lead.products.length });
      return { ...lead, products: [], hasChain: false, hasSasac: false };
    })
  };
  assert.equal(official.leads.length, 3);
  assert.equal(legacyProjection.leads.length, 14);
  return { projection: { schema: 1, dataset, operations: pick(prepared, ['priority', 'themes']),
    official, legacy: legacyProjection, sourceFingerprints: fingerprints }, held, intelFields };
}

if (require.main === module) {
  const directory = process.argv[2];
  assert(directory);
  const { projection, held, intelFields } = build();
  const bytes = Buffer.from(JSON.stringify(projection));
  const digest = hash(bytes);
  const manifest = { sha256: digest, bytes: bytes.length, sourceFingerprints: fingerprints,
    sourceMode: projection.dataset.mode, sourceVersion: projection.dataset.version, intelFields,
    counts: { intel: projection.dataset.intel.length, briefs: Object.keys(projection.dataset.briefs).length,
      official: projection.official.leads.length, legacy: projection.legacy.leads.length },
    briefDates: Object.keys(projection.dataset.briefs), held };
  fs.writeFileSync(path.join(directory, 'history-' + digest + '.json'), bytes, { mode: 0o600 });
  fs.writeFileSync(path.join(directory, 'MIGRATION.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify({ sha256: digest, counts: manifest.counts,
    held: Object.fromEntries(Object.entries(held).map(([key, values]) => [key, values.length])) }));
}
