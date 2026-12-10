"use strict";
const { normalizedArticle } = require('./contracts.cjs');
const { WorkflowBudget } = require('./budget.cjs');
const { semanticCaller } = require('./model-port.cjs');
const { failure, errorAt, requireRule } = require('./failure-contract.cjs');
const { DENY_DICTIONARY } = require('../dictionary/interface.cjs');
const { sourcePrefilter, sourceGate } = require('./source-gate.cjs');
const { stage1 } = require('./stage1.cjs');
const { policyStage2 } = require('./stage2-policy.cjs');
const { peerStage2 } = require('./stage2-peer.cjs');
const { industryStage2 } = require('./stage2-industry.cjs');
const { overrideToFalse } = require('./override.cjs');
const { secondaryCheck } = require('./secondary-check.cjs');
const { policyContent } = require('./content-policy.cjs');
const { peerContent } = require('./content-peer.cjs');
const { industryContent } = require('./content-industry.cjs');
const { titleGuard } = require('./title-guard.cjs');
const { analysisGuard } = require('./analysis-guard.cjs');
const { tagging } = require('./tagging.cjs');
const { batchQualityReview } = require('./batch-quality-review.cjs');
const { groupTitles, l1, l2, dedupe } = require('./dedupe.cjs');
const { mergePlan } = require('./merge-plan.cjs');
const { eventChainPlan } = require('./event-chain.cjs');
const { storagePlan } = require('./storage-plan.cjs');
const STAGE2 = Object.freeze({ 政策: policyStage2, 同业: peerStage2, 行业: industryStage2 });
const CONTENT = Object.freeze({ 政策: policyContent, 同业: peerContent, 行业: industryContent });
const DENY_DATABASE_PORT = Object.freeze({ readSnapshot() { throw Error('DATABASE_PORT_DENIED'); } });
function runLegacyWorkflowOffline(input, fakePorts = {}) {
  return planLegacyWorkflow(input, fakePorts, 'SYNTHETIC');
}

// Planning only. The caller supplies custody-specific sources, semantic calls and storage.
async function planLegacyWorkflow(input, ports, dataClass) {
  requireRule(['SYNTHETIC', 'PRODUCTION'].includes(dataClass), 'DATABASE_SNAPSHOT_INVALID');
  requireRule(input && Array.isArray(input.articles) && Number.isFinite(input.now), 'RUN_INPUT_INVALID');
  requireRule(typeof input.crawlRunId === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(input.crawlRunId), 'CRAWL_RUN_ID_INVALID');
  requireRule(input.analysisLimit === undefined || (Number.isSafeInteger(input.analysisLimit) && input.analysisLimit > 0), 'ANALYSIS_LIMIT_INVALID');
  const articles = input.articles.map(normalizedArticle);
  const budget = new WorkflowBudget(input.budget);
  for (const article of articles) budget.register(article.id);
  const dictionary = ports.dictionary || DENY_DICTIONARY;
  const call = semanticCaller(ports.model, budget);
  const results = new Map(), logs = [], cache = new Map(), merges = [];
  let rows, groupCount = 0, analyzedGroups = 0;
  function record(id, stage, state = 'ENTERED', code = '') {
    logs.push({ crawlRunId: input.crawlRunId, candidateId: id, stage, state, code });
  }
  function fail(context, error, stage, fallback) {
    const result = errorAt(error, stage, fallback);
    results.set(context.id, { id: context.id, ...result }); record(context.id,stage,result.state,result.code);
  }
  async function validateSource(context) {
    record(context.id,'source_ai_gate');
    const gate = await sourceGate(context,call,dictionary,cache);
    record(context.id,'source_ai_gate',gate.action);
  }
  function merge(context, target, level, stage) {
    const plan = mergePlan(target, context.sources, level, dictionary);
    results.set(context.id, { id: context.id, state: 'NEEDS_REVIEW', code: 'DUPLICATE_MERGE_PLANNED', stage,
      mergePlan: plan, storagePlan: null, eventChainPlan: null });
    merges.push(plan);
    Object.assign(target, plan.patch); // Run-local snapshot only; later merges see prior proposed sources.
    record(context.id,stage,'NEEDS_REVIEW','DUPLICATE_MERGE_PLANNED');
  }
  try {
    const snapshot = await (ports.database || DENY_DATABASE_PORT).readSnapshot();
    requireRule(snapshot?.dataClass === dataClass && Array.isArray(snapshot.rows), 'OFFLINE_DATABASE_SNAPSHOT_REQUIRED');
    rows = structuredClone(snapshot.rows);
    if (ports.historicalReference) {
      const reference = await ports.historicalReference.readSnapshot();
      requireRule(reference?.dataClass === 'HISTORICAL' && Array.isArray(reference.rows), 'HISTORICAL_REFERENCE_REQUIRED');
      rows.push(...structuredClone(reference.rows));
    }
    requireRule(rows.every(row => row && typeof row._id === 'string' && Array.isArray(row.sources)), 'DATABASE_SNAPSHOT_INVALID');
  } catch (error) {
    for (const article of articles) fail(article,error,'database_snapshot','NEEDS_REVIEW');
    return finish();
  }
  const staged = [];
  const seen = new Set();
  for (const article of articles) {
    const context = { id: article.id, article, sources: [{ name: article.sourceName, id: article.sourceId }] };
    let stage = 'candidate'; record(context.id,stage);
    try {
      stage = 'source_prefilter'; record(context.id,stage); sourcePrefilter(article,dictionary);
      if (article.bochaCategory) {
        stage = 'source_ai_gate'; await validateSource(context);
      }
      stage = 'url_pre_dedupe'; record(context.id,stage);
      const titleSource = JSON.stringify([article.title, article.sourceName]);
      requireRule(!seen.has(titleSource), 'SAME_TITLE_AND_SOURCE', 'REJECTED_BY_RULE');
      seen.add(titleSource);
      requireRule(!rows.some(row => row.dataClass === dataClass && row.rejected && row.originalUrl === article.url),
        'PREVIOUSLY_WITHHELD_URL', 'REJECTED_BY_RULE');
      const existing = l1(rows,article.url);
      if (existing) { merge(context,existing,'L1',stage); continue; }
      const pending = staged.find(x => x.article.url === article.url);
      if (pending) {
        pending.sources.push(...context.sources);
        results.set(context.id,{ id:context.id,...failure('NEEDS_REVIEW','SAME_BATCH_URL_GROUPED',stage), groupedInto:pending.id });
        continue;
      }
      staged.push(context);
    } catch (error) { fail(context,error,stage,'MODEL_ERROR'); }
  }
  const ready = [];
  const groups = groupTitles(staged);
  groupCount = groups.length;
  for (const group of groups) {
    const context = group[0];
    context.sources = group.flatMap(x=>x.sources);
    record(context.id,'same_batch_title_grouping');
    for (const member of group.slice(1)) {
      results.set(member.id,{ id:member.id,...failure('NEEDS_REVIEW','SAME_BATCH_TITLE_GROUPED','same_batch_title_grouping'),groupedInto:context.id });
      record(member.id,'same_batch_title_grouping','NEEDS_REVIEW','SAME_BATCH_TITLE_GROUPED');
    }
    if (analyzedGroups >= (input.analysisLimit ?? Infinity)) {
      const stage = 'analysis_limit';
      results.set(context.id,{ id:context.id,...failure('NEEDS_REVIEW','ANALYSIS_LIMIT_SKIPPED',stage) });
      record(context.id,stage,'NEEDS_REVIEW','ANALYSIS_LIMIT_SKIPPED');
      continue;
    }
    analyzedGroups++;
    let stage = 'source_ai_gate';
    try {
      if (!context.article.bochaCategory) await validateSource(context);
      stage = 'blacklist';
      record(context.id,stage); requireRule(!dictionary.blacklist(context.article),'BLACKLIST_REJECTED','REJECTED_BY_RULE');
      stage = 'dictionary_hits'; record(context.id,stage); context.dictionaryContext = dictionary.context(context.article);
      stage = 'stage1'; record(context.id,stage); Object.assign(context,await stage1(context,call));
      stage = 'stage2'; record(context.id,stage); context.extracted = await STAGE2[context.categoryL1](context,call,dictionary);
      stage = 'override'; record(context.id,stage);
      const override = overrideToFalse(context.extracted,context.article,dictionary);
      requireRule(override.relevant,`OVERRIDE_${override.reason}`,'REJECTED_BY_RULE');
      stage = 'secondary_check'; record(context.id,stage); await secondaryCheck(context,call);
      stage = 'title_pre_dedupe'; record(context.id,stage);
      const existing = l2(rows,{ ...context.extracted,title:context.article.title },input.now);
      if (existing) { merge(context,existing,'L2',stage); continue; }
      stage = 'content'; record(context.id,stage); context.card = await CONTENT[context.categoryL1](context,call);
      stage = 'title_guard'; record(context.id,stage); context.card = titleGuard(context.card,context.article.title);
      stage = 'analysis_guard'; record(context.id,stage); context.card = await analysisGuard(context.card,context,call);
      stage = 'tagging'; record(context.id,stage); context.tags = await tagging(context,call,dictionary);
      ready.push(context);
    } catch (error) { fail(context,error,stage, ['content','title_guard','analysis_guard','tagging'].includes(stage) ? 'CONTENT_ERROR' : 'MODEL_ERROR'); }
  }
  let reviewed = [];
  try {
    for (const context of ready) record(context.id,'batch_quality_review');
    reviewed = await batchQualityReview(ready,call);
  } catch (error) { for (const context of ready) fail(context,error,'batch_quality_review','QUALITY_REVIEW_ERROR'); }
  const runOverBudget = [...results.values()].some(x=>x.state === 'BUDGET_EXCEEDED');
  for (const context of reviewed) {
    if (runOverBudget) {
      results.set(context.id,{ id:context.id,...failure('BUDGET_EXCEEDED','RUN_BUDGET_EXCEEDED','budget') }); continue;
    }
    if (!context.quality.kept) {
      results.set(context.id,{ id:context.id,...failure('REJECTED_BY_RULE','QUALITY_REJECTED','batch_quality_review') });
      record(context.id,'batch_quality_review','REJECTED_BY_RULE','QUALITY_REJECTED'); continue;
    }
    let stage = 'post_dedupe';
    try {
      record(context.id,stage);
      const card = { ...context.extracted,...context.card,...context.tags,originalUrl:context.article.url };
      const duplicate = dedupe(rows,card,input.now);
      if (duplicate) { merge(context,duplicate.target,duplicate.level,stage); continue; }
      stage = 'event_chain'; record(context.id,stage);
      const chain = eventChainPlan(card,rows,input.now,input.crawlRunId,context.id);
      stage = 'storage_plan'; record(context.id,stage);
      const plan = storagePlan(context,'READY_FOR_STORAGE',input.crawlRunId,chain,dictionary);
      results.set(context.id,{ id:context.id,state:'READY_FOR_STORAGE',code:'QUALITY_ACCEPTED',stage,storagePlan:plan,mergePlan:null,eventChainPlan:chain });
      // Only a local planned row, never a business insert. Allows intra-run final dedupe.
      rows.push({ ...structuredClone(plan.document),_id:`planned-${context.id}`,createdAt:new Date(input.now).toISOString() });
      record(context.id,stage,'READY_FOR_STORAGE','QUALITY_ACCEPTED');
    } catch (error) { fail(context,error,stage,'NEEDS_REVIEW'); }
  }
  return finish();
  function finish() {
    return { mode:'OFFLINE_ONLY',crawlRunId:input.crawlRunId,groupCount,analyzedGroups,merges,results:articles.map(x=>results.get(x.id)),
      budget:budget.snapshot(),logs,capabilityPolicy:{ realProviderCalls:'DENY',sourceFetches:'DENY',businessWrites:'DENY' },
      sideEffectEvidence:'No transport/write implementation; verify with the mandatory hard-guard test runner.' };
  }
}
module.exports = { runLegacyWorkflowOffline, planLegacyWorkflow, DENY_DATABASE_PORT };
