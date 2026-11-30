"use strict";
const { requireRule } = require('./failure-contract.cjs');
const CATEGORIES = Object.freeze(['政策', '同业', '行业']);
function object(value, code = 'CONTRACT_OBJECT_INVALID') {
  requireRule(value && typeof value === 'object' && !Array.isArray(value), code);
  return value;
}
function text(value, code, { empty = false, max = 100000 } = {}) {
  requireRule(typeof value === 'string' && (empty || value.trim().length > 0) && [...value].length <= max, code);
  return value.trim();
}
function strings(value, code, max = 100) {
  requireRule(Array.isArray(value) && value.length <= max && value.every(x => typeof x === 'string' && x.trim()), code);
  return [...new Set(value.map(x => x.trim()))];
}
function boolean(value, code) { requireRule(typeof value === 'boolean', code); return value; }
function parse(value) {
  if (typeof value !== 'string') return object(value);
  try { return object(JSON.parse(value)); } catch { requireRule(false, 'SEMANTIC_JSON_INVALID', 'MODEL_ERROR'); }
}
function category(value) { requireRule(CATEGORIES.includes(value), 'CATEGORY_INVALID'); return value; }
function normalizedArticle(value) {
  object(value);
  const id = text(value.id, 'CANDIDATE_ID_INVALID', { max: 100 });
  requireRule(/^[A-Za-z0-9_-]+$/.test(id), 'CANDIDATE_ID_INVALID');
  const title = text(value.title, 'ARTICLE_TITLE_INVALID', { max: 1000 });
  const content = text(value.content, 'ARTICLE_CONTENT_INVALID');
  const url = text(value.url, 'ARTICLE_URL_INVALID', { max: 2000 });
  let parsed;
  try { parsed = new URL(url); } catch { requireRule(false, 'ARTICLE_URL_INVALID'); }
  requireRule(parsed.protocol === 'https:' && !parsed.username && !parsed.password, 'ARTICLE_URL_INVALID');
  const sourceName = text(value.sourceName, 'ARTICLE_SOURCE_INVALID', { max: 100 });
  requireRule(value.date === '' || (typeof value.date === 'string' && /^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(value.date) && Number.isFinite(Date.parse(value.date)) && new Date(value.date).toISOString().slice(0,10) === value.date.slice(0,10)), 'ARTICLE_DATE_INVALID');
  requireRule(value.isMockData === undefined, 'HISTORICAL_MOCK_FIELD_FORBIDDEN');
  return { id, title, content, url, sourceName, sourceId: text(value.sourceId, 'ARTICLE_SOURCE_ID_INVALID', { max: 100 }), date: value.date,
    bochaCategory: typeof value.bochaCategory === 'string' ? value.bochaCategory : '',
    themeIndustry: typeof value.themeIndustry === 'string' ? value.themeIndustry : '',
    defaultCity: typeof value.defaultCity === 'string' ? value.defaultCity : '' };
}
module.exports = { CATEGORIES, object, text, strings, boolean, parse, category, normalizedArticle };
