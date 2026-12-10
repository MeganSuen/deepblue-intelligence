'use strict';

const { digestPattern, hash, inside, parse, readBounded, requireCondition: check } = require('../simbank/release.cjs');
const { archiveModule } = require('../../miniprogram/utils/dataset-fingerprint');
const { roles } = require('../../miniprogram/utils/config');
const { safeText } = require('../../miniprogram/utils/legacy-marketing');
const privateMaterial = /仅限内部|不得外传|客户(?:名单|资料|编号|身份|手机|账号)|微信号|联系电话|联系方式|身份证|(?:^|\D)1[3-9]\d{9}(?!\d)|[\w.+%-]+@[\w.-]+\.[a-zA-Z]{2,}/i;
const visibleText = value => typeof value === 'string' && value.trim() && value.length <= 2000 && !privateMaterial.test(value);

function openHistoryExtras(directory, digest, history) {
  if (!digest) return history;
  check(digestPattern.test(digest), 'HISTORY_EXTRAS_DIGEST_INVALID');
  const bytes = readBounded(inside(directory, 'history-extras-' + digest + '.json'), 256 * 1024);
  check(hash(bytes) === digest, 'HISTORY_EXTRAS_DIGEST_MISMATCH');
  const { schema, baselineSha256, briefs, actions } = parse(bytes);
  check(schema === 1 && baselineSha256 === history.digest && Array.isArray(briefs) && briefs.length <= 9 &&
    Array.isArray(actions) && actions.length <= 14, 'HISTORY_EXTRAS_BASELINE_MISMATCH');
  const data = structuredClone(history.data);
  const usedCards = new Set();
  for (const { date, category, roles: additions, summary } of briefs) {
    const key = JSON.stringify([date, category]);
    const cards = Object.hasOwn(data.dataset.briefs, date) && data.dataset.briefs[date].synthCards;
    const card = cards && Object.hasOwn(cards, category) && cards[category];
    check(card && !usedCards.has(key) && additions && Object.getPrototypeOf(additions) === Object.prototype, 'INVALID_BRIEF_SUPPLEMENT');
    usedCards.add(key);
    for (const [role, value] of Object.entries(additions)) {
      check(roles.includes(role) && card.aiAnalysis[role] === '' && visibleText(value), 'INVALID_BRIEF_ROLE_SUPPLEMENT');
      card.aiAnalysis[role] = value;
    }
    if (summary !== undefined) {
      check(card.summary === '' && visibleText(summary), 'INVALID_BRIEF_SUMMARY_SUPPLEMENT');
      card.summary = summary;
    }
  }
  const existingLeadIds = new Map(data.legacy.leads.map(lead => [lead._id, lead]));
  for (const { id, actionSuggestion } of actions) {
    const lead = existingLeadIds.get(id);
    check(lead && lead.actionSuggestion === '' && safeText(actionSuggestion) && visibleText(actionSuggestion), 'INVALID_LEGACY_ACTION_SUPPLEMENT');
    lead.actionSuggestion = actionSuggestion;
  }
  check(data.legacy.datasetSha256 === hash(archiveModule(history.data.dataset)), 'LEGACY_DATASET_DIGEST_MISMATCH');
  data.legacy.datasetSha256 = hash(archiveModule(data.dataset));
  return { ...history, data };
}

module.exports = { openHistoryExtras };
