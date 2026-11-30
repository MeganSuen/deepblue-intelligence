'use strict';
const c = require('./contracts.cjs');
const ROLES = Object.freeze(['management', 'researcher', 'marketing']);
const roleLabels = Object.freeze({ management: '总行管理层', researcher: '研究员', marketing: '营销团队' });
function preferences(input = {}) {
  c.fields(input, ['city', 'industries', 'businessRole']);
  const businessRole = input.businessRole ?? 'researcher'; c.schema.oneOf(businessRole, ROLES);
  const validated = c.schema.preferences({ city: input.city ?? '全国', industries: input.industries ?? [], businessRole: roleLabels[businessRole] });
  return c.freeze({ city: validated.city, industries: validated.industries, businessRole, effects: ['ranking', 'context', 'responseStyle'], grantsAuthorization: false });
}
function profile(input) { c.fields(input, ['nickname', 'preferences']); const out = {}; if (input.nickname !== undefined) out.nickname = c.text(input.nickname.trim(), 20); if (input.preferences !== undefined) { const p = preferences(input.preferences); out.preferences = Object.fromEntries(Object.keys(input.preferences).map(key => [key, p[key]])); c.check(Object.keys(out.preferences).length > 0); } c.check(Object.keys(out).length > 0); return c.freeze(out); }
module.exports = { preferences, profile, ROLES };
