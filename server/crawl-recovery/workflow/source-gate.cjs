"use strict";
const { parse, boolean, text } = require('./contracts.cjs');
const { requireRule, WorkflowError } = require('./failure-contract.cjs');
function sourcePrefilter(article, dictionary) {
  requireRule(article.title.length >= 8 && article.content.trim() && dictionary.prefilter(article), 'SOURCE_PREFILTER_REJECTED', 'REJECTED_BY_RULE');
}
async function sourceGate(context, call, dictionary, cache) {
  const host = new URL(context.article.url).hostname.replace(/^www\./, '');
  if (dictionary.trusted(context.article.url)) return { action: 'TRUSTED_BYPASS' };
  if (cache.has(host)) {
    const previous = cache.get(host);
    if (previous.error) throw new WorkflowError('MODEL_ERROR', 'SOURCE_GATE_FAILED');
    if (!previous.reliable) throw new WorkflowError('REJECTED_BY_RULE', 'SOURCE_REJECTED');
    return { action: 'HOST_CACHE' };
  }
  try {
    const result = parse(await call('evaluateSource', { id: context.id, host, sourceName: context.article.sourceName,
      title: context.article.title, criteria: ['geographic scope','credible serious source','technology-finance domain'] }, [context.id]));
    boolean(result.reliable, 'SOURCE_RELIABLE_INVALID'); text(result.reason, 'SOURCE_REASON_INVALID');
    cache.set(host, { reliable: result.reliable });
    if (!result.reliable) throw new WorkflowError('REJECTED_BY_RULE', 'SOURCE_REJECTED');
    return { action: 'SEMANTIC_APPROVED' };
  } catch (error) {
    if (error instanceof WorkflowError && ['REJECTED_BY_RULE','BUDGET_EXCEEDED'].includes(error.state)) throw error;
    cache.set(host, { error: true }); throw new WorkflowError('MODEL_ERROR', 'SOURCE_GATE_FAILED');
  }
}
module.exports = { sourcePrefilter, sourceGate };
