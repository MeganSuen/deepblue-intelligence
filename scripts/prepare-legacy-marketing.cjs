'use strict';

const path = require('node:path');
const { parseArgs } = require('node:util');
const { verifiedInput } = require('./prepare-history-preview.cjs');
const { jsonLines } = require('./history/transform.cjs');
const { projectLegacy } = require('./history/legacy-marketing.cjs');
const { writeLegacyMarketing } = require('./history/marketing-module.cjs');

const repo = path.resolve(__dirname, '..');
const baseline = path.join(repo, 'miniprogram/demo-data/active-dataset.js');

function build({ archive, review, 'archive-sha256': archiveHash, 'review-sha256': reviewHash, 'dataset-sha256': datasetHash }) {
  if (![archive, review, archiveHash, reviewHash, datasetHash].every(Boolean)) throw new Error('COMPLETE_LEGACY_INPUTS_REQUIRED');
  const decisions = JSON.parse(verifiedInput(review, reviewHash));
  if (decisions.archiveSha256 !== archiveHash || !decisions.rows || Array.isArray(decisions.rows) ||
      typeof decisions.rows !== 'object') throw new Error('ADMISSION_ARCHIVE_MISMATCH');
  const { data, summary } = projectLegacy(jsonLines(verifiedInput(archive, archiveHash), 'LEGACY'),
    verifiedInput(baseline, datasetHash), archiveHash, decisions.rows);
  writeLegacyMarketing(repo, data);
  return summary;
}

if (require.main === module) {
  try {
    const { values } = parseArgs({ options: { archive: { type: 'string' }, review: { type: 'string' },
      'archive-sha256': { type: 'string' }, 'review-sha256': { type: 'string' }, 'dataset-sha256': { type: 'string' } } });
    console.log(JSON.stringify(build(values)));
  } catch (error) {
    const code = error.code ?? error.message;
    console.error(/^[A-Z0-9_]+$/.test(code) ? code : 'LEGACY_MARKETING_PREPARATION_FAILED');
    process.exitCode = 1;
  }
}

module.exports = { build };
