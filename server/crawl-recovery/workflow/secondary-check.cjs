"use strict";
const { parse, boolean, text } = require('./contracts.cjs');
const { requireRule, WorkflowError } = require('./failure-contract.cjs');
async function secondaryCheck(context, call) {
  requireRule(context.extracted.relevant === true, 'SECONDARY_PRECONDITION');
  let response;
  try {
    response = parse(await call('secondaryCheck', {
      id: context.id, article: context.article, categoryL1: context.categoryL1,
      extracted: context.extracted, dictionaryContext: context.dictionaryContext
    }, [context.id]));
    boolean(response.relevant, 'SECONDARY_RELEVANT_INVALID');
    text(response.reason, 'SECONDARY_REASON_INVALID');
  } catch (error) {
    if (error instanceof WorkflowError && error.state === 'BUDGET_EXCEEDED') throw error;
    throw new WorkflowError('SECONDARY_ERROR', 'SECONDARY_RESPONSE_FAILED');
  }
  if (!response.relevant) throw new WorkflowError('REJECTED_BY_RULE', 'SECONDARY_REJECTED');
  return { relevant: true };
}
module.exports = { secondaryCheck };
