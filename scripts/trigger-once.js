'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { runCrawl } = require('../server/crawl-recovery/operations/entry.cjs');
const { fixturePorts } = require('../server/crawl-recovery/operations/fixture.cjs');
const { openIsolatedStore } = require('../server/crawl-recovery/operations/isolated-store.cjs');
const { applyIntelReview } = require('../server/crawl-recovery/operations/brief.cjs');
const { syntheticBrief } = require('../server/crawl-recovery/operations/brief-fixture.cjs');
const { discover, digestPattern, hash, inside, readBounded } = require('./simbank/release.cjs');
const { historicalSnapshot, retrieve } = require('./simbank/adapter.cjs');
const { applyEnrichment } = require('../miniprogram/utils/intel-enrichment');
const { industries } = require('../miniprogram/utils/config');

function historicalReference(sha256, enrichmentSha256) {
  const dataset = historicalSnapshot(sha256);
  const bytes = readBounded(inside(path.resolve(__dirname, '..'), 'miniprogram/demo-data/active-enrichment.js'), 4 * 1024 * 1024);
  if (!digestPattern.test(enrichmentSha256) || hash(bytes) !== enrichmentSha256) throw Error('HISTORICAL_ENRICHMENT_DIGEST_MISMATCH');
  const header = "'use strict';\n// Local archive metadata, excluded from Git.\nmodule.exports = ";
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (!text.startsWith(header) || !text.endsWith(';\n')) throw Error('HISTORICAL_ENRICHMENT_INVALID');
  const enrichment = JSON.parse(text.slice(header.length, -2));
  const projection = applyEnrichment(dataset, dataset.intel, enrichment, [...new Set([...industries, ...dataset.industryTags])]);
  if (projection.intel === dataset.intel) throw Error('HISTORICAL_ENRICHMENT_INVALID');
  return { readSnapshot: () => ({
    dataClass: 'HISTORICAL',
    rows: projection.intel.filter(row => row.admission === 'APPROVED_PRIVATE').map(row => ({
      _id: 'archive:' + row._id, title: row.title, subject: row.subject, subjectCompany: row.subjectCompany,
      categoryL1: row.category, categoryL2: row.categoryL2,
      eventChainId: row.eventChainId, eventFingerprint: row.eventFingerprint,
      publishTime: row.publishTime || row.publishDate, createdAt: row.createdAt || row.ingestedDate, originalUrl: row.originalUrl,
      sources: row.sources.map(source => ({ name: source.name, id: source.id || source.name })),
      sourceCount: row.sources.length
    }))
  }) };
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    live: { type: 'boolean' }, 'offline-fixture': { type: 'string' }, 'state-dir': { type: 'string' }, 'request-id': { type: 'string' },
    'theme-only': { type: 'boolean', default: false }, limit: { type: 'string' }, 'simbank-final': { type: 'string' },
    'historical-digest': { type: 'string' }, 'historical-enrichment-digest': { type: 'string' },
    id: { type: 'string' }, status: { type: 'string' }, decision: { type: 'string' },
    date: { type: 'string' }, category: { type: 'string' },
    reason: { type: 'string', multiple: true }
  } });
  const [command = 'run'] = positionals;
  if (positionals.length > 1 || !['run', 'review-list', 'review-detail', 'review', 'intel-page', 'intel-detail',
    'brief-detail', 'brief-sources'].includes(command)) {
    throw Error('MANUAL_COMMAND_INVALID');
  }
  if (values.live) {
    if (command !== 'run' || Object.keys(values).some(key =>
      !['live','request-id','limit','theme-only'].includes(key)) || values['theme-only'] ||
      (values.limit !== undefined && values.limit !== '1')) throw Error('LIVE_SOURCE_SCOPE_REQUIRED');
    const operation = require('./operations-runtime.cjs').operationsFromEnv();
    const result = await operation.crawl(values['request-id']);
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    if (result.status !== 'SAVED') process.exitCode = 1;
    return;
  }
  let input, ports;
  if (command === 'run') {
    if (!values['offline-fixture']) throw Error('REAL_DATA_DENIED');
    if (!values['request-id']) throw Error('REQUEST_ID_REQUIRED');
    if (values.limit !== undefined && !/^[1-9]\d*$/.test(values.limit)) throw Error('ANALYSIS_LIMIT_INVALID');
    const filename = values['offline-fixture'];
    const file = fs.lstatSync(filename);
    if (!file.isFile() || file.size > 8 * 1024 * 1024) throw Error('OFFLINE_FIXTURE_INVALID');
    const fixture = JSON.parse(fs.readFileSync(filename, 'utf8'));
    ports = fixturePorts(fixture);
    input = { mode: 'SYNTHETIC', sources: fixture.sources, keywords: fixture.keywords, plan: fixture.plan,
      requestId: values['request-id'], themeOnly: values['theme-only'],
      ...(values.limit !== undefined && { limit: Number(values.limit) }) };
    ports.knowledge = openKnowledge(values['simbank-final']);
    if (values['historical-digest'] || values['historical-enrichment-digest']) {
      ports.historicalReference = historicalReference(values['historical-digest'], values['historical-enrichment-digest']);
    }
  }
  if (!values['state-dir']) throw Error('ISOLATED_STATE_DIRECTORY_REQUIRED');
  const store = openIsolatedStore(values['state-dir']);
  const { id, status, decision, reason } = values;
  try {
    const operations = {
      run: () => runCrawl(input, { ...ports, store, clock: Date.now }),
      'review-list': () => store.listReview({ status }),
      'review-detail': () => store.reviewDetail({ id, status }),
      review: () => {
        const { session } = store.reviewDetail({ id, status });
        return applyIntelReview({ id, expectedState: status, session, transition: decision, rejectReasons: reason },
          { store, clock: Date.now, briefModel: syntheticBrief, knowledge: openKnowledge(values['simbank-final']) });
      },
      'intel-page': () => store.feed('intelPage', { page: 1 }),
      'intel-detail': () => store.feed('intelDetail', { id }),
      'brief-detail': () => store.feed('brief', { date: values.date }),
      'brief-sources': () => store.feed('briefSources', { date: values.date, category: values.category })
    };
    const result = await operations[command]();
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    if (['FAILED', 'BRIEF_FAILED', 'BRIEF_PENDING'].includes(result.status) || result.brief?.status === 'FAILED') process.exitCode = 1;
  } finally { store.close(); }
}

function openKnowledge(root) {
  if (!root) return undefined;
  const pack = discover(root);
  return { identity: pack.identity, retrieve: query => retrieve(pack, query), verify: pack.verify };
}

if (require.main === module) main().catch(error => {
  process.stderr.write(error.message + '\n');
  process.exitCode = 1;
});

module.exports = { historicalReference, openKnowledge };
