'use strict';

const path = require('node:path');
const { discover } = require('./simbank/release.cjs');
const { openHistory, openCityParks } = require('./agent/cvm-business.cjs');
const { openHistoryExtras } = require('./agent/history-extras.cjs');
const { openHistoryRanking } = require('./agent/history-ranking.cjs');
const { openDictionaries } = require('./dictionaries/archive.cjs');
const { createOperations } = require('../server/crawl-recovery/operations/live-runtime.cjs');

function operationsFromEnv(env=process.env) {
  if (env.DEEPBLUE_OPERATIONS !== 'authoritative-v1') throw Error('REAL_DATA_DENIED');
  const inputs=['DEEPBLUE_OPERATIONS_CONFIG','DEEPBLUE_OPERATIONS_STATE','DEEPBLUE_OPERATIONS_REFERENCE',
    'DEEPBLUE_OPERATIONS_BUSINESS','DEEPBLUE_OPERATIONS_HISTORY','DEEPBLUE_OPERATIONS_KB'];
  if (!inputs.every(key=>env[key]&&path.isAbsolute(env[key]))) throw Error('OPERATIONS_CONFIGURATION_REQUIRED');
  const baseline=openHistory(env.DEEPBLUE_OPERATIONS_HISTORY,env.DEEPBLUE_HISTORY_SHA256||'');
  const history = openHistoryExtras(env.DEEPBLUE_OPERATIONS_HISTORY, env.DEEPBLUE_HISTORY_EXTRAS_SHA256, baseline);
  const digest = env.DEEPBLUE_HISTORY_RANKING_SHA256;
  const rankingEvidence = openHistoryRanking(env.DEEPBLUE_OPERATIONS_HISTORY, digest, baseline,
    digest && openDictionaries(env.DEEPBLUE_OPERATIONS_REFERENCE));
  const privateConfig = path.dirname(env.DEEPBLUE_OPERATIONS_CONFIG);
  let cityParks;
  try { cityParks = openCityParks(privateConfig); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const openPack=()=>discover(env.DEEPBLUE_OPERATIONS_KB,{cloud:env.DEEPBLUE_OPERATIONS_KB.startsWith('/srv/')});
  return createOperations({config:env.DEEPBLUE_OPERATIONS_CONFIG,state:env.DEEPBLUE_OPERATIONS_STATE,
    reference:env.DEEPBLUE_OPERATIONS_REFERENCE,businessFile:env.DEEPBLUE_OPERATIONS_BUSINESS,history,openPack,cityParks,rankingEvidence});
}

module.exports = { operationsFromEnv };
