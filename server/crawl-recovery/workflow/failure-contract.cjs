"use strict";
const STATES = Object.freeze([
  'REJECTED_BY_RULE', 'MODEL_ERROR', 'SECONDARY_ERROR', 'CONTENT_ERROR',
  'QUALITY_REVIEW_ERROR', 'NEEDS_REVIEW', 'BUDGET_EXCEEDED', 'READY_FOR_STORAGE'
]);
class WorkflowError extends Error {
  constructor(state, code) {
    super(code); this.name = 'WorkflowError'; this.state = state; this.code = code;
  }
}
function failure(state, code, stage) {
  if (!STATES.includes(state) || state === 'READY_FOR_STORAGE') throw new Error('FAILURE_STATE_INVALID');
  return { state, code, stage, storagePlan: null, mergePlan: null, eventChainPlan: null };
}
function errorAt(error, stage, fallback = 'MODEL_ERROR') {
  return failure(error instanceof WorkflowError ? error.state : fallback,
    error instanceof WorkflowError ? error.code : `${stage.toUpperCase()}_FAILED`, stage);
}
function requireRule(condition, code, state = 'NEEDS_REVIEW') {
  if (!condition) throw new WorkflowError(state, code);
}
module.exports = { STATES, WorkflowError, failure, errorAt, requireRule };
