"use strict";
const { requireRule } = require('./failure-contract.cjs');
const { sourceShape } = require('./merge-plan.cjs');
const { INDUSTRIES, industryName } = require('../dictionary/interface.cjs');
const { analysisStatus } = require('./analysis-guard.cjs');
const { isReviewed } = require('./batch-quality-review.cjs');
const STORAGE_FIELDS = Object.freeze(['title','summary','detail','originalUrl','sources','sourceCount','sourcesDisplay','subject','category','categoryL1','categoryL2','industries','city','district','park','subjectCompany','eventFingerprint','importance','published','rejected','reviewStatus','chainHits','sasacHits','eventChainId','bochaCategory','crawlRunId','publishTime']);
function storagePlan(context, state, runId, chain, dictionary, reportedFinancing) {
  requireRule(state === 'READY_FOR_STORAGE' && isReviewed(context) && context.quality?.reviewed === true && context.quality.kept === true, 'STORAGE_QUALITY_GATE');
  requireRule(context.article.date && Number.isFinite(Date.parse(context.article.date)), 'PUBLISH_TIME_MISSING');
  requireRule(analysisStatus(context.card.detail) === 'ANALYSIS_PRESENT', 'STORAGE_ANALYSIS_GATE');
  requireRule(typeof runId === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(runId), 'CRAWL_RUN_ID_INVALID');
  requireRule(chain?.eventChainId, 'STORAGE_CHAIN_MISSING');
  const sources = sourceShape(context.sources, dictionary);
  requireRule(sources.sourceCount > 0, 'STORAGE_SOURCE_MISSING');
  let industries = [...context.extracted.industries];
  if (context.article.bochaCategory === 'theme' && context.article.themeIndustry) industries = [...new Set([...industries,industryName(context.article.themeIndustry)])];
  requireRule(industries.every(x=>INDUSTRIES.includes(x)), 'STORAGE_INDUSTRY_INVALID');
  const document = {
    title: context.card.title, summary: context.card.summary, detail: context.card.detail,
    originalUrl: context.article.url, ...sources, subject: context.extracted.subject,
    category: context.categoryL1, categoryL1: context.categoryL1, categoryL2: context.extracted.categoryL2,
    industries, city: context.extracted.city,
    district: context.tags.district, park: context.tags.park, subjectCompany: context.tags.subjectCompany,
    eventFingerprint: context.tags.eventFingerprint, importance: context.card.importance,
    published: true, rejected: false, reviewStatus: 'pending', chainHits: context.tags.chainHits,
    sasacHits: context.tags.sasacHits, eventChainId: chain.eventChainId,
    bochaCategory: context.article.bochaCategory, crawlRunId: runId, publishTime: context.article.date
  };
  requireRule(Object.keys(document).length === STORAGE_FIELDS.length && Object.keys(document).every(k=>STORAGE_FIELDS.includes(k)), 'STORAGE_SCHEMA_INVALID');
  return { ...(reportedFinancing && { reportedFinancing }), reportedCity: context.extracted.reportedCity, kind: 'StoragePlan', collection: 'intel_items', state, document,
    databaseOwnedFields: { createdAt: 'SERVER_TIMESTAMP' }, writesPermitted: false };
}
module.exports = { STORAGE_FIELDS, storagePlan };
