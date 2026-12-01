'use strict';

const { createHash } = require('node:crypto');
const { categories, roles } = require('../../miniprogram/utils/config');
const { INDUSTRIES } = require('../../server/crawl-recovery/dictionary/interface.cjs');
const taxonomy = [...INDUSTRIES, '养老科技', '碳中和与绿色金融'];
const referenceTimeZone = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
const marker = /【AI ?分析[，,]仅供参考】/;
const confidential = /仅限内部|不得外传|【(?:内部专用|内部资料)】|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:ghp_|github_pat_|AKIA)[A-Za-z0-9_-]{12,}|(?:AppSecret|access_token|api_key)\s*[:：=]\s*[\w./+-]{12,}|(?:个人|客户)(?:身份证号?|手机号|账号)\s*[:：=]\s*\d{6,}/i;

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.trim().length > 0;
const count = value => Number.isSafeInteger(value) && value >= 0;

function jsonLines(bytes, kind) {
  const rows = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trimEnd().split(/\r?\n/);
  return rows.map((line, index) => {
    try {
      const value = JSON.parse(line);
      if (object(value)) return value;
    } catch {}
    throw new Error(kind + '_JSONL_INVALID_LINE_' + (index + 1));
  });
}

function byId(rows, field) {
  const index = new Map();
  for (const row of rows) {
    const id = row[field];
    if (typeof id !== 'string' || !idPattern.test(id) || index.has(id)) throw new Error('INVALID_OR_DUPLICATE_ID');
    index.set(id, row);
  }
  return index;
}

function civilDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return false;
  const ms = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

function archiveDate(value) {
  if (object(value)) {
    if (Object.keys(value).length !== 1 || !Object.hasOwn(value, '$date')) return null;
    value = value.$date;
  }
  if (Number.isSafeInteger(value)) return value >= 0 && value <= 8640000000000000 ? referenceTimeZone.format(value) : null;
  if (typeof value !== 'string' || !civilDate(value.slice(0, 10))) return null;
  if (value.length === 10) return value;
  const match = /^\d{4}-\d\d-\d\d[T ](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(Z|[+-]\d\d:\d\d)?$/.exec(value);
  if (!match) return null;
  if (!match[1]) return value.slice(0, 10);
  const ms = Date.parse(value.replace(' ', 'T'));
  return Number.isFinite(ms) ? referenceTimeZone.format(ms) : null;
}

function visibility(row) {
  if (row.rejected === true || row.reviewStatus === 'rejected' || row.isReverseExample === true ||
      row.isHidden === true || row.deleted === true) return 'REJECTED_OR_HIDDEN';
  const flags = ['isReverseExample', 'isHidden', 'deleted', 'isMockData', 'briefDemoted', 'themeExcluded', 'synthetic', 'mock'];
  if (row.published !== true || row.rejected !== false || !['pending', 'kept'].includes(row.reviewStatus) ||
      row.status !== undefined || row.isMockData === true || row.synthetic === true || row.mock === true ||
      flags.some(field => row[field] !== undefined && typeof row[field] !== 'boolean')) return 'AMBIGUOUS_STATUS';
  return 'ELIGIBLE';
}

function splitAnalysis(detail) {
  if (typeof detail !== 'string') return null;
  const segments = detail.split(marker).map(segment => segment.trim());
  return segments.length === 2 && segments.every(text) ? { detail: segments[0], analysis: segments[1] } : null;
}

function inspect(row) {
  const status = visibility(row);
  const category = row.categoryL1 || row.category;
  const publishDate = archiveDate(row.publishTime);
  const ingestedDate = archiveDate(row.createdAt);
  const parts = splitAnalysis(row.detail);
  const sources = Array.isArray(row.sources) && row.sources.every(s => object(s) && text(s.id) && text(s.name));
  const valid = typeof row.publishTime === 'string' && categories.includes(category) && (!row.category || row.category === category) &&
    ['important', 'normal'].includes(row.importance) && [row.title, row.summary, row.city].every(text) &&
    Array.isArray(row.industries) && row.industries.every(tag => taxonomy.includes(tag)) &&
    new Set(row.industries).size === row.industries.length && publishDate && ingestedDate && parts && sources &&
    typeof row.sourcesDisplay === 'string' && (row.source === undefined || text(row.source)) &&
    (row.categoryL2 === undefined || typeof row.categoryL2 === 'string');
  const fields = [row.title, row.summary, row.detail, row.sourcesDisplay, row.source, row.city, row.categoryL2,
    ...(sources ? row.sources.map(s => s.name) : [])].filter(text);
  return { status, valid: Boolean(valid), parts, category, publishDate, ingestedDate,
    sensitive: fields.some(value => confidential.test(value)) };
}

function projectIntel(row, found) {
  const source = row.sourcesDisplay.trim() || row.sources.map(s => s.name).join('、') || row.source || '档案未记录来源';
  return {
    _id: row._id, admission: 'APPROVED_PRIVATE', category: found.category, categoryL2: row.categoryL2,
    city: row.city, industries: row.industries, importance: row.importance,
    title: row.title, summary: row.summary, detail: found.parts.detail, analysis: found.parts.analysis,
    publishDate: found.publishDate, publishTime: row.publishTime, createdAt: row.createdAt, ingestedDate: found.ingestedDate,
    source, sources: row.sources.map(({ name }) => ({ name })),
    briefDemoted: row.briefDemoted === true, themeExcluded: row.themeExcluded === true
  };
}

function statSnapshot(stats) {
  if (!object(stats) || !count(stats.total) || !object(stats.byCategory) || !object(stats.byIndustry) ||
      Object.keys(stats.byCategory).length !== categories.length ||
      !categories.every(category => count(stats.byCategory[category])) ||
      categories.reduce((total, category) => total + stats.byCategory[category], 0) !== stats.total ||
      !Object.entries(stats.byIndustry).every(([tag, n]) => taxonomy.includes(tag) && count(n)) ||
      !Array.isArray(stats.hotTracks) || !stats.hotTracks.every(t =>
        object(t) && taxonomy.includes(t.name) && count(t.count) && stats.byIndustry[t.name] === t.count)) {
    throw new Error('BRIEF_STATS_INVALID');
  }
  return { total: stats.total, byCategory: stats.byCategory, byIndustry: stats.byIndustry,
    hotTracks: stats.hotTracks.map(({ name, count }) => ({ name, count })) };
}

function briefCategory(brief, category, rows, inspected, admitted) {
  const featured = brief.featured?.[category];
  const pool = brief.pool?.[category];
  const card = brief.synthCards?.[category];
  const bullet = brief.briefBullets?.[category];
  const ids = (array, max) => Array.isArray(array) && array.length <= max &&
    new Set(array).size === array.length && array.every(id => typeof id === 'string' && idPattern.test(id));
  if (!ids(featured, 5) || !ids(pool, 10) || featured.some((id, i) => id !== pool[i])) return { result: 'REFERENCE_STRUCTURE' };
  if (featured.length === 0 && pool.length === 0 && card === null && bullet === '') {
    return { result: 'EMPTY_ARCHIVE_CATEGORY', featured, pool, card, bullet };
  }
  for (const id of pool) {
    const row = rows.get(id);
    const info = inspected.get(id);
    if (!row || !info?.valid || info.status !== 'ELIGIBLE' || info.category !== category ||
        info.ingestedDate !== brief.date || row.briefDemoted === true || Object.hasOwn(row, 'isMockData')) {
      return { result: 'REFERENCE_CONFLICT' };
    }
  }
  if (!featured.length || !featured.every(id => admitted.has(id))) return { result: 'FEATURED_NOT_ADMITTED' };
  if (!object(card?.aiAnalysis)) return { result: 'CARD_TEXT_INVALID' };
  const aiAnalysis = Object.fromEntries(roles.map(role => [role, card.aiAnalysis[role]]));
  const fields = [card.title, card.summary, card.detail, bullet, ...Object.values(aiAnalysis)];
  if (!fields.every(text)) return { result: 'CARD_TEXT_INVALID' };
  if (fields.some(value => confidential.test(value))) return { result: 'SENSITIVE_CONTENT' };
  return {
    result: 'APPROVED_PRIVATE', featured, pool: pool.every(id => admitted.has(id)) ? pool : null,
    card: { title: card.title, summary: card.summary, detail: card.detail, aiAnalysis }, bullet
  };
}

function prepare(intel, briefs, sources) {
  if (!sources || !['intel', 'brief'].every(key => typeof sources[key] === 'string' && /^[a-f0-9]{64}$/.test(sources[key]))) {
    throw new Error('INVALID_INPUT_FINGERPRINTS');
  }
  const rows = byId(intel, '_id');
  const archive = byId(briefs, 'date');
  const dates = [...archive.keys()].sort();
  if (!dates.length || !dates.every(civilDate)) throw new Error('INVALID_BRIEF_DATES');
  const inspected = new Map();
  const decisions = [];
  const admitted = new Map();
  for (const [id, row] of rows) {
    const info = inspect(row);
    inspected.set(id, info);
    let result = info.status;
    if (result === 'ELIGIBLE') {
      if (!info.valid) result = 'INVALID_FIELDS';
      else if (info.sensitive) result = 'SENSITIVE_CONTENT';
      else {
        admitted.set(id, projectIntel(row, info));
        result = 'APPROVED_PRIVATE';
      }
    }
    decisions.push({ id, result });
  }
  const cards = {};
  const snapshots = {};
  for (const date of dates) {
    const brief = archive.get(date);
    const stats = statSnapshot(brief.stats);
    const groups = Object.fromEntries(categories.map(category =>
      [category, briefCategory(brief, category, rows, inspected, admitted)]));
    snapshots[date] = {
      date, stats, featured: Object.fromEntries(categories.map(c => [c, groups[c].featured ?? []])),
      pool: Object.fromEntries(categories.map(c => [c, groups[c].pool ?? null])),
      synthCards: Object.fromEntries(categories.map(c => [c, groups[c].card ?? null])),
      briefBullets: Object.fromEntries(categories.map(c => [c, groups[c].bullet ?? ''])),
      unavailable: categories.filter(c => !['APPROVED_PRIVATE', 'EMPTY_ARCHIVE_CATEGORY'].includes(groups[c].result))
    };
    cards[date] = Object.fromEntries(categories.map(c => [c, { result: groups[c].result }]));
  }
  const date = dates.at(-1);
  const version = 'sha256:' + hash(JSON.stringify([2, sources.intel, sources.brief]));
  const manifest = { schema: 2, mode: 'HISTORICAL', version, date, sources, decisions, cards };
  return { dataset: { mode: 'HISTORICAL', version, date, intel: [...admitted.values()], briefs: snapshots,
    industryTags: taxonomy.filter(tag => intel.some(r => Array.isArray(r.industries) && r.industries.includes(tag))) }, manifest };
}

module.exports = { archiveDate, hash, inspect, jsonLines, prepare, splitAnalysis, visibility };
