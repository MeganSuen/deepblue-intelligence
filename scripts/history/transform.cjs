'use strict';

const { createHash } = require('node:crypto');
const { categories, roles } = require('../../miniprogram/utils/config');
const { INDUSTRIES } = require('../../server/crawl-recovery/dictionary/interface.cjs');
const taxonomy = [...INDUSTRIES, '养老科技', '碳中和与绿色金融'];
const referenceTimeZone = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
const marker = /【AI ?分析[，,]仅供参考】/;
const confidential = /(?:客户|个人)(?:名单|身份证|手机号|账号)|仅限内部|不得外传|内部(?:审批|经营规则|客户资料|授信底稿)|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:ghp_|github_pat_|AKIA)[A-Za-z0-9_-]{12,}|(?<!\d)1[3-9]\d{9}(?!\d)|\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b|(?:AppSecret|access_token|api_key)\s*[:：=]\s*[\w./+-]{12,}/i;
const affiliation = /本行|我行|行内口径|本部门|内部考核/;
const externalLink = /(?:https?|wss?):\/\/|!\[[^\]]*\]\(/i;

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
    typeof row.sourcesDisplay === 'string' && (row.source === undefined || text(row.source));
  const fields = [row.title, row.summary, row.detail, row.sourcesDisplay, row.source,
    ...(sources ? row.sources.map(s => s.name) : [])].filter(text);
  return { status, valid: Boolean(valid), parts, category, publishDate, ingestedDate,
    sensitive: fields.some(value => confidential.test(value)), institutionView: fields.some(value => affiliation.test(value)),
    containsLink: fields.some(value => externalLink.test(value)) };
}

function safeText(value) {
  return text(value) && !confidential.test(value) && !affiliation.test(value) && !externalLink.test(value);
}

function projectIntel(row, found, review) {
  const analysis = review.analysis === undefined ? found.parts.analysis : review.analysis;
  const source = row.sourcesDisplay.trim() || row.sources.map(s => s.name).join('、') || row.source || '档案未记录来源';
  const fields = [row.title, row.summary, found.parts.detail, analysis, row.city, source, ...row.sources.map(s => s.name)];
  if (!fields.every(safeText)) return null;
  return {
    _id: row._id, admission: 'APPROVED_PRIVATE', category: found.category, city: row.city, industries: row.industries,
    importance: row.importance, title: row.title, summary: row.summary, detail: found.parts.detail, analysis,
    analysisEdited: review.analysis !== undefined,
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

function briefCategory(brief, category, rows, inspected, admitted, approval) {
  const featured = brief.featured?.[category];
  const pool = brief.pool?.[category];
  const card = brief.synthCards?.[category];
  const bullet = brief.briefBullets?.[category];
  const ids = (array, max) => Array.isArray(array) && array.length <= max &&
    new Set(array).size === array.length && array.every(id => typeof id === 'string' && idPattern.test(id));
  if (!ids(featured, 5) || !ids(pool, 10) || featured.some((id, i) => id !== pool[i])) return { result: 'REFERENCE_STRUCTURE' };
  if (featured.length === 0 && pool.length === 0 && card === null && bullet === '') return { result: 'EMPTY_ARCHIVE_CATEGORY' };
  for (const id of pool) {
    const row = rows.get(id);
    const info = inspected.get(id);
    if (!row || !info?.valid || info.status !== 'ELIGIBLE' || info.category !== category ||
        info.ingestedDate !== brief.date || row.briefDemoted === true || Object.hasOwn(row, 'isMockData')) {
      return { result: 'REFERENCE_CONFLICT' };
    }
  }
  if (!approval || approval.decision !== 'APPROVED_PRIVATE') return { result: 'UNREVIEWED_CARD' };
  if (!featured.length || !featured.every(id => admitted.has(id))) return { result: 'FEATURED_NOT_ADMITTED' };
  if (!object(card?.aiAnalysis) || !object(approval.roles ?? {})) return { result: 'CARD_TEXT_REVIEW' };
  const edits = approval.roles ?? {};
  if (Object.keys(edits).some(role => !roles.includes(role))) return { result: 'CARD_TEXT_REVIEW' };
  const aiAnalysis = Object.fromEntries(roles.map(role => [role, Object.hasOwn(edits, role) ? edits[role] : card.aiAnalysis[role]]));
  if (![card.title, card.summary, card.detail, bullet, ...Object.values(aiAnalysis)].every(safeText)) return { result: 'CARD_TEXT_REVIEW' };
  return {
    result: 'APPROVED_PRIVATE', featured, pool: pool.every(id => admitted.has(id)) ? pool : null,
    card: { title: card.title, summary: card.summary, detail: card.detail, aiAnalysis, editedRoles: Object.keys(edits) }, bullet
  };
}

function prepare(intel, briefs, review, sources, date) {
  if (review?.date !== date || !civilDate(date) || review?.schema !== 1 ||
      !['intel', 'brief'].every(key => typeof sources[key] === 'string' && /^[a-f0-9]{64}$/.test(sources[key]) &&
        review.sources?.[key] === sources[key]) || !object(review.intel) || !object(review.cards)) {
    throw new Error('PRIVATE_REVIEW_DOES_NOT_MATCH_INPUTS');
  }
  const rows = byId(intel, '_id');
  const archive = byId(briefs, 'date');
  const brief = archive.get(date);
  if (!brief) throw new Error('BRIEF_DATE_NOT_FOUND');
  if (Object.keys(review.intel).some(id => !rows.has(id)) || Object.keys(review.cards).some(c => !categories.includes(c))) {
    throw new Error('UNKNOWN_REVIEW_TARGET');
  }
  const inspected = new Map();
  const decisions = [];
  const admitted = new Map();
  for (const [id, row] of rows) {
    const info = inspect(row);
    inspected.set(id, info);
    const approval = Object.hasOwn(review.intel, id) ? review.intel[id] : null;
    const flags = [info.sensitive && 'POTENTIAL_SENSITIVE', info.institutionView && 'INSTITUTION_VIEW',
      info.containsLink && 'EMBEDDED_LINK'].filter(Boolean);
    let result = info.status;
    if (result === 'ELIGIBLE' && !info.valid) result = 'INVALID_FIELDS';
    if (result === 'ELIGIBLE') {
      result = 'NOT_REVIEWED';
      if (approval?.decision === 'APPROVED_PRIVATE') {
        const item = projectIntel(row, info, approval);
        result = item ? 'APPROVED_PRIVATE' : 'TEXT_REVIEW_REQUIRED';
        if (item) admitted.set(id, item);
      } else if (approval?.decision === 'HOLD') {
        result = 'REVIEW_HOLD';
      }
    }
    decisions.push({ id, result, flags, analysisEdited: admitted.get(id)?.analysisEdited === true });
  }
  const stats = statSnapshot(brief.stats);
  const groups = Object.fromEntries(categories.map(category =>
    [category, briefCategory(brief, category, rows, inspected, admitted, Object.hasOwn(review.cards, category) ? review.cards[category] : null)]));
  const archivedBrief = {
    date, stats, featured: Object.fromEntries(categories.map(c => [c, groups[c].featured ?? []])),
    pool: Object.fromEntries(categories.map(c => [c, groups[c].pool ?? null])),
    synthCards: Object.fromEntries(categories.map(c => [c, groups[c].card ?? null])),
    briefBullets: Object.fromEntries(categories.map(c => [c, groups[c].bullet ?? ''])),
    unavailable: categories.filter(c => !['APPROVED_PRIVATE', 'EMPTY_ARCHIVE_CATEGORY'].includes(groups[c].result))
  };
  const ordered = categories.flatMap(c => archivedBrief.featured[c]);
  const intelPreview = [...new Set([...ordered, ...admitted.keys()])].map(id => admitted.get(id));
  const version = 'sha256:' + hash(JSON.stringify([sources, date, review]));
  const manifest = { schema: 1, mode: 'HISTORICAL', version, date, sources, decisions,
    cards: Object.fromEntries(categories.map(c => [c, { result: groups[c].result, featured: brief.featured?.[c] ?? null,
      pool: brief.pool?.[c] ?? null, editedRoles: groups[c].card?.editedRoles ?? [] }])) };
  return { dataset: { mode: 'HISTORICAL', version, date, intel: intelPreview, brief: archivedBrief,
    industryTags: taxonomy.filter(tag => intel.some(r => Array.isArray(r.industries) && r.industries.includes(tag))) }, manifest };
}

module.exports = { archiveDate, hash, inspect, jsonLines, prepare, splitAnalysis, visibility };
