"use strict";
const { parse, text, object } = require('./contracts.cjs');
const { requireRule } = require('./failure-contract.cjs');
const { analysisSections } = require('./analysis-guard.cjs');
const length = value => [...value.replace(/\s/g, '')].length;
function validateContent(value, context, contract) {
  const card = parse(value);
  for (const key of ['title','summary','detail']) text(card[key], `CONTENT_${key.toUpperCase()}_INVALID`);
  requireRule(['important','normal'].includes(card.importance), 'CONTENT_IMPORTANCE_INVALID', 'CONTENT_ERROR');
  requireRule(!/[\r\n]/.test(card.summary) && length(card.summary) >= 70 && length(card.summary) <= 100, 'SUMMARY_STRUCTURE_INVALID', 'CONTENT_ERROR');
  const sections = analysisSections(card.detail);
  requireRule(sections.length <= 1, 'DUPLICATE_ANALYSIS', 'CONTENT_ERROR');
  const facts = sections.length ? card.detail.slice(0, sections[0].index).trim() : card.detail.trim();
  const lead = facts.split(/\n\s*\n/)[0].replace(/^#{1,6}[^\n]*\n/, '');
  requireRule(length(lead) >= 100 && length(lead) <= 300, 'DETAIL_LEAD_INVALID', 'CONTENT_ERROR');
  requireRule(length(facts) >= 300 && length(facts) <= (card.importance === 'important' ? 800 : 600), 'DETAIL_LENGTH_INVALID', 'CONTENT_ERROR');
  // Historical detail uses a lead and structured explanatory material. Heading
  // wording is editorial: never invent mandatory category section names.
  requireRule(/(?:^|\n)\s*(?:[-*]\s+|\d+[.)、]\s*|#{1,6}\s+|\|.+\|)/m.test(facts), 'DETAIL_STRUCTURE_MISSING', 'CONTENT_ERROR');
  object(card.evidence, 'CONTENT_EVIDENCE_MISSING');
  for (const key of contract.factDimensions) {
    const quote = text(card.evidence[key], 'CONTENT_FACT_EVIDENCE_MISSING', { max: 500 });
    requireRule(context.article.content.includes(quote) && facts.includes(quote), 'CONTENT_FACT_UNSUPPORTED', 'CONTENT_ERROR');
  }
  if (contract.category === '政策' && /\d{4}年\d{1,2}月\d{1,2}日|\d{4}-\d{2}-\d{2}/.test(context.article.content)) {
    requireRule(card.evidence.timing, 'POLICY_TIMING_EVIDENCE_MISSING', 'CONTENT_ERROR');
  }
  for (const key of contract.optionalFactDimensions || []) {
    if (card.evidence[key]) {
      const quote = text(card.evidence[key], 'CONTENT_OPTIONAL_EVIDENCE_INVALID');
      requireRule(context.article.content.includes(quote) && facts.includes(quote), 'CONTENT_FACT_UNSUPPORTED', 'CONTENT_ERROR');
    }
  }
  object(card.assessment, 'CONTENT_ASSESSMENT_MISSING');
  requireRule(contract.semanticChecks.every(key => card.assessment[key] === true), 'CONTENT_SEMANTIC_CHECK_FAILED', 'CONTENT_ERROR');
  requireRule(context.sources.length > 0 && context.article.url, 'CONTENT_SOURCE_MISSING', 'CONTENT_ERROR');
  return { title: card.title.trim(), summary: card.summary.trim(), detail: card.detail.trim(), importance: card.importance };
}
module.exports = { validateContent };
