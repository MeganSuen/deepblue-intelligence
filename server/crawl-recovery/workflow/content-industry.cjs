"use strict";
const { validateContent } = require('./content-contract.cjs');
const INDUSTRY_CARD_CONTRACT = Object.freeze({ category: '行业',
  factDimensions: ['event','subject','technologyChain'], optionalFactDimensions: ['financing','commercialization','ecosystem','timing'],
  semanticChecks: ['materialEvent','whyItMatters','factAnalysisSeparated','supportedImplications','noInternalAdvice'],
  writingRequirements: ['Identify the event, enterprise/research/industry subject and its technology or industry-chain role.',
    'Explain materiality and why this event matters. An ordinary company announcement is not sufficient.',
    'Include financing, commercialization or ecosystem implications only where supported; keep uncertain conclusions in AI analysis.',
    'For financing events retain supported round, amount and investor facts; do not invent missing terms.'],
  structure: ['rewritten title','one 70-100 character summary paragraph','factual lead plus structured detail','separate labelled AI analysis','source evidence']
});
async function industryContent(context, call) {
  return validateContent(await call('generateIndustryCard', { ...context, contract: INDUSTRY_CARD_CONTRACT }, [context.id]), context, INDUSTRY_CARD_CONTRACT);
}
module.exports = { INDUSTRY_CARD_CONTRACT, industryContent };
