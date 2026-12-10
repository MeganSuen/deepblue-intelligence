'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createBusiness } = require('../../miniprogram/utils/business-state');
const { categories } = require('../../miniprogram/utils/config');
const { latestIntelDate, rankIntel, geographyScore } = require('../../miniprogram/utils/intel-ranking');
const { regionScope, fromCityParks } = require('../../miniprogram/utils/intel-geography');

const settings = { city: '北京', district: '西城区', parks: ['示例园', '备选园'] };
const record = (_id, fields = {}) => ({ _id, city: '北京', district: '', park: '', category: '行业',
  industries: ['大模型'], title: _id, summary: '', publishDate: '2026-07-20', importance: 'normal', ...fields });
const national = record('national', { city: '全国', district: '西城区', park: '示例园' });
const multi = record('multi', { category: '政策', district: '海淀区、 西城区', park: '其他园、备选园； 示例园' });
const district = record('district', { district: '西城区', park: '示例园二期', industries: ['大模型', '养老科技'] });
const city = record('city', { district: '西城区新区', park: '示例园' });
const other = record('other', { city: '上海', district: '西城区', park: '示例园' });
const ids = rows => rows.map(row => row._id).sort();

test('the city and national pool retains all matching rows regardless of district and park preferences', () => {
  for (const [input, expected, fallback] of [
    [[national, multi, district, city, other], ['city', 'district', 'multi', 'national'], ''],
    [[national, district, city, other], ['city', 'district', 'national'], ''],
    [[national, city, other], ['city', 'national'], ''],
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
  assert.equal(core.request('intelPage', { page: 1, category: '行业' }).regionFallback, '');
  assert.equal(core.request('intelPage', { page: 1, category: '行业' }).total, 33);
  const theme = { theme: '养老科技' };
  assert.deepEqual(ids(core.request('listIntel', theme)), ['district']);
  assert.equal(core.request('intelPage', { page: 1, ...theme }).regionFallback, '');
  core.request('intelDetail', { id: district._id });
  assert.equal(core.request('intelPage', { page: 1, ...theme }).hasUnreadIntel, false);

  const filters = { search: '城市专题' };
  const first = core.request('intelPage', { ...filters, page: 1 });
  const second = core.request('intelPage', { ...filters, page: 2 });
  assert.equal(first.total, 31);
  assert.equal(second.regionFallback, '');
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

test('legacy geography uses a single exact regional contribution, with disambiguation for shared park names', () => {
  const directory = fromCityParks({ 北京: { 西城区: ['示例园', '备选园'], 东城区: ['示例园'] }, 上海: { 西城区: ['示例园'] } });
  const items = [
    record('tagged', { district: '西城区', park: '示例园、其他园' }),
    record('multi-tag', { district: '海淀区、 西城区', park: '其他园、备选园' }),
    record('district', { district: '西城区', park: '备选园二期' }),
    record('text-only', { district: '西城区', summary: '在备选园召开研讨会' }),
    record('wrong-district', { district: '东城区', park: '示例园' }),
    record('unlocated', { park: '示例园' }),
    record('composite-city', { city: '北京/苏州', district: '西城区', park: '备选园' }),
    national, other
  ];
  const rank = prefs => rankIntel(regionScope(items, prefs).rows, { ...prefs, industries: [] },
    latestIntelDate(items), {}, directory).map(row => row._id);
  assert.deepEqual(rank(settings), ['composite-city', 'multi-tag', 'tagged', 'district', 'text-only', 'national', 'unlocated', 'wrong-district']);
  assert.deepEqual(rank({ ...settings, district: '东城区' }).slice(0, 2), ['wrong-district', 'composite-city']);
});

test('ranking uses original +12 SASAC and +10 chain boosts and changes with user industry preferences', () => {
  const items = [
    record('regular'), record('industry-fit', { industries: ['生物医药'] }),
    record('chain'), record('sasac'), record('later', { publishDate: '2026-07-21' })
  ];
  const evidence = new Map([
    ['chain', { ingestedAt: Date.UTC(2026, 6, 20), chainHits: ['confirmed'] }],
    ['sasac', { ingestedAt: Date.UTC(2026, 6, 20), sasacHits: ['confirmed'] }]
  ]);
  const rank = industries => rankIntel(items, { city: '北京', industries }, latestIntelDate(items, evidence), {}, undefined, evidence)
    .map(row => row._id);
  assert.deepEqual(rank([]), ['sasac', 'chain', 'later', 'industry-fit', 'regular']);
  assert.deepEqual(rank(['生物医药']), ['industry-fit', 'sasac', 'chain', 'later', 'regular']);
});

test('complete city membership is independent of the stable three-city badge', () => {
  const { cityBadge } = require('../../miniprogram/utils/intel-geography');
  const item = record('four', { city: '北京市、上海/苏州，深圳、北京' });
  const original = item.city;
  const all = cityBadge(item, '全国');
  assert.match(all, /^[^、]+、[^、]+、[^、]+等$/);
  assert.equal(all, cityBadge({ ...item, city: '深圳、苏州、上海、北京' }, '全国'));
  for (const selected of ['北京', '深圳', '南京', '全国']) {
    assert.equal(regionScope([item], { city: selected }).rows.length, selected === '南京' ? 0 : 1);
    if (['北京','深圳'].includes(selected)) {
      assert.ok(cityBadge(item, selected).startsWith(selected + '、'));
      assert.equal(geographyScore(item, { city: selected }), 6);
    }
  }
  assert.equal(item.city, original);
  for (const [value, expected] of [['', ''], ['全国', '全国'], ['北京市', '北京'], ['北京、上海','上海、北京']]) {
    assert.equal(cityBadge({ ...item, city:value }, '上海'), expected);
  }
  assert.deepEqual(cityBadge({ ...item, city:'北京、上海、苏州' }, '上海').split('、').sort(), ['上海','北京','苏州'].sort());
  assert.equal(cityBadge({ ...item, city:original+'、杭州' }, '杭州').split('、').length, 3);
});

test('unknown has no territory penalty, conflicted tags cannot obtain a text bonus', () => {
  const unknown = record('a', { city: '' });
  assert.deepEqual(regionScope([unknown], settings).rows, []);
  assert.deepEqual(regionScope([unknown], {city:'全国'}).rows, [unknown]);
  assert.equal(geographyScore(unknown, settings), 0);
  const known = record('b');
  assert.deepEqual(rankIntel([known,unknown], {city:'全国',role:'总行管理层',industries:[]}, null), [unknown,known]);
  const directory = fromCityParks({ 北京:{ 西城区:[], 东城区:['示例园'] } });
  const conflict = record('x',{district:'西城区',park:'示例园',summary:'在示例园'});
  assert.equal(geographyScore(conflict, settings, directory), 6);
  assert.equal(geographyScore(conflict, {...settings,district:'东城区'}, directory), 6);
});
