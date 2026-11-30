"use strict";
const { SEMANTIC_METHODS } = require('./budget.cjs');
const { WorkflowError, requireRule } = require('./failure-contract.cjs');
const deny = () => { throw new WorkflowError('MODEL_ERROR', 'SEMANTIC_PORT_DENIED'); };
const DENY_MODEL_PORT = Object.freeze(Object.fromEntries(SEMANTIC_METHODS.map(key => [key, deny])));
function frozenCopy(value) {
  const copy = structuredClone(value);
  function freeze(node) {
    if (node && typeof node === 'object') { Object.values(node).forEach(freeze); Object.freeze(node); }
    return node;
  }
  return freeze(copy);
}
function semanticCaller(port = DENY_MODEL_PORT, budget) {
  return async (method, payload, ids) => {
    requireRule(SEMANTIC_METHODS.includes(method), 'SEMANTIC_METHOD_INVALID');
    budget.consume(method, ids);
    const fn = port[method];
    if (typeof fn !== 'function') return deny();
    // Raw source/model text never goes to logging, and cannot mutate orchestration state.
    const result = await fn.call(port, frozenCopy(payload));
    return structuredClone(result);
  };
}
module.exports = { DENY_MODEL_PORT, semanticCaller, frozenCopy };
