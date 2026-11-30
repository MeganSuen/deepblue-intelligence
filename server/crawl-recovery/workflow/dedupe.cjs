"use strict";
const { normalizeFingerprint, similarity } = require('../dedupe/index.cjs');
const { requireRule } = require('./failure-contract.cjs');
const HOUR = 3600000, DAY = 24 * HOUR;
const active = row => row.rejected !== true && row.reviewStatus !== 'rejected';
function recent(rows, field, now, window, limit) {
  return rows.filter(row => Number.isFinite(Date.parse(row[field])) && Date.parse(row[field]) >= now - window && Date.parse(row[field]) <= now)
    .sort((a,b) => Date.parse(b[field]) - Date.parse(a[field])).slice(0,limit);
}
function relatedCompany(a, b) { return !!a && !!b && (a === b || (Math.min(a.length,b.length) >= 2 && (a.includes(b) || b.includes(a)))); }
function groupTitles(contexts) {
  const assigned = new Set(), groups = [];
  for (let i = 0; i < contexts.length; i++) {
    if (assigned.has(i)) continue;
    assigned.add(i); const group = [contexts[i]];
    for (let j = i+1; j < contexts.length; j++) if (!assigned.has(j) && similarity(contexts[i].article.title, contexts[j].article.title) > 0.5) {
      assigned.add(j); group.push(contexts[j]);
    }
    groups.push(group);
  }
  return groups;
}
function l1(rows, originalUrl) { return originalUrl ? rows.find(row => active(row) && row.originalUrl === originalUrl) || null : null; }
function l2(rows, card, now) {
  if (!card.categoryL2 || !card.subject) return null;
  const candidates = recent(rows.filter(row => active(row) && row.categoryL2 === card.categoryL2 && row.subject === card.subject), 'publishTime', now, 48 * HOUR, 50);
  return candidates.find(row => similarity(card.title, row.title || '') > 0.5) || null;
}
function l3(rows, fingerprint) {
  const fp = normalizeFingerprint(fingerprint);
  if (!fp || fp.startsWith('未明确')) return null;
  return rows.find(row => active(row) && normalizeFingerprint(row.eventFingerprint) === fp) || null;
}
function l4(rows, card, now) {
  const fp = normalizeFingerprint(card.eventFingerprint);
  const candidates = recent(rows, 'publishTime', now, 30 * DAY, 500);
  return candidates.find(row => {
    if (!active(row)) return false;
    if (card.subjectCompany && row.subjectCompany && !relatedCompany(card.subjectCompany,row.subjectCompany)) return false;
    const other = normalizeFingerprint(row.eventFingerprint);
    const fpHit = fp && other && !fp.startsWith('未明确') && !other.startsWith('未明确') && similarity(fp,other) >= 0.62;
    const titleHit = card.subject && row.subject && card.subject === row.subject && similarity(card.title || '', row.title || '') >= 0.55;
    return fpHit || titleHit;
  }) || null;
}
function dedupe(rows, card, now) {
  requireRule(Array.isArray(rows) && Number.isFinite(now), 'DEDUPE_INPUT_INVALID');
  for (const [level, find] of [['L1',()=>l1(rows,card.originalUrl)],['L2',()=>l2(rows,card,now)],['L3',()=>l3(rows,card.eventFingerprint)],['L4',()=>l4(rows,card,now)]]) {
    const target = find(); if (target) return { level, target };
  }
  return null;
}
module.exports = { normalizeFingerprint, similarity, recent, relatedCompany, groupTitles, l1, l2, l3, l4, dedupe, DAY };
