'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createBusiness } = require('../../miniprogram/utils/business-state');
const { categories } = require('../../miniprogram/utils/config');
const { regionScope } = require('../../miniprogram/utils/intel-geography');

const settings = { city: '北京', district: '西城区', parks: ['示例园', '备选园'] };
const record = (_id, fields = {}) => ({ _id, city: '北京', district: '', park: '', category: '行业',
  industries: ['大模型'], title: _id, summary: '', publishDate: '2026-07-20', importance: 'normal', ...fields });
const national = record('national', { city: '全国', district: '西城区', park: '示例园' });
const multi = record('multi', { category: '政策', district: '海淀区、 西城区', park: '其他园、备选园； 示例园' });
const district = record('district', { district: '西城区', park: '示例园二期', industries: ['大模型', '养老科技'] });
const city = record('city', { district: '西城区新区', park: '示例园' });
const other = record('other', { city: '上海', district: '西城区', park: '示例园' });
const ids = rows => rows.map(row => row._id).sort();

test('region scope uses exact existing labels, with national rows at every level', () => {
  for (const [input, expected, fallback] of [
    [[national, multi, district, city, other], ['multi', 'national'], ''],
    [[national, district, city, other], ['district', 'national'], 'district'],
    [[national, city, other], ['city', 'national'], 'city'],
    [[national, other], ['national'], 'national'],
    [[other], [], 'national']
  ]) {
    const { rows, regionFallback } = regionScope(input, settings);
    assert.deepEqual(ids(rows), expected);
    assert.equal(regionFallback, fallback);
  }
  assert.deepEqual(ids(regionScope([national, city, other], { ...settings, city: '全国' }).rows), ['city', 'national', 'other']);
});

test('search, category and theme select geography before pagination and share unread scope', () => {
  const cityResults = Array.from({ length: 31 }, (_, i) => record('city-search-' + i, {
    district: '海淀区', title: '城市专题 ' + i
  }));
  const rejected = record('rejected', { district: '西城区', park: '示例园', title: '城市专题', rejected: true });
  const excluded = record('theme-excluded', { ...multi, _id: 'theme-excluded', themeExcluded: true, industries: ['养老科技'] });
  const dataset = { mode: 'SYNTHETIC', date: '2026-07-20', leads: [], todos: [],
    intel: [national, multi, district, ...cityResults, other, rejected, excluded],
    brief: { featured: Object.fromEntries(categories.map(name => [name, []])) } };
  const core = createBusiness({ dataset, agent: { reset() {} }, cityParks: { 北京: { 西城区: settings.parks } },
    preparedEnrichment: { priority: {}, themes: [{ industry: '养老科技', label: '测试热点' }] } });
  core.request('saveSettings', settings);
  assert.equal(core.request('intelPage', { page: 1, category: '行业' }).regionFallback, 'district');
  assert.deepEqual(ids(core.request('listIntel', { category: '行业' })), ['district', 'national']);
  const theme = { theme: '养老科技' };
  assert.deepEqual(ids(core.request('listIntel', theme)), ['district']);
  assert.equal(core.request('intelPage', { page: 1, ...theme }).regionFallback, 'district');
  core.request('intelDetail', { id: district._id });
  assert.equal(core.request('intelPage', { page: 1, ...theme }).hasUnreadIntel, false);

  const filters = { search: '城市专题' };
  const first = core.request('intelPage', { ...filters, page: 1 });
  const second = core.request('intelPage', { ...filters, page: 2 });
  assert.equal(first.total, 31);
  assert.equal(second.regionFallback, 'city');
  assert.equal(first.regionFallback, second.regionFallback);
  assert.deepEqual(ids([...first.rows, ...second.rows]), ids(core.request('listIntel', filters)));
  for (const row of first.rows) core.request('intelDetail', { id: row._id });
  assert.equal(core.request('intelPage', { ...filters, page: 1 }).hasUnreadIntel, true);
  core.request('intelDetail', { id: second.rows[0]._id });
  assert.equal(core.request('intelPage', { ...filters, page: 1 }).hasUnreadIntel, false);
  assert.equal(core.request('hasUnreadIntel', filters), false);
  assert.equal(core.request('hasUnreadIntel'), true);
  const saved = core.request('settings');
  assert.deepEqual({ city: saved.city, district: saved.district, parks: saved.parks }, settings);
});
