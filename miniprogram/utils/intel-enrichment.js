'use strict';

const { archiveModule, hashPattern, sha256 } = require('./dataset-fingerprint');

const validId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
const sensitiveText = /仅限内部|不得外传|内部客户|客户名单|客户号|身份证号|(?:个人|客户)(?:手机号|账号)|-----BEGIN [A-Z ]*PRIVATE KEY-----/i;
const textFields = ['district', 'park', 'subjectCompany', 'sourcesDisplay', 'eventFingerprint', 'eventChainId', 'categoryL1'];
const listFields = ['chainHits', 'sasacHits', 'sourceIds'];
const fields = new Set(['id', 'originalUrl', 'sourceCount', ...textFields, ...listFields]);
const safeText = value => typeof value === 'string' && value.length <= 1000 &&
  !/[\u0000-\u001f\u007f]/.test(value) && !sensitiveText.test(value);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const letters = /^[a-zA-Z0-9_-]+$/;
const protectedKey = /token|password|passwd|credential|session|secret|auth|signature|api[-_]?key|accesskey|openid|unionid|idcard|redirect|callback|jwt|^code$|^key$|^sig$|^ticket$/i;

function sourceLink(value) {
  if (typeof value !== 'string' || value.length > 4096 || /[\s\\\u0000-\u001f\u007f]/.test(value)) return '';
  const match = /^https?:\/\/([a-z0-9.-]+)(?:\/[^?#]*)?(?:\?([^#]*))?(?:#(.*))?$/i.exec(value);
  if (!match) return '';
  const host = match[1].toLowerCase();
  const labels = host.split('.');
  if (host.length > 253 || labels.length < 2 || !/^(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/.test(labels.at(-1)) ||
      labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
      /(?:^|\.)(?:localhost|local|internal|lan|test|invalid|example|onion)$/.test(host)) return '';
  try {
    const decoded = decodeURIComponent(value);
    if (/[\u0000-\u001f\u007f\\]/.test(decoded) || /(?:^|[/?#&;])(?:access[_-]?token|password|api[_-]?key|secret)(?:[=/]|$)/i.test(decoded)) return '';
    if (match[3] && /[?&=]|%(?:25|26|3d|3f)/i.test(match[3])) return '';
    for (const parameter of (match[2] || '').split('&').filter(Boolean)) {
      const [key, ...rest] = parameter.split('=');
      const name = decodeURIComponent(key);
      const content = decodeURIComponent(rest.join('='));
      if (!letters.test(name) || protectedKey.test(name.replace(/[_-]/g, '')) ||
          /[?&#;]|%[0-9a-f]{2}|^eyJ[\w-]+\.[\w-]+\.[\w-]+$/i.test(content) ||
          (/mobile|phone|email/i.test(name) && !/^[01]$/.test(content))) return '';
    }
  } catch { return ''; }
  return value;
}

function validateRow(row, item) {
  if (!object(row) || !item || (typeof row.id !== 'string' || !validId.test(row.id)) || Object.keys(row).some(key => !fields.has(key))) return false;
  if (textFields.some(key => Object.hasOwn(row, key) && !safeText(row[key])) ||
      listFields.some(key => Object.hasOwn(row, key) && (!Array.isArray(row[key]) || !row[key].every(safeText)))) return false;
  if (Object.hasOwn(row, 'sourceCount') && (!Number.isSafeInteger(row.sourceCount) || row.sourceCount < 0)) return false;
  if (Object.hasOwn(row, 'sourceIds') && (row.sourceIds.length !== item.sources.length || row.sourceIds.some(id => !id))) return false;
  return !Object.hasOwn(row, 'categoryL1') || row.categoryL1 === item.category;
}

function operationsConfig(config, industries) {
  if (!object(config) || !object(config.priority) || !Array.isArray(config.themes) ||
      Object.keys(config).some(key => !['priority', 'themes'].includes(key))) return null;
  const priority = Object.entries(config.priority);
  if (priority.some(([industry, weight]) => !industries.includes(industry) ||
      !Number.isSafeInteger(weight) || weight < 0)) return null;
  const tags = new Set();
  for (const theme of config.themes) {
    if (!object(theme) || Object.keys(theme).length !== 2 || !industries.includes(theme.industry) ||
        !safeText(theme.label) || !theme.label.trim() || tags.has(theme.industry)) return null;
    tags.add(theme.industry);
  }
  return { priority: Object.fromEntries(priority), themes: config.themes.map(({ industry, label }) => ({ industry, label })) };
}

function applyEnrichment(base, intel, prepared, industries) {
  const unavailable = { intel, priority: {}, themes: [] };
  if (base.mode !== 'HISTORICAL' || prepared?.schema !== 1 || prepared.mode !== 'HISTORICAL' ||
      prepared.datasetVersion !== base.version || !hashPattern.test(prepared.datasetSha256) ||
      !object(prepared.sources) || !['intel', 'brief', 'admin'].every(key => hashPattern.test(prepared.sources[key])) ||
      !Array.isArray(prepared.rows) || prepared.rows.length !== intel.length) return unavailable;
  if ('sha256:' + sha256(JSON.stringify([2, prepared.sources.intel, prepared.sources.brief])) !== base.version ||
      sha256(archiveModule(base)) !== prepared.datasetSha256) return unavailable;
  const current = new Map(intel.map(item => [item._id, item]));
  const meta = new Map();
  for (const row of prepared.rows) {
    if (!validateRow(row, current.get(row?.id)) || meta.has(row.id)) return unavailable;
    meta.set(row.id, row);
  }
  const settings = operationsConfig(prepared.operations, industries);
  if (!settings) return unavailable;
  return { ...settings, intel: intel.map(item => {
    const { id, sourceIds, originalUrl, ...details } = meta.get(item._id);
    return { ...item, ...details, originalUrl: sourceLink(originalUrl),
      sources: sourceIds ? item.sources.map((source, index) => ({ ...source, id: sourceIds[index] })) : item.sources };
  }) };
}

const displayFields = ['_id', 'admission', 'title', 'summary', 'detail', 'analysis', 'source', 'originalUrl', 'publishDate',
  'createdAt', 'ingestedDate', 'category', 'categoryL1', 'categoryL2', 'city', 'district', 'park', 'importance',
  'industries', 'briefDemoted', 'themeExcluded', 'rejected', 'isHidden',
  'isReverseExample', 'reviewStatus', 'publishTime', 'sources'];
function displayIntel(row) {
  const card = {};
  for (const key of displayFields) if (Object.prototype.hasOwnProperty.call(row, key)) card[key] = row[key];
  return card;
}

module.exports = { displayIntel, applyEnrichment, validateRow, operationsConfig, sourceLink };
