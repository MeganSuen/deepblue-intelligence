"use strict";
const { validateContent } = require('./content-contract.cjs');
const POLICY_CARD_CONTRACT = Object.freeze({
  category: '政策', factDimensions: ['policySubject','policyAction','applicableScope'], optionalFactDimensions: ['timing'],
  semanticChecks: ['technologyFinanceRelevance','factAnalysisSeparated','supportedImplications','noInternalAdvice'],
  writingRequirements: ['Identify the issuing body, substantive policy tool, beneficiaries and application scope.',
    'Include publication/effective timing only when supported; distinguish original policy from interpretation.',
    'Explain technology-finance implications in a separate AI analysis, with source evidence and structured detail.'],
  structure: ['rewritten title <=25 code points','one summary paragraph, 70-100 non-whitespace characters',
    '100-300 character factual lead','structured facts; 300-600 normal / 300-800 important characters excluding analysis',
    'exactly one labelled AI analysis; factual dimensions are evidence metadata, not prescribed headings']
});
async function policyContent(context, call) {
  return validateContent(await call('generatePolicyCard', { ...context, contract: POLICY_CARD_CONTRACT }, [context.id]), context, POLICY_CARD_CONTRACT);
}
module.exports = { POLICY_CARD_CONTRACT, policyContent };
