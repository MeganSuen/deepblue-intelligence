'use strict';

const path = require('node:path');
const { discover } = require('./simbank/release.cjs');
const { openHistory, openCityParks } = require('./agent/cvm-business.cjs');
const { createOperations } = require('../server/crawl-recovery/operations/live-runtime.cjs');

function operationsFromEnv(env=process.env) {
  if (env.DEEPBLUE_OPERATIONS !== 'authoritative-v1') throw Error('REAL_DATA_DENIED');
  const inputs=['DEEPBLUE_OPERATIONS_CONFIG','DEEPBLUE_OPERATIONS_STATE','DEEPBLUE_OPERATIONS_REFERENCE',
    'DEEPBLUE_OPERATIONS_BUSINESS','DEEPBLUE_OPERATIONS_HISTORY','DEEPBLUE_OPERATIONS_KB'];
  if (!inputs.every(key=>env[key]&&path.isAbsolute(env[key]))) throw Error('OPERATIONS_CONFIGURATION_REQUIRED');
  const history=openHistory(env.DEEPBLUE_OPERATIONS_HISTORY,env.DEEPBLUE_HISTORY_SHA256||'');
  const privateConfig = path.dirname(env.DEEPBLUE_OPERATIONS_CONFIG);
  let cityParks;
  try { cityParks = openCityParks(privateConfig); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const openPack=()=>discover(env.DEEPBLUE_OPERATIONS_KB,{cloud:env.DEEPBLUE_OPERATIONS_KB.startsWith('/srv/')});
  return createOperations({config:env.DEEPBLUE_OPERATIONS_CONFIG,state:env.DEEPBLUE_OPERATIONS_STATE,
    reference:env.DEEPBLUE_OPERATIONS_REFERENCE,businessFile:env.DEEPBLUE_OPERATIONS_BUSINESS,history,openPack,cityParks});
}

module.exports = { operationsFromEnv };
