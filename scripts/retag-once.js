'use strict';

const { parseArgs } = require('node:util');
const { operationsFromEnv } = require('./operations-runtime.cjs');
async function main() {
  const { values } = parseArgs({options:{ 'request-id':{type:'string'}, 'apply-digest':{type:'string'} }});
  if(values['apply-digest']&&!/^[a-f0-9]{64}$/.test(values['apply-digest'])) throw Error('RETAG_APPROVAL_REQUIRED');
  const result=await operationsFromEnv().retag(values['apply-digest']?'retag.apply':'retag.dryRun',values['request-id'],values['apply-digest']);
  process.stdout.write(JSON.stringify(result,null,2)+'\n');
}
if(require.main===module) main().catch(error=>{ process.stderr.write(error.message+'\n');process.exitCode=1; });
