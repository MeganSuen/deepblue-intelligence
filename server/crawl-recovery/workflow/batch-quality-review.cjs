"use strict";
const { requireRule, WorkflowError } = require('./failure-contract.cjs');
const { frozenCopy } = require('./model-port.cjs');
const reviewedProofs = new WeakSet();
const isReviewed = entry => reviewedProofs.has(entry);
const BATCH_MAX_SIZE = 40;
async function batchQualityReview(entries, call) {
  const decisions = new Map();
  for (let offset = 0; offset < entries.length; offset += BATCH_MAX_SIZE) {
    const batch = entries.slice(offset, offset + BATCH_MAX_SIZE);
    let result;
    try {
      result = await call('batchQualityReview', { entries: batch.map((entry, index) => ({ index, id: entry.id,
        title: entry.card.title, summary: entry.card.summary, detail: entry.card.detail,
        categoryL1: entry.categoryL1, importance: entry.card.importance, bochaCategory: entry.article.bochaCategory,
        sasacHits: entry.tags.sasacHits })),
        contract: { decisions: ['keep','drop','soft-drop'], completeIndexCoverage: true, numericScore: false } }, batch.map(x => x.id));
      if (typeof result === 'string') result = JSON.parse(result);
      requireRule(Array.isArray(result) && result.length === batch.length, 'BATCH_INDEX_COVERAGE');
      const seen = new Set();
      for (const decision of result) {
        requireRule(decision && Object.keys(decision).every(k => ['index','decision','reason'].includes(k)) &&
          Number.isInteger(decision.index) && decision.index >= 0 && decision.index < batch.length && !seen.has(decision.index) &&
          ['keep','drop','soft-drop'].includes(decision.decision) && typeof decision.reason === 'string' && decision.reason.trim(), 'BATCH_DECISION_INVALID');
        seen.add(decision.index); decisions.set(offset + decision.index, decision.decision);
      }
    } catch (error) {
      if (error instanceof WorkflowError && error.state === 'BUDGET_EXCEEDED') throw error;
      throw new WorkflowError('QUALITY_REVIEW_ERROR', 'BATCH_REVIEW_FAILED');
    }
  }
  const outcomes = entries.map((entry, index) => {
    const action = decisions.get(index);
    const theme = entry.article.bochaCategory === 'theme';
    return { ...entry, card: { ...entry.card, importance: action === 'soft-drop' && !theme ? 'normal' : entry.card.importance },
      quality: { reviewed: true, action, kept: action !== 'drop', softDropped: action === 'soft-drop' && !theme, quotaDemoted: false } };
  });
  const survived = outcomes.filter(x => x.quality.kept);
  if (survived.length >= 10) {
    const buckets = Object.fromEntries(['政策','同业','行业'].map(cat => [cat, survived.filter(x => x.categoryL1 === cat && x.card.importance === 'important' && x.article.bochaCategory !== 'theme')]));
    const total = Object.values(buckets).reduce((n, values) => n + values.length, 0);
    const policy = Math.round(total * 0.3), peer = Math.round(total * 0.4);
    const quota = { 政策: policy, 同业: peer, 行业: total - policy - peer };
    for (const [category, entries] of Object.entries(buckets)) {
      const excess = entries.length - quota[category];
      const ranked = entries.map((entry, index) => ({ entry, index, hits: entry.tags.sasacHits.length }))
        .sort((a,b) => a.hits - b.hits || b.index - a.index);
      for (const { entry } of ranked.slice(0, Math.max(0, excess))) {
        entry.card.importance = 'normal'; entry.quality.softDropped = true; entry.quality.quotaDemoted = true;
      }
    }
  }
  const sealed = frozenCopy(outcomes);
  sealed.forEach(entry => reviewedProofs.add(entry));
  return sealed;
}
module.exports = { BATCH_MAX_SIZE, batchQualityReview, isReviewed };
