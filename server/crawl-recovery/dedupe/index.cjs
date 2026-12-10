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
function nameKey(text) {
  if (typeof text !== 'string' || text.length > 180 || /[\p{Cc}\p{Cf}]/u.test(text)) return '';
  return text.normalize('NFKC').trim().replace(/ +/g, ' ').toLowerCase();
}

module.exports = { nameKey, hash, normalizeFingerprint, grams, similarity };
