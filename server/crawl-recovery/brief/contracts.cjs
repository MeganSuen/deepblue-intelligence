'use strict';
const CATEGORIES = Object.freeze(['政策', '同业', '行业']);
const ROLES = Object.freeze(['总行管理层', '研究员', '营销团队']);
function check(value, code = 'INVALID_INPUT') { if (!value) { const e = new Error(code); e.code = code; throw e; } }
function freeze(value) { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
}
function unique(values, max = 1000) { check(Array.isArray(values) && values.length <= max && new Set(values).size === values.length, 'DUPLICATE_OR_INVALID'); return values; }
function text(value) { check(typeof value === 'string' && value.length > 0 && value.length <= 20000, 'SEMANTIC_OUTPUT_INVALID'); return value; }
function hash(port, value) { check(port?.mode === 'SYNTHETIC' && typeof port.digest === 'function', 'HASH_PORT_DENIED'); const result = port.digest(canonical(value)); check(/^[a-f0-9]{64}$/.test(result), 'HASH_INVALID'); return result; }
function timestamp(value) { const t = typeof value === 'number' ? value : typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN; check(Number.isSafeInteger(t) && t >= 0, 'INVALID_TIME'); return t; }
function syntheticRows(rows, { manual = false } = {}) {
  check(Array.isArray(rows) && rows.length <= 1000, 'INCOMPLETE_SNAPSHOT'); unique(rows.map(r => r._id));
  const idPattern = manual ? /^run_manual_\d+-article-\d+$/ : /^SYNTHETIC_[A-Za-z0-9_-]+$/;
  for (const row of rows) { check(row.dataClass === 'SYNTHETIC' && idPattern.test(row._id), 'SYNTHETIC_REQUIRED'); check(Number.isSafeInteger(row.version) && row.version >= 0, 'VERSION_REQUIRED'); }
}
const categoryOf = row => row.categoryL1 || row.category;
// dataClass is fixture custody; recordKind is the simulated historical row kind.
const realCandidate = row => row.recordKind === 'INTELLIGENCE' && !Object.hasOwn(row, 'isMockData') && row.synthetic !== true && row.mock !== true;
const validContent = row => realCandidate(row) && row.contentPassed === true && row.qualityFailed !== true;
const eligible = row => validContent(row) && row.rejected !== true && row.isHidden !== true && row.briefDemoted !== true;
module.exports = { CATEGORIES, ROLES, check, freeze, canonical, unique, text, hash, timestamp, syntheticRows, categoryOf, realCandidate, validContent, eligible };
