"use strict";
const { WorkflowError, requireRule } = require('./failure-contract.cjs');
const SEMANTIC_METHODS = Object.freeze([
  'evaluateSource', 'evaluateStage1', 'evaluatePolicyStage2', 'evaluatePeerStage2',
  'evaluateIndustryStage2', 'secondaryCheck', 'generatePolicyCard', 'generatePeerCard',
  'generateIndustryCard', 'backfillAnalysis', 'generateTags', 'batchQualityReview'
]);
// Per candidate: source, classification, one Stage2, secondary, one content,
// optional analysis backfill, tags, participation in one batch review. No retries.
const POTENTIAL_CALLS = 8;
class WorkflowBudget {
  constructor({ maxStageCalls = {}, maxRunCalls = 1000 } = {}) {
    requireRule(Number.isSafeInteger(maxRunCalls) && maxRunCalls >= 0, 'BUDGET_CONFIG_INVALID');
    requireRule(maxStageCalls && typeof maxStageCalls === 'object' && !Array.isArray(maxStageCalls), 'BUDGET_CONFIG_INVALID');
    for (const [key, value] of Object.entries(maxStageCalls)) {
      requireRule(SEMANTIC_METHODS.includes(key) && Number.isSafeInteger(value) && value >= 0, 'BUDGET_CONFIG_INVALID');
    }
    this.limits = { ...maxStageCalls }; this.maxRunCalls = maxRunCalls;
    this.total = 0; this.stageCounts = {}; this.candidates = new Map();
  }
  register(id) {
    requireRule(typeof id === 'string' && id.length > 0 && !this.candidates.has(id), 'CANDIDATE_ID_INVALID');
    this.candidates.set(id, { actualSemanticCalls: 0, stageWiseCallCount: {} });
  }
  consume(stage, ids) {
    requireRule(SEMANTIC_METHODS.includes(stage) && ids.length > 0 && new Set(ids).size === ids.length && ids.every(id => this.candidates.has(id)), 'BUDGET_STAGE_INVALID');
    const count = this.stageCounts[stage] || 0;
    if (this.total >= this.maxRunCalls || count >= (this.limits[stage] ?? this.maxRunCalls)) {
      throw new WorkflowError('BUDGET_EXCEEDED', 'SEMANTIC_BUDGET_EXCEEDED');
    }
    this.total++; this.stageCounts[stage] = count + 1;
    for (const id of ids) {
      const candidate = this.candidates.get(id);
      candidate.actualSemanticCalls++;
      candidate.stageWiseCallCount[stage] = (candidate.stageWiseCallCount[stage] || 0) + 1;
    }
  }
  snapshot() {
    return {
      potentialModelCalls: this.candidates.size * POTENTIAL_CALLS,
      actualSemanticCalls: this.total,
      stageWiseCallCount: { ...this.stageCounts },
      // A shared batch invocation is charged once to the run; each member records participation.
      perCandidate: Object.fromEntries([...this.candidates].map(([id, value]) => [id, {
        potentialModelCalls: POTENTIAL_CALLS,
        actualSemanticCalls: value.actualSemanticCalls,
        skippedCalls: POTENTIAL_CALLS - value.actualSemanticCalls,
        stageWiseCallCount: { ...value.stageWiseCallCount }
      }]))
    };
  }
}
module.exports = { SEMANTIC_METHODS, POTENTIAL_CALLS, WorkflowBudget };
