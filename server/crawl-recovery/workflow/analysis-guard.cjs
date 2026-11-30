"use strict";
const { requireRule } = require('./failure-contract.cjs');
const { text } = require('./contracts.cjs');
function analysisSections(detail) {
  text(detail, 'DETAIL_EMPTY');
  return [...detail.matchAll(/(?:^|\n)\s*(?:#{1,6}\s*)?(?:\*\*)?(?:【)?AI\s*分析(?:[,，]仅供参考)?(?:】)?(?:\*\*)?\s*[:：]?/gu)];
}
function analysisStatus(detail) {
  const sections = analysisSections(detail);
  requireRule(sections.length <= 1, 'DUPLICATE_ANALYSIS', 'CONTENT_ERROR');
  if (!sections.length) return 'ANALYSIS_BACKFILL_REQUIRED';
  const rest = detail.slice(sections[0].index + sections[0][0].length).trim();
  requireRule(rest && !/^#{1,6}\s/.test(rest), 'ANALYSIS_EMPTY', 'CONTENT_ERROR');
  return 'ANALYSIS_PRESENT';
}
async function analysisGuard(card, context, call) {
  if (analysisStatus(card.detail) === 'ANALYSIS_PRESENT') return { ...card, analysisBackfilled: false };
  const response = await call('backfillAnalysis', { ...context, card }, [context.id]);
  requireRule(response && typeof response.analysis === 'string', 'ANALYSIS_BACKFILL_INVALID', 'CONTENT_ERROR');
  const analysis = text(response.analysis, 'ANALYSIS_BACKFILL_EMPTY');
  // The port returns paragraph text, not another complete card/heading.
  requireRule(analysisSections(analysis).length === 0, 'DUPLICATE_ANALYSIS', 'CONTENT_ERROR');
  const detail = `${card.detail.trim()}\n\n【AI 分析，仅供参考】\n${analysis}`;
  requireRule(analysisStatus(detail) === 'ANALYSIS_PRESENT', 'ANALYSIS_BACKFILL_INVALID', 'CONTENT_ERROR');
  return { ...card, detail, analysisBackfilled: true };
}
module.exports = { analysisSections, analysisStatus, analysisGuard };
