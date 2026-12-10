'use strict';

const path = require('node:path');
const { createAgentServer } = require('./server.cjs');
const { createWorkflow } = require('./workflow.cjs');
const { timingSafeEqual } = require('node:crypto');
const { digestPattern, discover, hash, parse, paths, readBounded } = require('../simbank/release.cjs');
const { assess, historicalRequest } = require('../simbank/adapter.cjs');
const { openHistory, openBusiness, openCityParks, openIntelAnalysis } = require('./cvm-business.cjs');
const { openHistoryRanking } = require('./history-ranking.cjs');
const { openHistoryExtras } = require('./history-extras.cjs');
const { openOperationalFeed } = require('./operational-feed.cjs');
const { createOperations } = require('../../server/crawl-recovery/operations/live-runtime.cjs');
const { openDictionaries } = require('../dictionaries/archive.cjs');
const { createHistoricalReview } = require('../dictionaries/historical.cjs');
const { deploymentConfig } = require('./cvm-config.cjs');
const { openLive } = require('./cvm-live.cjs');
const { openExperience } = require('./cvm-experience.cjs');
const { openMobileAccess } = require('./wechat-mobile.cjs');

const { config, dataPath, kbFinal, port } = deploymentConfig();
const accessFile = path.join(config, 'loopback-access');
const testAccessFile = path.join(config, 'test-access');
const previewFile = path.join(config, 'devtools-preview.json');

function openKnowledge() {
  const pack = discover(kbFinal, { cloud: true });
  for (const asset of Object.values(paths)) pack.asset(asset);
  pack.verify();
  return pack;
}

function readAccess(test = false) {
  return readBounded(test ? testAccessFile : accessFile, 65).toString('ascii').trim();
}

function previewAccess(token) {
  try {
    const { digest, issuedAt, expiresAt } = parse(readBounded(previewFile, 256));
    const now = Date.now();
    return digestPattern.test(digest) && Number.isSafeInteger(issuedAt) && Number.isSafeInteger(expiresAt) &&
      issuedAt <= now && now < expiresAt && expiresAt - issuedAt <= 30 * 60 * 1000 &&
      timingSafeEqual(Buffer.from(digest), Buffer.from(hash(token)));
  } catch { return false; }
}

function start() {
  let lastManifest;
  const openPack = () => {
    const pack = openKnowledge();
    if (lastManifest !== pack.identity.manifest_sha256) {
      console.log(JSON.stringify({ event: 'cloud_knowledge_ready', ...pack.identity }));
      lastManifest = pack.identity.manifest_sha256;
    }
    return pack;
  };
  openPack();
  const historyDir = dataPath + '/history';
  const baseline = openHistory(historyDir, process.env.DEEPBLUE_HISTORY_SHA256 || '');
  const history = openHistoryExtras(historyDir, process.env.DEEPBLUE_HISTORY_EXTRAS_SHA256, baseline);
  const experience = openExperience({ history, config, data: dataPath + '/business' });
  const mobile = openMobileAccess(config);
  const batch = openLive(history, openPack());
  const live = experience || batch;
  const { dataset, official, legacy } = history.data;
  const cityParks = openCityParks(config);
  const rankingEvidence = openHistoryRanking(historyDir, process.env.DEEPBLUE_HISTORY_RANKING_SHA256, baseline);
  const analysis = openIntelAnalysis(historyDir, process.env.DEEPBLUE_INTEL_ANALYSIS_SHA256, history);
  const operationsFeed = process.env.DEEPBLUE_CVM_OPERATIONS === 'authoritative-v1'
    ? openOperationalFeed(dataPath + '/operations/operations.sqlite') : undefined;
  const ownerFile = dataPath + '/business/experience.sqlite';
  const operations = operationsFeed && createOperations({ config:path.join(config, 'operations'),
    state:dataPath+'/operations', reference:dataPath+'/reference', businessFile:ownerFile, history, openPack, cityParks });
  const dictionaries = process.env.DEEPBLUE_DICTIONARY_ARCHIVE === 'approved-local-v1'
    ? openDictionaries(dataPath + '/reference') : undefined;
  const business = {
    owner: openBusiness(ownerFile, history, cityParks, analysis, undefined, { operationsFeed, rankingEvidence,
      openBriefCall: operations?.openBriefCall, canRecompute: () => operations?.hasPermit('brief.recompute') }),
    test: openBusiness(batch ? path.join(batch.home, 'business.sqlite') : dataPath + '/verification/experience.sqlite', history, cityParks, analysis, undefined, { rankingEvidence })
  };
  const makeWorkflow = (input, digest, readSnapshot) => createWorkflow({ openPack, dataset:input, digest,
    generate: live?.generate, scope: live?.scope, sharePreferences: !experience,
    dictionaryReview: dictionaries && createHistoricalReview(input, dictionaries, input.intel),
    prepareMatch: request => historicalRequest(request, readSnapshot),
    match: (pack, request) => assess(pack, request, { readSnapshot, runRoot: dataPath + '/simbank-runs' }) });
  const baseWorkflow = makeWorkflow(dataset, history.digest, history.readSnapshot);
  let operationalWorkflow, operationalVersion;
  function currentWorkflow() {
    if (!operationsFeed || !experience || live?.scope) return baseWorkflow;
    if (operationsFeed.revision() !== operationalVersion) {
      const source = operationsFeed.snapshot(Date.now());
      operationalVersion = source.revision;
      const combined = { ...dataset, intel:[...dataset.intel,...source.intel] };
      const digest = hash(JSON.stringify(combined));
      operationalWorkflow = source.intel.length ? makeWorkflow(combined, digest, expected=>{
        if (expected!==digest) throw Error('HISTORICAL_DIGEST_MISMATCH');
        return combined;
      }) : baseWorkflow;
    }
    return operationalWorkflow;
  }
  const workflow = { autoSaveLead: baseWorkflow.autoSaveLead, get byId() { return currentWorkflow().byId; },
    run: input=>currentWorkflow().run(input), searchKnowledge: query=>baseWorkflow.searchKnowledge(query) };
  const existing = [...official.leads, ...legacy.leads];
  const server = createAgentServer({ access: readAccess(), testAccess: readAccess(true), workflow,
    checkKnowledge: openPack, business, existing,
    previewAccess: experience?.normal ? previewAccess : experience?.previewAccess || previewAccess,
    previewActor: experience && !experience.normal ? 'owner' : 'test', mobile, live, ready: Boolean(live), allowDeep: Boolean(experience),
    budget: experience ? 64 : 4 });
  server.on('error', () => {
    console.error('LOOPBACK_LISTENER_FAILED');
    process.exitCode = 1;
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(JSON.stringify({ port, dataMode: dataset.mode, modelReady: false, projection: history.digest,
      intel: dataset.intel.length, briefs: Object.keys(dataset.briefs).length, leads: existing.length }));
    batch?.preflight().catch(() => console.error('LIVE_METADATA_PREFLIGHT_FAILED'));
  });
}

if (require.main === module) {
  try { start(); } catch (error) {
    console.error(/^[A-Z_]{3,48}$/.test(error.message) ? error.message : 'CVM_PREVIEW_STARTUP_FAILED');
    process.exitCode = 1;
  }
}

module.exports = { dataPath, kbFinal, port, openKnowledge, readAccess };
