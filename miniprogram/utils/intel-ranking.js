'use strict';

const dayMs = 86400000;
const weights = {
  importance: { important: 100, normal: 60 },
  industry: { match: 15, maximum: 30 },
  role: {
    总行管理层: { 政策: 20, 同业: 20, 行业: -10 },
    研究员: { 政策: 5, 同业: 0, 行业: 20 },
    营销团队: { 政策: 5, 同业: 5, 行业: 15 }
  },
  city: { local: 10, nationwide: 5 },
  recency: [[1, 15], [3, 10], [7, 5]]
};

function dateNumber(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const parsed = new Date(date + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date
    ? parsed.getTime()
    : null;
}

function effectiveDate(item) {
  return dateNumber(item.ingestedDate) ?? dateNumber(item.publishDate);
}

function latestIntelDate(items) {
  let latest = null;
  for (const item of items) {
    const date = effectiveDate(item);
    if (date !== null && (latest === null || date > latest)) latest = date;
  }
  return latest;
}

function rankIntel(items, { industries, role, city }, latestDate, priority = {}) {
  const interests = [...new Set(industries)];
  return items.map(item => {
    const date = effectiveDate(item);
    const matches = interests.filter(label => item.industries.includes(label)).length;
    const industryScore = Math.min(weights.industry.maximum, matches * weights.industry.match);
    const cityScore = city === '全国' ? 0 : item.city === city ? weights.city.local
      : item.city === '全国' ? weights.city.nationwide : 0;
    const age = date === null || latestDate === null ? Infinity : (latestDate - date) / dayMs;
    const recencyScore = weights.recency.find(([withinDays]) => age >= 0 && age <= withinDays)?.[1] ?? 0;
    const priorityScore = Math.max(0, ...item.industries.map(label => priority[label] ?? 0));
    const score = priorityScore + (weights.importance[item.importance] ?? 0) + industryScore +
      (weights.role[role]?.[item.category] ?? 0) + cityScore + recencyScore;
    return { item, date: date ?? -Infinity, score };
  }).sort((a, b) => b.score - a.score || b.date - a.date ||
    (a.item._id < b.item._id ? -1 : a.item._id > b.item._id ? 1 : 0)
  ).map(({ item }) => item);
}

module.exports = { latestIntelDate, rankIntel };
