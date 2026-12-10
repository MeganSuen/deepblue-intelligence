'use strict';

const path = require('node:path');
const { requireCondition: check } = require('../simbank/release.cjs');

function deploymentConfig(env = process.env) {
  const root = env.DEEPBLUE_CVM_ROOT || '/srv/deepblue';
  const kbFinal = env.DEEPBLUE_SIMBANK_FINAL || path.join(root, 'knowledge', 'FINAL');
  const port = Number(env.DEEPBLUE_CVM_PORT ?? '17840');
  check(path.isAbsolute(root) && path.isAbsolute(kbFinal) && Number.isInteger(port) &&
    port >= 1024 && port <= 65535, 'CVM_CONFIGURATION_INVALID');
  return { config: path.join(root, 'config'), dataPath: path.join(root, 'data'), kbFinal, port };
}

module.exports = { deploymentConfig };
