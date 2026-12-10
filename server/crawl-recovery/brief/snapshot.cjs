'use strict';
const { CATEGORIES, check, freeze, timestamp, syntheticRows, categoryOf, realCandidate, validContent, eligible } = require('./contracts.cjs');
const TIMEZONE = 'Asia/Shanghai';
const shanghaiDate = value => new Date(timestamp(value) + 8 * 3600000).toISOString().slice(0, 10);
function dayRange(date) {
  check(typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date), 'INVALID_DATE');
  const start = Date.parse(date + 'T00:00:00+08:00');
  check(Number.isFinite(start) && shanghaiDate(start) === date, 'INVALID_DATE');
  return freeze({ date, timezone: TIMEZONE, start, end: start + 86400000 });
}
function resolveDate(rows, requestedDate, options) {
  syntheticRows(rows, options);
  if (requestedDate !== undefined) return dayRange(requestedDate);
  const dates = rows.filter(realCandidate).map(r => timestamp(r.createdAt));
  check(dates.length, 'NO_REAL_DATA');
  return dayRange(shanghaiDate(Math.max(...dates)));
}
function statsFor(rows) {
  const byCategory = Object.fromEntries(CATEGORIES.map(c => [c, 0])), byIndustry = {};
  for (const row of rows) {
    const cat = categoryOf(row); if (CATEGORIES.includes(cat)) byCategory[cat]++;
    const industries = row.industries || [];
    check(Array.isArray(industries) && industries.every(x => typeof x === 'string' && x.length > 0 && !['__proto__','constructor','prototype'].includes(x)), 'INVALID_INDUSTRIES');
    // Legacy counts occurrences, including repeated industry tags; generic >= 8 excluded.
    if (industries.length < 8) for (const name of industries) byIndustry[name] = (Object.hasOwn(byIndustry,name) ? byIndustry[name] : 0) + 1;
  }
  const hotTracks = Object.entries(byIndustry).sort((a,b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).slice(0, 5).map(([name,count]) => ({ name, count }));
  return freeze({ total: rows.length, byCategory, byIndustry, hotTracks });
}
function inputSnapshot(rows, { date, complete = true, manual = false } = {}) {
  check(complete === true, 'INCOMPLETE_SNAPSHOT');
  const range = resolveDate(rows, date, { manual });
  const population = rows.filter(r => validContent(r) && timestamp(r.createdAt) >= range.start && timestamp(r.createdAt) < range.end);
  check(population.length > 0, 'NO_VALID_DATA');
  return freeze({ kind: 'BriefInputSnapshot', dataClass: 'SYNTHETIC', ...range,
    stats: statsFor(population), cards: structuredClone(population.filter(eligible)) });
}
function currentBrief(brief, rows) {
  return { ...brief, stats: statsFor(rows), unavailable: [] };
}
module.exports = { currentBrief, TIMEZONE, shanghaiDate, dayRange, resolveDate, statsFor, inputSnapshot };
