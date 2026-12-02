'use strict';

const reasonLabels = Object.freeze({
  NOT_TECH_RELATED: '与科创无关',
  FACT_DISTORTION: '情报扭曲事实',
  MISCLASSIFIED: '情报分类错误',
  POOR_AI_WRITING: 'AI编写效果差',
  DUPLICATE: '重复内容',
  LOW_QUALITY: '整体质量差',
  OUT_OF_REGION: '辖区外内容',
  LOW_MATERIALITY: '价值不足',
  UNRELIABLE_SOURCE: '来源不可靠'
});
const statuses = ['pending', 'kept', 'rejected'];
const pageSize = 8;

function requireReview(ok, message) {
  if (!ok) throw new Error(message);
}

function initReview(records, reviewSession) {
  return { reviewSession, reviewRecords: new Map(records.map(record => [record._id, record])), reviews: new Map() };
}

function reviewStatus(state, id) {
  return state.reviews.get(id)?.reviewStatus || 'pending';
}

function listReview(state, { status = 'pending', search = '', page = 1 }) {
  requireReview(statuses.includes(status) && typeof search === 'string' && search.length <= 100 &&
    Number.isSafeInteger(page) && page > 0, '复核筛选条件无效');
  const counts = { pending: 0, kept: 0, rejected: 0 };
  const reasonCounts = Object.fromEntries(Object.keys(reasonLabels).map(code => [code, 0]));
  const query = search.trim().toLowerCase();
  const matching = [];
  for (const record of state.reviewRecords.values()) {
    const local = state.reviews.get(record._id);
    const current = reviewStatus(state, record._id);
    counts[current]++;
    for (const code of local?.rejectReasons || []) reasonCounts[code]++;
    if (current !== status ||
      ![record.title, record.summary, record.source].join(' ').toLowerCase().includes(query)) continue;
    matching.push(record);
  }
  const totalPages = Math.max(1, Math.ceil(matching.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const items = matching.slice((currentPage - 1) * pageSize, currentPage * pageSize).map(record => ({
    _id: record._id, title: record.title, summary: record.summary, source: record.source,
    category: record.category, date: record.publishDate,
    reasonText: (state.reviews.get(record._id)?.rejectReasons || []).map(code => reasonLabels[code]).join('、')
  }));
  return { counts, reasonCounts, items, totalPages, currentPage };
}

function reviewDetail(state, { id, status }) {
  const record = state.reviewRecords.get(id);
  const current = reviewStatus(state, id);
  requireReview(record && (status === undefined ? current !== 'rejected' : status === current), '此复核记录不存在或状态已更新');
  return { record, review: state.reviews.get(id) || { reviewStatus: 'pending' }, session: state.reviewSession };
}

function withholdBrief(brief, id, categories) {
  const affected = categories.filter(category =>
    brief.featured[category].includes(id) || brief.pool?.[category]?.includes(id));
  if (!affected.length) return brief;
  const next = {
    ...brief, featured: { ...brief.featured }, pool: { ...brief.pool },
    synthCards: { ...brief.synthCards }, briefBullets: { ...brief.briefBullets },
    reviewWithheld: [...(brief.reviewWithheld || []), ...affected]
  };
  for (const category of affected) {
    next.featured[category] = [];
    next.pool[category] = null;
    next.synthCards[category] = null;
    next.briefBullets[category] = '';
  }
  return next;
}

function applyReview(state, input, now, categories) {
  const { id, transition, expectedState, session, rejectReasons = [] } = input;
  requireReview(Object.keys(input).every(key => ['id', 'transition', 'expectedState', 'session', 'rejectReasons'].includes(key)),
    '复核参数无效');
  requireReview(state.reviewRecords.has(id), '此复核记录不存在');
  const current = reviewStatus(state, id);
  requireReview(session === state.reviewSession && current === expectedState, '复核状态已更新，请重新打开');
  requireReview((transition === 'kept' && current === 'pending') ||
    (transition === 'rejected' && (current === 'pending' || current === 'kept')), '此复核操作不可重复');
  requireReview(Array.isArray(rejectReasons) && rejectReasons.length <= 9 &&
    new Set(rejectReasons).size === rejectReasons.length &&
    Array.from(rejectReasons).every(code => typeof code === 'string' && Object.prototype.hasOwnProperty.call(reasonLabels, code)) &&
    (transition === 'rejected' || rejectReasons.length === 0), '拒绝原因无效');

  const patch = { reviewStatus: transition, reviewedAt: now };
  const reviews = new Map(state.reviews);
  if (transition === 'kept') {
    reviews.set(id, patch);
    return { ...state, reviews };
  }
  reviews.set(id, { ...patch, rejected: true, isReverseExample: true, rejectReasons: [...rejectReasons] });
  const favorites = new Set(state.favorites);
  favorites.delete(id);
  return {
    ...state, reviews, favorites,
    intel: state.intel.filter(item => item._id !== id),
    briefs: Object.fromEntries(Object.entries(state.briefs).map(([date, brief]) => [date, withholdBrief(brief, id, categories)])),
    leads: state.leads.map(lead => lead.sourceIntelId === id ? { ...lead, sourceInvalidated: true } : lead),
    todos: state.todos.map(todo => todo.sourceIntelId === id ? { ...todo, sourceInvalidated: true } : todo),
    pendingIntel: state.pendingIntel === id ? null : state.pendingIntel
  };
}

module.exports = { reasonLabels, initReview, listReview, reviewDetail, applyReview };
