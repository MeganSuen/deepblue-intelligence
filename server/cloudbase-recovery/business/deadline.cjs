'use strict';
const c = require('./contracts.cjs');
const DAY = 86400000;
function validDate(value) {
  c.check(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value), 'INVALID_DEADLINE');
  const time = Date.parse(value + 'T00:00:00Z'); c.check(Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value, 'INVALID_DEADLINE'); return value;
}
function deadlineHint(hint, now) {
  c.check(Number.isSafeInteger(now) && now >= 0, 'INVALID_CLOCK');
  const base = new Date(now + 8 * 3600000), day = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate()));
  const value = hint === undefined || hint === null ? '' : c.text(hint, 32, 0).trim();
  if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(value)) { const [y, m, d] = value.split('-'); return validDate(y + '-' + m.padStart(2, '0') + '-' + d.padStart(2, '0')); }
  if (['本周', '本周内'].includes(value)) return new Date(day.getTime() + 7 * DAY).toISOString().slice(0, 10);
  c.check(['', '本月', '本月内', '本季度', '本季度内'].includes(value), 'INVALID_DEADLINE');
  const months = ['本月', '本月内'].includes(value) ? 1 : 3;
  const end = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + months, Math.min(day.getUTCDate(), end))).toISOString().slice(0, 10);
}
module.exports = { deadlineHint, validDate };
