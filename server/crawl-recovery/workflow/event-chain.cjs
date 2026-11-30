"use strict";
const { recent, relatedCompany, similarity, DAY } = require('./dedupe.cjs');
const { requireRule } = require('./failure-contract.cjs');
const { hash } = require('../dedupe/index.cjs');
function eventChainPlan(card, rows, now, runId, candidateId) {
  requireRule(Number.isFinite(now) && card.categoryL2 && runId && candidateId, 'EVENT_CHAIN_INPUT_INVALID');
  const candidates = recent(rows.filter(row => row.categoryL2 === card.categoryL2 && row.rejected !== true && row.reviewStatus !== 'rejected'), 'createdAt', now, 30 * DAY, 50);
  const target = card.eventFingerprint && candidates.find(row => {
    if (!card.subjectCompany || !row.subjectCompany || !relatedCompany(card.subjectCompany,row.subjectCompany)) return false;
    return (!card.subject || !row.subject || card.subject === row.subject) && similarity(card.title,row.title || '') > 0.5;
  });
  if (target) return { kind: 'EventChainPlan', action: 'REUSE', eventChainId: target.eventChainId || target._id, targetId: target._id, writesPermitted: false };
  // R1's deterministic proposed ID avoids generating or consuming a database ID.
  return { kind: 'EventChainPlan', action: 'NEW', eventChainId: `r1-${hash(JSON.stringify([runId,candidateId])).slice(0,32)}`, reason: card.eventFingerprint ? 'NO_RELATED_CANDIDATE' : 'MISSING_FINGERPRINT', writesPermitted: false };
}
module.exports = { eventChainPlan };
