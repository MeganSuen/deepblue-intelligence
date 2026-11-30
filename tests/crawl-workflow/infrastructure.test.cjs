"use strict";
const test = require('node:test');
const assert = require('node:assert/strict');
const guard = require('./hard-guard.cjs');
const { WorkflowBudget, POTENTIAL_CALLS } = require('../../server/crawl-recovery/workflow/budget.cjs');
const { DENY_MODEL_PORT, semanticCaller } = require('../../server/crawl-recovery/workflow/model-port.cjs');
const { failure, errorAt } = require('../../server/crawl-recovery/workflow/failure-contract.cjs');
const { titleGuard } = require('../../server/crawl-recovery/workflow/title-guard.cjs');
const { analysisGuard } = require('../../server/crawl-recovery/workflow/analysis-guard.cjs');
const { stage1 } = require('../../server/crawl-recovery/workflow/stage1.cjs');
const { secondaryCheck } = require('../../server/crawl-recovery/workflow/secondary-check.cjs');
test.describe('infrastructure',()=>{
let attempts;
test.beforeEach(() => { attempts = guard.snapshot(); });
test.afterEach(() => { assert.equal(guard.snapshot(), attempts, 'external capability attempt, even if caught'); });
function budget(options) { const b = new WorkflowBudget(options); b.register('SYNTHETIC_A'); return b; }
const context = { id: 'SYNTHETIC_A', article: { title: '合成事件', content: '完全合成正文' }, sources: [], dictionaryContext: {}, extracted: { relevant: true } };
test('default ports deny and error output never contains provider body', async () => {
  const b = budget();
  await assert.rejects(semanticCaller(DENY_MODEL_PORT, b)('evaluateStage1', {}, [context.id]), /SEMANTIC_PORT_DENIED/);
  assert.equal(b.snapshot().actualSemanticCalls, 1);
  assert.equal(JSON.stringify(errorAt(new Error('synthetic-private-response'), 'stage1')).includes('synthetic-private-response'), false);
});
test('budget includes attempted failed calls and stops before over-budget provider entry', async () => {
  let calls = 0;
  const b = budget({ maxRunCalls: 1 });
  const call = semanticCaller({ evaluateStage1() { calls++; throw Error('fixture failure'); } }, b);
  await assert.rejects(call('evaluateStage1', {}, [context.id]));
  await assert.rejects(call('evaluateStage1', {}, [context.id]), /BUDGET/);
  assert.equal(calls, 1);
  assert.equal(b.snapshot().perCandidate[context.id].skippedCalls, POTENTIAL_CALLS - 1);
});
test('stage-specific limit and malformed budgets fail closed', async () => {
  const b = budget({ maxStageCalls: { generateTags: 0 } });
  assert.throws(() => b.consume('generateTags', [context.id]), /BUDGET/);
  assert.equal(b.total, 0);
  for (const opt of [{ maxRunCalls: -1 }, { maxRunCalls: Infinity }, { maxStageCalls: { unknown: 1 } }]) assert.throws(() => new WorkflowBudget(opt));
});
test('shared batch is charged once per run and records each participating candidate', () => {
  const b = budget(); b.register('SYNTHETIC_B');
  b.consume('batchQualityReview', [context.id, 'SYNTHETIC_B']);
  const s = b.snapshot();
  assert.equal(s.actualSemanticCalls, 1);
  assert.equal(s.perCandidate.SYNTHETIC_B.actualSemanticCalls, 1);
  assert.equal(s.perCandidate.SYNTHETIC_A.stageWiseCallCount.batchQualityReview, 1);
});
test('injected semantic port cannot mutate caller input or retain mutable result aliases', async () => {
  const input = { nested: { value: 1 } }; const output = { categoryL1: '政策' };
  const call = semanticCaller({ evaluateStage1(payload) { assert.throws(() => { payload.nested.value = 2; }); return output; } }, budget());
  const answer = await call('evaluateStage1', input, [context.id]);
  output.categoryL1 = '行业'; assert.equal(answer.categoryL1, '政策'); assert.equal(input.nested.value, 1);
});
test('Stage1 accepts only historical categories, no F1 relevance alias or fallback category', async () => {
  for (const categoryL1 of ['政策', '同业', '行业']) assert.deepEqual(await stage1(context, async () => ({ categoryL1 })), { categoryL1 });
  for (const response of [{}, { categoryL1: 'other' }, { categoryL1: '行业', relevant: true }, '{bad']) await assert.rejects(stage1(context, async () => response));
  await assert.rejects(stage1(context, async () => ({ outcome: 'REJECT' })), /STAGE1_REJECTED/);
});
test('secondary rejection and provider/parse errors are closed, never relevant by default', async () => {
  assert.deepEqual(await secondaryCheck(context, async () => ({ relevant: true, reason: 'synthetic accepted' })), { relevant: true });
  await assert.rejects(secondaryCheck(context, async () => ({ relevant: false, reason: 'synthetic rejected' })), /SECONDARY_REJECTED/);
  for (const response of [{}, { relevant: 'true' }, '{bad']) await assert.rejects(secondaryCheck(context, async () => response), /SECONDARY_RESPONSE_FAILED/);
  await assert.rejects(secondaryCheck(context, async () => { throw Error('private fixture'); }), /SECONDARY_RESPONSE_FAILED/);
});
test('title guard catches length/copy/empty, preserves a rewrite and whole Unicode code points', () => {
  const original = '原始标题包含足够多的文字用于防止标题复制测试';
  assert.equal(titleGuard({ title: '合成技术开始试产', summary: '合成事实摘要' }, original).title, '合成技术开始试产');
  assert.equal(titleGuard({ title: original, summary: '另一项合成事件进入试产阶段' }, original).titleGuardAction, 'COPY_REPLACED');
  const unicode = titleGuard({ title: '长'.repeat(26), summary: '🧪'.repeat(30) }, original);
  assert.equal([...unicode.title].length, 25); assert(!unicode.title.includes('\uFFFD'));
  assert.throws(() => titleGuard({ title: '', summary: '摘要' }, original));
  assert.throws(() => titleGuard({ title: original, summary: original }, original));
});
test('analysis already present costs zero; missing triggers exactly once; duplicate/error cannot pass', async () => {
  let calls = 0;
  const call = async () => { calls++; return { analysis: '合成分析：试产进展可能缩短验证周期。' }; };
  const present = { detail: '## 事实\n合成事实\n\n## AI 分析\n合成分析段。' };
  assert.equal((await analysisGuard(present, context, call)).analysisBackfilled, false);
  assert.equal(calls, 0);
  const fixed = await analysisGuard({ detail: '## 事实\n合成事实' }, context, call);
  assert.equal(fixed.analysisBackfilled, true); assert.equal(calls, 1);
  await analysisGuard(fixed, context, call); assert.equal(calls, 1);
  await assert.rejects(analysisGuard({ detail: present.detail + '\n## AI 分析\n重复' }, context, call), /DUPLICATE/);
  await assert.rejects(analysisGuard({ detail: '合成事实' }, context, async () => ({ analysis: '' })));
  await assert.rejects(analysisGuard({ detail: '合成事实' }, context, async () => ({ analysis: '## AI 分析\n嵌套重复' })));
  await assert.rejects(analysisGuard({ detail: '合成事实' }, context, async () => { throw Error('fixture failure'); }));
});
test('failure states never contain any business plan', () => {
  for (const state of ['REJECTED_BY_RULE','MODEL_ERROR','SECONDARY_ERROR','CONTENT_ERROR','QUALITY_REVIEW_ERROR','NEEDS_REVIEW','BUDGET_EXCEEDED']) {
    const result = failure(state, 'SYNTHETIC_FAILURE', 'stage');
    assert.equal(result.storagePlan, null); assert.equal(result.mergePlan, null);
  }
  assert.throws(() => failure('READY_FOR_STORAGE', 'invalid', 'stage'));
});

});
