'use strict';

const { archiveModule, hashPattern, sha256 } = require('./dataset-fingerprint');

const statuses = ['pending', 'adopted', 'ignored'];
const identifier = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/;
const businessFields = ['title', 'description', 'actionSuggestion', 'deadlineHint', 'subjectCompany', 'park', 'targetType'];
const fields = new Set(['_id', 'sourceIntelId', 'legacyStatus', 'archiveDate', 'originalInfoDate', 'urgency',
  'products', 'hasChain', 'hasSasac', 'group', 'match', ...businessFields]);
const privateText = /[\u0000-\u0008\u000b-\u001f\u007f]|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|(?:^|\D)1[3-9]\d{9}(?!\d)|(?:客户|个人)(?:名单|手机|身份证|账号)|(?:联系电话|联系方式|微信号|身份证号|客户编号)|仅限内部|不得外传/i;
const safeText = value => typeof value === 'string' && value.length <= 1500 && !privateText.test(value);
const requiredText = value => safeText(value) && value.trim().length > 0;
const id = value => typeof value === 'string' && identifier.test(value);

function validateLegacy(row) {
  return row && Object.keys(row).every(key => fields.has(key)) && /^legacy-[a-f0-9]{32}$/.test(row._id) &&
    id(row.sourceIntelId) && statuses.includes(row.legacyStatus) &&
    requiredText(row.title) && businessFields.every(key => safeText(row[key])) &&
    /^\d{4}-\d\d-\d\d$/.test(row.archiveDate) && /^(?:\d\d-\d\d)?$/.test(row.originalInfoDate) &&
    ['urgent', 'normal', 'watch', 'high', 'medium', 'low'].includes(row.urgency) &&
    Array.isArray(row.products) && row.products.length <= 12 && row.products.every(requiredText) &&
    typeof row.hasChain === 'boolean' && typeof row.hasSasac === 'boolean' &&
    (row.group === '' || /^legacy-group-[a-f0-9]{32}$/.test(row.group)) &&
    (row.match === '' || (row.match && id(row.match.id) &&
      Object.keys(row.match).length === 2 && /^[a-f0-9]{64}$/.test(row.match.scopeSha256)));
}

function scopeDigest(scope) {
  return sha256(JSON.stringify(['subject', 'transaction', 'project', 'purpose'].map(key => scope[key])));
}

function readLegacyProjection(base, prepared, visible, official) {
  if (base.mode !== 'HISTORICAL' || prepared?.schema !== 1 || prepared.mode !== base.mode ||
      prepared.datasetVersion !== base.version || !hashPattern.test(prepared.archiveSha256) ||
      !Array.isArray(prepared.leads) || sha256(archiveModule(base)) !== prepared.datasetSha256) return [];
  const seen = new Set();
  const groups = new Map();
  const officialById = new Map(official.map(lead => [lead._id, lead]));
  const legacy = [];
  for (const item of prepared.leads) {
    const source = visible.get(item?.sourceIntelId);
    if (!source || !validateLegacy(item) || seen.has(item._id) || officialById.has(item._id)) return [];
    seen.add(item._id);
    if (item.group) {
      if (groups.has(item.group) && groups.get(item.group) !== item.sourceIntelId) return [];
      groups.set(item.group, item.sourceIntelId);
    }
    const linked = item.match && officialById.get(item.match.id);
    const officialId = linked && linked.sourceIntelId === item.sourceIntelId &&
      scopeDigest(linked.scope) === item.match.scopeSha256 ? linked._id : '';
    legacy.push({ ...item, origin: 'legacy', status: item.legacyStatus === 'pending' ? 'pending' : 'archived',
      opportunityKey: officialId || item.group || item._id,
      intelTitle: source.title, infoDate: source.publishDate, sourceNames: source.sources.map(row => row.name) });
  }
  return legacy;
}

function opportunityKey(lead) { return lead.opportunityKey || lead._id; }

function eventCards(leads, view) {
  const visible = leads.filter(lead => !lead.sourceInvalidated);
  const groups = new Map();
  for (const lead of visible) {
    if (view === 'pending' ? lead.status !== 'pending' : lead.status !== 'archived' || lead.legacyStatus !== view) continue;
    const key = opportunityKey(lead);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(lead);
  }
  return Array.from(groups.values(), group => {
    const [lead, ...alternatives] = group;
    const key = opportunityKey(lead);
    return { ...lead, alternatives,
      sameSourceUnconfirmed: Boolean(lead.sourceIntelId && visible.some(other =>
        other.sourceIntelId === lead.sourceIntelId && opportunityKey(other) !== key)) };
  });
}

module.exports = { businessFields, statuses, safeText, validateLegacy, readLegacyProjection, opportunityKey, eventCards };
