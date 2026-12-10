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

const declaration = /\(\s*(?:以下(?:简)?称|简称|下称)(?:为)?\s*[:：]?\s*[“「"']?([^“”「」"'(),，。\s]{2,50})[”」"']?\s*\)/gu;
const temporal = /^(?:(?:\d{1,4}[年月日时分]|[近今昨明前当本上去下同][日天周月年]|[日月年]前)+(?:上午|下午|晚间)?)[,，\s]*/u;
function actorClause(text) {
  const line = text.trim().replace(temporal, '');
  const attribution = /^据[^，,。]{0,40}(?:报道|消息|披露)[，,]\s*/u;
  return line.replace(attribution, '').replace(temporal, '');
}
function withoutDeclaration(text) {
  return text.replace(declaration, '');
}

const directSubject = text => withoutDeclaration(actorClause(text).normalize('NFKC')).match(
  /^([\p{L}\p{N}（）()·-]{2,34}?)(?=[（(]\d|[：:]|公告|披露|称[，,]|表示|在(?=[\p{L}\p{N}])|拟|计划|筹划|签订|签署|完成|宣布|发布|启动|已|与|通过)/u
)?.[1];

module.exports = { declaration, actorClause, withoutDeclaration, directSubject, nameKey, hash, normalizeFingerprint, grams, similarity };
