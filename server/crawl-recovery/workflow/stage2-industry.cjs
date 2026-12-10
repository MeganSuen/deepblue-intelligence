"use strict";
const { INDUSTRIES } = require('../dictionary/interface.cjs');
const { validateStage2 } = require('./stage2-policy.cjs');
const INDUSTRY_EVENTS = Object.freeze(['技术突破','融资事件','产业政策','产业链动态','产品发布','合作事件','上市','并购','债券','股权激励','其他']);
const INDUSTRY_CONTRACT = Object.freeze({ output: ['relevant','subject','categoryL2','industries','city'],
  criteria: ['An observable material event involving a technology enterprise, investor, research body, association or park.',
    'Technology/industry-chain relevance must be supported. Report only supported locations. Empty scope is valid when unknown.',
    'Financing, commercialization or ecosystem implications need evidence; routine company news and personnel/market noise do not qualify.',
    'Dictionary hits support identity, and missing hits do not automatically reject an otherwise qualified subject.'],
  requiredAssessment: ['materialEvent','technologyChainRelevance','scopeSupported'] });
function industryL2(value) {
  if (value === '其他·其他') return true;
  const parts = value.split('·');
  return parts.length === 2 && INDUSTRIES.includes(parts[0]) && INDUSTRY_EVENTS.includes(parts[1]);
}
async function industryStage2(context, call, dictionary) {
  const value = await call('evaluateIndustryStage2', { id: context.id, article: context.article,
    sources: context.sources, contract: INDUSTRY_CONTRACT, dictionaryContext: context.dictionaryContext }, [context.id]);
  return validateStage2(value, industryL2, dictionary, INDUSTRY_CONTRACT.requiredAssessment, context.article);
}
module.exports = { INDUSTRY_EVENTS, INDUSTRY_CONTRACT, industryL2, industryStage2 };
