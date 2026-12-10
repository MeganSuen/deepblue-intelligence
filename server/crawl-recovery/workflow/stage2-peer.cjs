"use strict";
const { validateStage2 } = require('./stage2-policy.cjs');
const { requireRule } = require('./failure-contract.cjs');
const PEER_L2 = Object.freeze(['新设机构','产品发布','数据披露','科创案例','战略合作','其他']);
const PEER_CONTRACT = Object.freeze({ output: ['relevant','subject','categoryL2','industries','city'],
  criteria: ['A bank is the acting subject of an observable technology-finance product, mechanism, service, institution, case or material cooperation.',
    'Routine financial reporting, consumer promotions and ceremonial activity do not qualify.',
    'Counterparty dictionaries support materiality assessment without substituting for the action or jurisdiction evidence.'],
  requiredAssessment: ['bankAction','technologyFinanceRelevance','observableMechanism'] });
async function peerStage2(context, call, dictionary) {
  const value = await call('evaluatePeerStage2', { id: context.id, article: context.article,
    sources: context.sources, contract: PEER_CONTRACT, dictionaryContext: context.dictionaryContext }, [context.id]);
  const result = validateStage2(value, x => PEER_L2.includes(x), dictionary, PEER_CONTRACT.requiredAssessment, context.article);
  requireRule(result.subject === '银行', 'PEER_WRONG_SUBJECT', 'REJECTED_BY_RULE');
  return result;
}
module.exports = { PEER_L2, PEER_CONTRACT, peerStage2 };
