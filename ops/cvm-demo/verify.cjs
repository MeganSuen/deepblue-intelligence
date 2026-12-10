'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { dataPath, kbFinal, openKnowledge, port, readAccess } = require('../../scripts/agent/cvm-demo.cjs');
const { assess } = require('../../scripts/simbank/adapter.cjs');
const { parse, paths } = require('../../scripts/simbank/release.cjs');

async function verify() {
  assert(process.getuid() !== 0, 'Run as the application account');
  const pack = openKnowledge();
  for (const target of [path.dirname(kbFinal), fs.realpathSync(kbFinal), pack.release,
    pack.asset(paths.knowledge).file, pack.asset(paths.match).file]) {
    fs.accessSync(target, fs.constants.R_OK);
    assert.throws(() => fs.accessSync(target, fs.constants.W_OK), { code: 'EACCES' });
  }
  const fixtureId = 'capital-arrived-debt-refused';
  const fixture = parse(pack.asset('tests/fixtures.json').bytes).find(item => item.id === fixtureId);
  assert(fixture, 'The current release lacks the synthetic verification fixture');
  const { result } = assess(pack, { payload: fixture.input, query: '孵化器',
    source: { kind: 'synthetic_reference', fixture: fixtureId } }, { runRoot: path.join(dataPath, 'simbank-runs') });
  const statuses = result.matches.map(row => row.status).sort();
  assert.deepEqual(statuses, ['excluded', 'priority', 'priority', 'verify']);
  assert.equal(result.opportunity_units.length, 3);

  const access = readAccess();
  const post = async (route, body = {}, authorized = true) => {
    const response = await fetch('http://127.0.0.1:' + port + route, { method: 'POST',
      headers: { 'content-type': 'application/json', ...(authorized ? { authorization: 'Bearer ' + access } : {}) },
      body: JSON.stringify(body), signal: AbortSignal.timeout(4000) });
    return { status: response.status, data: await response.json() };
  };
  assert.equal((await post('/health', {}, false)).status, 403);
  assert.deepEqual(await post('/health'), { status: 200, data: { modelReady: false, knowledgeReady: true } });
  assert.equal((await post('/probe', { session: 'expired' })).status, 401);
  const opened = await post('/session');
  assert.equal(opened.status, 200);
  assert.match(opened.data.session, /^[a-f0-9]{64}$/);
  const context = { session: opened.data.session, review: { revision: 0, rejected: [] } };
  const probe = await post('/probe', context);
  assert.equal(probe.status, 200);
  assert(probe.data.knowledgeMatches > 0);
  assert.equal(probe.data.modelReady, false);
  const disabled = { status: 400, data: { error: 'MODEL_NOT_AUTHORIZED' } };
  assert.deepEqual(await post('/start', { ...context, kind: 'chat', question: '合成测试' }), disabled);
  assert.deepEqual(await post('/start', { ...context, kind: 'lead', sourceId: 'synthetic' }), disabled);
  pack.verify();
  console.log(JSON.stringify({ uid: process.getuid(), kb: pack.identity, kbWriteDenied: true,
    fixture: fixtureId, statuses, opportunityUnits: result.opportunity_units.length,
    probeMatches: probe.data.knowledgeMatches, health: '200', unauthorized: '403', invalidSession: '401',
    chatAndLead: 'MODEL_NOT_AUTHORIZED' }));
}

verify().catch(error => {
  // Assertion payloads may contain an authorized session or private intermediate result.
  console.error(`CVM_DEMO_VERIFY_FAILED ${error.code ?? error.name} ${error.stack?.split('\n').find(line => /verify\.cjs:\d+/.test(line))?.trim() ?? ''}`);
  process.exitCode = 1;
});
