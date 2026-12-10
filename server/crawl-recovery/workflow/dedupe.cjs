"use strict";
const { normalizeFingerprint, similarity, nameKey, directSubject } = require('../dedupe/index.cjs');
const { requireRule } = require('./failure-contract.cjs');
const HOUR = 3600000, DAY = 24 * HOUR;
const active = row => row.rejected !== true && row.reviewStatus !== 'rejected';
function recent(rows, field, now, window, limit) {
  return rows.filter(row => Number.isFinite(Date.parse(row[field])) && Date.parse(row[field]) >= now - window && Date.parse(row[field]) <= now)
    .sort((a,b) => Date.parse(b[field]) - Date.parse(a[field])).slice(0,limit);
}
function relatedCompany(a, b) {
  return Boolean(nameKey(a)) && nameKey(a) === nameKey(b);
}
function groupTitles(contexts) {
  // Before extraction, only identical reporting supports sharing one analysis.
  const groups = new Map();
  for (const context of contexts) {
    const { title, content } = context.article;
    const key = content?.trim() ? JSON.stringify([title.trim(), content.trim().replace(/\s+/g, ' ')]) : context;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(context);
  }
  return [...groups.values()];
}
function l1(rows, originalUrl) { return originalUrl ? rows.find(row => active(row) && row.originalUrl === originalUrl) || null : null; }
// A common headline template and fingerprint can span successive rounds.
function financingRounds(title) {
  const labels = (title || '').normalize('NFKC').toUpperCase()
    .match(/(?:PRE[- ]?)?[A-Z]\d*\+*轮|天使轮|种子轮|战略轮/g) || [];
  return [...new Set(labels.map(label => label.replace(/[- ]/g, '')))].sort();
}
// Keep only discriminators that could disappear when the card title is rewritten.
// They can veto a merge, never establish identity or supply business facts.
function financingEvidence(article) {
  const lead = article.content.split(/[。！？\n]/, 1)[0];
  const text = [article.title, lead].join(' ').normalize('NFKC');
  const rounds = financingRounds(text);
  if (!rounds.length) return undefined;
  const actor = directSubject(article.title);
  const amounts = [...new Set(text.split(/[,。;!?]/).filter(part => part.includes('融资'))
    .flatMap(part => part.match(/\d+(?:\.\d+)?(?:万|亿)(?:美元|元|人民币|港元)/g) || []))].sort();
  return { rounds, ...(actor && { actor: nameKey(actor) }), ...(amounts.length && { amounts }) };
}
function compatibleEvent(a, b) {
  if (!relatedCompany(a.subjectCompany, b.subjectCompany)) return false;
  const x = a.reportedFinancing, y = b.reportedFinancing;
  if (x?.actor && y?.actor && x.actor !== y.actor) return false;
  if (x?.amounts && y?.amounts && x.amounts.join() !== y.amounts.join()) return false;
  const rounds = row => [...new Set([...(row.reportedFinancing?.rounds || []), ...financingRounds([row.title, row.summary].join(' '))])];
  const left = rounds(a), right = rounds(b);
  if (!left.length && !right.length) return true;
  return left.length === 1 && right.length === 1 && left[0] === right[0];
}
function fingerprint(row) {
  const value = normalizeFingerprint(row.eventFingerprint);
  return value.startsWith('未明确') ? '' : value;
}
function sharedFacts(a, b) {
  const left = fingerprint(a), right = fingerprint(b);
  if (left && right && left === right) return true;
  if (!a.summary?.trim() || a.summary.trim() !== b.summary?.trim()) return false;
  return !left || !right || similarity(left, right) >= 0.62;
}
function l2(rows, card, now) {
  if (!card.categoryL2 || !card.subject) return null;
  const candidates = recent(rows.filter(row => active(row) && row.categoryL2 === card.categoryL2 && row.subject === card.subject), 'publishTime', now, 48 * HOUR, 50);
  return candidates.find(row => compatibleEvent(card, row) &&
    sharedFacts(card, row) &&
    similarity(card.title, row.title || '') > 0.5) || null;
}
function l3(rows, card) {
  const fp = fingerprint(card);
  if (!fp) return null;
  return rows.find(row => active(row) && compatibleEvent(card, row) &&
    fingerprint(row) === fp && similarity(card.title, row.title || '') > 0.5) || null;
}
function l4(rows, card, now) {
  const candidates = recent(rows, 'publishTime', now, 30 * DAY, 500);
  return candidates.find(row => active(row) && compatibleEvent(card, row) &&
    card.subject && card.subject === row.subject && sharedFacts(card, row) &&
    similarity(card.title || '', row.title || '') >= 0.55) || null;
}
function dedupe(rows, card, now) {
  requireRule(Array.isArray(rows) && Number.isFinite(now), 'DEDUPE_INPUT_INVALID');
  for (const [level, find] of [['L1',()=>l1(rows,card.originalUrl)],['L2',()=>l2(rows,card,now)],['L3',()=>l3(rows,card)],['L4',()=>l4(rows,card,now)]]) {
    const target = find(); if (target) return { level, target };
  }
  return null;
}
module.exports = { normalizeFingerprint, similarity, recent, relatedCompany, financingEvidence, compatibleEvent, groupTitles, l1, l2, l3, l4, dedupe, DAY };
