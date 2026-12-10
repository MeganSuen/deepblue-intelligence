'use strict';

const { parseArgs } = require('node:util');
const { generateBrief, updateBrief } = require('../server/crawl-recovery/operations/brief.cjs');
const { syntheticBrief } = require('../server/crawl-recovery/operations/brief-fixture.cjs');
const { openIsolatedStore } = require('../server/crawl-recovery/operations/isolated-store.cjs');
const { openKnowledge } = require('./trigger-once.js');

async function main() {
  const { values } = parseArgs({ options: {
    offline: { type: 'boolean' }, live: { type: 'boolean' }, 'request-id': { type: 'string' }, 'state-dir': { type: 'string' }, 'simbank-final': { type: 'string' },
    date: { type: 'string' }, force: { type: 'boolean' },
    demote: { type: 'boolean' }, recompute: { type: 'boolean' }, category: { type: 'string' }, id: { type: 'string' }
  } });
  if (values.live) {
    if (Object.keys(values).some(key=>!['live','request-id','date','force'].includes(key))) throw Error('INVALID_BRIEF_COMMAND');
    const operations = require('./operations-runtime.cjs').operationsFromEnv();
    const result = await operations.generateBrief(values['request-id'],{date:values.date,force:values.force});
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return;
  }
  if (!values.offline) throw Error('REAL_DATA_DENIED');
  const { date, force, demote, recompute, category, id } = values;
  if ((demote && recompute) || ((demote || recompute) && (!date || !category || !id || force)) ||
      (!demote && !recompute && (category || id))) throw Error('INVALID_BRIEF_COMMAND');
  if (!values['state-dir']) throw Error('ISOLATED_STATE_DIRECTORY_REQUIRED');
  const knowledge = openKnowledge(values['simbank-final']);
  const store = openIsolatedStore(values['state-dir']);
  try {
    const ports = { store, clock: Date.now, briefModel: syntheticBrief, knowledge };
    const result = demote || recompute
      ? await updateBrief({ date, category, id, action: demote ? 'demote' : 'recompute' }, ports)
      : await generateBrief({ date, force }, ports);
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    if (result.status === 'FAILED') process.exitCode = 1;
  } finally { store.close(); }
}

main().catch(error => {
  process.stderr.write(error.message + '\n');
  process.exitCode = 1;
});
