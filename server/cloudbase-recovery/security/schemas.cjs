'use strict';
const { deny } = require('./errors.cjs');
const forbidden = new Set(['openid', 'userId', 'owner', 'ownerId', 'isAdmin', 'authorized', 'quota', 'role', '__proto__', 'constructor', 'prototype']);
const ROLES = Object.freeze(['总行管理层', '营销团队', '研究员']);
const CITIES = Object.freeze(['全国', '上海', '北京', '深圳']);
// Public preference vocabulary only; not an authorization capability or production dictionary.
const INDUSTRIES = Object.freeze([
  '集成电路', '生物医药', '人工智能', '低空经济', '新型储能', '智能机器人', '航空航天',
  '大模型', '量子科技', '生物制造', '绿色氢能与核聚变能', '脑机接口', '具身智能', '6G', '深海空天',
  '新能源汽车', '新材料', '高端装备制造', '医疗器械'
]);
const INDUSTRY_PREFERENCE_LIMIT = 5;
function object(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) deny('INVALID_INPUT');
  return value;
}
function noIdentityClaims(value, depth = 0) {
  if (depth > 8) deny('INVALID_INPUT');
  if (Array.isArray(value)) { if (value.length > 100) deny('INVALID_INPUT'); for (const v of value) noIdentityClaims(v, depth + 1); }
  else if (value && typeof value === 'object') {
    object(value);
    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
      if (forbidden.has(key) || descriptor.get || descriptor.set) deny('INVALID_INPUT');
      noIdentityClaims(descriptor.value, depth + 1);
    }
  }
}
function text(value, max, min = 1) {
  if (typeof value !== 'string' || value.length < min || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) deny('INVALID_INPUT');
  return value;
}
function opaque(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(value)) deny('INVALID_INPUT');
  return value;
}
function requestId(value) { opaque(value); if (value.length > 64) deny('INVALID_INPUT'); return value; }
function version(value) { if (!Number.isSafeInteger(value) || value < 0) deny('INVALID_INPUT'); return value; }
function oneOf(value, values) { if (!values.includes(value)) deny('INVALID_INPUT'); return value; }
function fields(value, allowed) { object(value); if (Object.keys(value).some(k => !allowed.includes(k))) deny('INVALID_INPUT'); }
function preferences(input) {
  object(input); noIdentityClaims(input);
  const result = {};
  if (input.city !== undefined) result.city = oneOf(text(input.city, 32), CITIES);
  if (input.businessRole !== undefined) result.businessRole = oneOf(text(input.businessRole, 32), ROLES);
  if (input.industries !== undefined) {
    if (!Array.isArray(input.industries) || input.industries.length > INDUSTRY_PREFERENCE_LIMIT ||
        new Set(input.industries).size !== input.industries.length) deny('INVALID_INPUT');
    result.industries = Object.freeze(input.industries.map(x => oneOf(text(x, 32), INDUSTRIES)));
  }
  return Object.freeze(result); // Unknown non-security preference fields are filtered.
}
const TODO_FIELDS = Object.freeze(['title', 'description', 'targetOrg', 'targetContact', 'deadline', 'location', 'remark']);
const LEAD_FIELDS = Object.freeze(['title', 'description', 'urgency', 'products']);
function patch(input, kind) {
  fields(input, kind === 'lead' ? LEAD_FIELDS : TODO_FIELDS); noIdentityClaims(input);
  if (!Object.keys(input).length) deny('INVALID_INPUT');
  const output = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === 'urgency') output[key] = oneOf(value, ['low', 'medium', 'high']);
    else if (key === 'products') {
      if (!Array.isArray(value) || value.length > 10) deny('INVALID_INPUT');
      output[key] = value.map(v => text(v, 80));
    } else output[key] = text(value, key === 'title' ? 100 : key === 'description' || key === 'remark' ? 1000 : 128, key === 'title' ? 1 : 0);
  }
  return output;
}
function feedback(input) {
  fields(input, ['content', 'contact']); noIdentityClaims(input);
  return { content: text(input.content, 2000), contact: input.contact === undefined ? '' : text(input.contact, 128, 0) };
}
function monitorOutput(input) {
  object(input); const out = {};
  for (const key of ['totalIntel', 'todayIntel', 'failedRuns', 'pendingReviews']) {
    if (!Number.isSafeInteger(input[key]) || input[key] < 0) deny('INTERNAL_AUTH_ERROR');
    out[key] = input[key];
  }
  return Object.freeze(out);
}
module.exports = { object, noIdentityClaims, text, opaque, requestId, version, oneOf, fields, preferences, patch, feedback, monitorOutput, ROLES, CITIES, INDUSTRIES };
