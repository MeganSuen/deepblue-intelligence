"use strict";
const { parse, boolean, strings, text } = require('./contracts.cjs');
const { requireRule, WorkflowError } = require('./failure-contract.cjs');
const { SUBJECTS, INDUSTRIES } = require('../dictionary/interface.cjs');
const POLICY_L2 = Object.freeze(['产业扶持','行业指引','产业政策','科技政策','金融政策','其他']);
const POLICY_CONTRACT = Object.freeze({
  output: ['relevant','subject','categoryL2','industries','city'],
  criteria: ['An identifiable issuing body and a substantive policy instrument or official implementation action.',
    'The scope connects to technology industries or technology finance; a generic government notice is insufficient.',
    'Dictionary matches are positive context, never a requirement that excludes an unlisted qualified subject.'],
  requiredAssessment: ['policyAction','technologyFinanceRelevance','scopeSupported']
});
function validateStage2(value, allowedL2, dictionary, criteria) {
  const result = parse(value);
  boolean(result.relevant, 'STAGE2_RELEVANT_INVALID');
  if (!result.relevant) throw new WorkflowError('REJECTED_BY_RULE', 'STAGE2_REJECTED');
  requireRule(SUBJECTS.includes(result.subject), 'STAGE2_SUBJECT_INVALID');
  text(result.categoryL2, 'STAGE2_L2_INVALID');
  requireRule(allowedL2(result.categoryL2), 'STAGE2_L2_INVALID');
  const industries = strings(result.industries, 'STAGE2_INDUSTRIES_INVALID', 3);
  requireRule(industries.every(x => INDUSTRIES.includes(x)), 'STAGE2_INDUSTRIES_INVALID');
  text(result.city, 'STAGE2_CITY_INVALID', { empty: true });
  requireRule(dictionary.knownCity(result.city), 'STAGE2_CITY_UNKNOWN');
  // Assessment is R1 port metadata; it is never added to the historical stored schema.
  requireRule(result.assessment && criteria.every(k => typeof result.assessment[k] === 'boolean'), 'STAGE2_ASSESSMENT_MISSING');
  if (criteria.some(k => !result.assessment[k])) throw new WorkflowError('REJECTED_BY_RULE', 'STAGE2_CRITERIA_REJECTED');
  return { relevant: true, subject: result.subject, categoryL2: result.categoryL2, industries, city: result.city };
}
async function policyStage2(context, call, dictionary) {
  const value = await call('evaluatePolicyStage2', { id: context.id, article: context.article,
    sources: context.sources, contract: POLICY_CONTRACT,
    dictionaryContext: { sasacHits: context.dictionaryContext.sasacHits, parksHits: context.dictionaryContext.parksHits } }, [context.id]);
  return validateStage2(value, x => POLICY_L2.includes(x), dictionary, POLICY_CONTRACT.requiredAssessment);
}
module.exports = { POLICY_L2, POLICY_CONTRACT, validateStage2, policyStage2 };
