'use strict';
const { createHash } = require('node:crypto');
function hash(value) { return createHash('sha256').update(value).digest('hex'); }
// Exact historical normalization and 2-gram comparison, entirely in memory.
function normalizeFingerprint(fp) {
  return typeof fp === 'string' ? fp.trim().replace(/\s+/g, '').replace(/[,。、;;,.;]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '') : '';
}
function grams(title) {
  const s = title.replace(/\s+/g, ''), result = new Set();
  for (let i = 0; i < s.length - 1; i++) result.add(s.substring(i, i + 2));
  return result;
}
function similarity(a, b) {
  const x = grams(a), y = grams(b), common = [...x].filter(g => y.has(g)).length;
  return x.size + y.size - common ? common / (x.size + y.size - common) : 0;
}
function localDedupe() {
  let rows = [];
  return {
    accept(card) {
      if (rows.some(r => r.originalUrl === card.originalUrl || (r.title === card.title && r.sourcesDisplay === card.sourcesDisplay) ||
        r.eventFingerprint === card.eventFingerprint || similarity(r.title, card.title) > 0.5)) return false;
      rows.push({ originalUrl: card.originalUrl, title: card.title, sourcesDisplay: card.sourcesDisplay, eventFingerprint: card.eventFingerprint });
      return true;
    },
    clear() { rows = []; }
  };
}
module.exports = { hash, normalizeFingerprint, grams, similarity, localDedupe };
