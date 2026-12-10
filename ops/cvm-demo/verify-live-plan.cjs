'use strict';

const assert = require('node:assert/strict');
const { openHistory } = require('../../scripts/agent/cvm-business.cjs');
const { createWorkflow } = require('../../scripts/agent/workflow.cjs');
const { openKnowledge, dataPath } = require('../../scripts/agent/cvm-demo.cjs');
const { standardAcceptanceProvider, scopedLeadProvider } = require('../../scripts/agent/provider.cjs');
const { acceptanceConfig, readPlan, getSteps, verifyBody, signalFor, approvedScope } = require('../../scripts/agent/cvm-live.cjs');

async function verify() {
  const settings = acceptanceConfig();
  const plan = readPlan(settings);
  const cases = plan.cases;
  const history = openHistory(dataPath + '/history', process.env.DEEPBLUE_HISTORY_SHA256);
  const { dataset, official, legacy } = history.data;
  const pack = openKnowledge();
  let grant;
  const seen = [];
  const workflow = createWorkflow({ openPack: () => pack, dataset, digest: history.digest, scope: approvedScope(cases),
    async *generate(input) {
      const step = grant.step;
      const request = (_, options) => {
        verifyBody(step, grant, options.body);
        seen.push({ step: step.n, bodyBytes: Buffer.byteLength(options.body), reserveUnits: step.reserve });
        const text = step.kind === 'chat' ? '合成验收段落，不发送模型请求。' : 'null';
        const records = [{ choices: [{ delta: { content: text } }] }, { choices: [{ finish_reason: 'stop' }],
          usage: { prompt_tokens: 50, completion_tokens: 20 } }];
        return Promise.resolve(new Response(records.map(record => 'data: ' + JSON.stringify(record) + '\n\n').join('') +
          'data: [DONE]\n\n', { status: 200 }));
      };
      const options = { key: 'sk-offline-fixture-only-0000', host: 'llm-fixture.cn-beijing.maas.aliyuncs.com', request };
      yield* (step.kind === 'chat' ? standardAcceptanceProvider(options) : scopedLeadProvider(options))(input);
    } });
  for (const step of getSteps(plan, settings.manifest)) {
    const sourceId = step.item.intel.id;
    if (step.kind === 'lead') assert(![...official.leads, ...legacy.leads].some(row => row.sourceIntelId === sourceId));
    const previous = step.prior ? { question: '前轮合成问题', answer: '仅测真实授权边界。'.repeat(45) } : null;
    grant = { step, prior: previous, signals: signalFor(step.item) };
    await workflow.run({ kind: step.kind, mode: step.mode, sourceId, question: step.question,
      prior: previous, rejected: new Set(), signal: new AbortController().signal });
  }
  assert.equal(seen.length, 4);
  console.log(JSON.stringify({ verified: seen, inputLimit: 7000, modelCalls: 0 }));
}
verify().catch(e => {
  console.error('LIVE_PLAN_PREFLIGHT_FAILED', e.code || (/^[A-Z_]+$/.test(e.message) ? e.message : e.name),
    e.stack?.split('\n').find(line => /verify-live-plan\.cjs:\d+/.test(line))?.trim() || '');
  process.exitCode = 1;
});
