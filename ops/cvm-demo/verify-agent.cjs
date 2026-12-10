'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { openHistory, openBusiness } = require('../../scripts/agent/cvm-business.cjs');
const { createAgentServer } = require('../../scripts/agent/server.cjs');
const { createWorkflow } = require('../../scripts/agent/workflow.cjs');
const { openKnowledge, dataPath } = require('../../scripts/agent/cvm-demo.cjs');
const { assess, historicalRequest } = require('../../scripts/simbank/adapter.cjs');

async function verify() {
  assert(process.getuid() !== 0);
  const history = openHistory(dataPath + '/history', process.env.DEEPBLUE_HISTORY_SHA256);
  const [flash, consult, quote] = history.data.official.leads;
  // These synthetic replies cite the summary that fits in the ordinary request, including a prior answer.
  const facts = new Map([
    [flash.sourceIntelId, { subject: '帷幄Whale', transaction: '完成4000万美元C3轮融资', key: 'round_closed' }],
    [consult.sourceIntelId, { subject: '山东未来机器人', transaction: '推出国内首台套2000米级深海钻探取样机器人', key: 'first_set' }]
  ]);
  const folder = fs.mkdtempSync(path.join(dataPath, 'verification/agent03-'));
  const fixture = { ...history, data: { ...history.data,
    official: { ...history.data.official, leads: [quote] }, legacy: null } };
  const file = path.join(folder, 'fixture.sqlite');
  const business = { test: openBusiness(file, fixture), owner: openBusiness(path.join(folder, 'unused.sqlite'), fixture) };
  const candidates = [];
  const observed = { depth: false, reference: false, fromReply: false, formalAssessments: [] };
  const workflow = createWorkflow({
    openPack: openKnowledge, dataset: history.data.dataset, digest: history.digest,
    prepareMatch: input => historicalRequest(input, history.readSnapshot),
    match(pack, request) {
      const output = assess(pack, request, { runRoot: dataPath + '/simbank-runs', readSnapshot: history.readSnapshot });
      observed.formalAssessments.push({ matches: output.result.matches.length, groups: output.result.opportunity_units.length });
      return output;
    },
    async *generate({ messages, kind, mode }) {
      const payload = JSON.parse(messages.at(-1).content);
      const article = payload.intel[0];
      if (kind === 'chat') {
        if (mode === 'deep') {
          assert.match(messages[0].content, /1500字以内/);
          assert.equal(payload.marketingReference.title, quote.scope.transaction);
          observed.depth = true;
          observed.reference = true;
        }
        yield '以下为离线合成联调。先核对公开信息及实际业务需求。\n\n';
        await new Promise(resolve => setTimeout(resolve, 75));
        yield '再根据资金用途讨论可选服务。';
        return;
      }
      const { subject, transaction, key } = facts.get(article.id);
      const evidence = article.fields.summary.split('。', 1)[0];
      assert(evidence.includes(subject) && evidence.includes(transaction) && payload.allowedSignals.includes(key));
      const signals = [{ key, anchor: 'summary', quote: evidence }];
      if (article.id === consult.sourceIntelId) {
        assert.equal(payload.consultation.question, '请按公开事件梳理跟进方向');
        assert.match(payload.consultation.answer, /离线合成联调/);
        observed.fromReply = true;
      } else assert.equal(payload.consultation, undefined);
      yield JSON.stringify({ subject, transaction,
        project: null, purpose: null, anchor: 'summary', quote: evidence, signals,
        action: '联系业务负责人核对已披露事实和当前需求，取得适用条件后再讨论。' });
    }
  });
  const access = randomBytes(32).toString('hex'), testAccess = randomBytes(32).toString('hex');
  const server = createAgentServer({ access, testAccess, business, workflow, ready: true, budget: 5, allowDeep: true });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const endpoint = 'http://127.0.0.1:' + server.address().port;
    const post = async (route, input = {}) => {
      const response = await fetch(endpoint + route, { method: 'POST', body: JSON.stringify(input),
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + testAccess }, signal: AbortSignal.timeout(5000) });
      return response.json();
    };
    const { session } = await post('/session');
    const call = (route, input) => post(route, { ...input, session });
    async function finish(input) {
      const start = await call('/start', input);
      assert(start.id, start.error);
      let sawStreaming = false;
      for (let step = 0; step < 60; step++) {
        const state = await call('/poll', { id: start.id, cursor: 0 });
        if (state.state === 'error') throw new Error(state.error);
        if (state.state === 'running' && state.chunks.length) sawStreaming = true;
        if (state.state === 'done') return { ...state, id: start.id, sawStreaming };
        await new Promise(resolve => setTimeout(resolve, 15));
      }
      throw new Error('FIXTURE_TIMEOUT');
    }

    const reply = await finish({ kind: 'chat', sourceId: consult.sourceIntelId, question: '请按公开事件梳理跟进方向' });
    assert(reply.sawStreaming);
    const depth = await finish({ kind: 'chat', mode: 'deep', leadId: quote._id,
      sourceId: quote.sourceIntelId, question: '这条待核建议可如何理解？' });
    assert(depth.answer.includes('离线合成联调'));
    assert.equal((await call('/start', { kind: 'lead', sourceId: flash.sourceIntelId, priorId: reply.id })).error, 'CONTEXT_EXPIRED');
    for (const [lead, priorId] of [[flash, undefined], [consult, reply.id]]) {
      const result = await finish({ kind: 'lead', sourceId: lead.sourceIntelId, priorId });
      assert(result.lead, 'The anchored fixture must produce a candidate');
      assert.equal(result.lead.sourceIntelId, lead.sourceIntelId);
      const initial = await call('/confirm', { id: result.id });
      assert.equal(initial.lead?._id, result.lead._id);
      assert.equal((await call('/confirm', { id: result.id })).lead?._id, result.lead._id);
      assert.equal((await call('/start', { kind: 'lead', sourceId: lead.sourceIntelId })).error, 'DUPLICATE_OPPORTUNITY');
      const adopted = await call('/business', { operation: 'adoptLead', input: { id: result.lead._id },
        command: 'demo03-adopt-' + result.lead._id });
      assert.equal(adopted.result?.outcome, 'ADOPTED');
      candidates.push(result.lead._id);
    }
    assert(observed.depth && observed.reference && observed.fromReply);
    assert(observed.formalAssessments.every(item => item.matches > 0 && item.groups > 0));
    business.test.close();
    const persisted = openBusiness(file, fixture);
    assert.equal(persisted.dispatch({ operation: 'listTodos' }, session).length, candidates.length);
    persisted.close();
    console.log(JSON.stringify({ syntheticFixture: true, isolatedDatabase: path.relative(dataPath, file),
      incrementalBeforeTerminal: true, depth: observed.depth, leadReference: observed.reference,
      consultationContext: observed.fromReply, formalAssessments: observed.formalAssessments,
      confirmed: candidates.length, adoptedAfterReopen: candidates.length, providerOutbound: 0 }));
  } finally {
    server.close();
    server.closeAllConnections();
    business.owner.close();
  }
}

verify().catch(error => {
  console.error('CVM_AGENT_FIXTURE_FAILED', error.code || error.name,
    error.stack?.split('\n').find(line => /verify-agent\.cjs:\d+/.test(line))?.trim() || '');
  if (/^[A-Z_]+$/.test(error.message)) console.error(error.message);
  process.exitCode = 1;
});
