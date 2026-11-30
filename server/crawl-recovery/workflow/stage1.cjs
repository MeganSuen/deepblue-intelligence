"use strict";
const { parse, category } = require('./contracts.cjs');
const { requireRule, WorkflowError } = require('./failure-contract.cjs');
async function stage1(context, call) {
  const result = parse(await call('evaluateStage1', {
    id: context.id, title: context.article.title, content: context.article.content,
    sources: context.sources, dictionaryContext: context.dictionaryContext
  }, [context.id]));
  // Frozen Stage1 is classification only. Rejection is a documented safe extension
  // of the port, not a historical `relevant=true` default.
  if (result.outcome === 'REJECT') throw new WorkflowError('REJECTED_BY_RULE', 'STAGE1_REJECTED');
  requireRule(result.outcome === undefined || result.outcome === 'CLASSIFIED', 'STAGE1_OUTCOME_INVALID');
  requireRule(result.relevant === undefined, 'STAGE1_RELEVANCE_ALIAS_FORBIDDEN');
  return { categoryL1: category(result.categoryL1) };
}
module.exports = { stage1 };
