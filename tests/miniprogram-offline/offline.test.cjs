'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');
const mini = path.join(root, 'miniprogram');
const activeDataset = path.join(mini, 'demo-data/active-dataset.js');
const activeMarketing = path.join(mini, 'demo-data/active-marketing.js');
const activeEnrichment = path.join(mini, 'demo-data/active-enrichment.js');
const legacyMarketing = path.join(mini, 'demo-data/active-legacy-marketing.js');
const names = ['intel', 'brief', 'source', 'marketing', 'profile', 'review', 'favorites', 'about'];
const routes = names.map(name => 'pages/' + name + '/' + name);
const read = rel => fs.readFileSync(path.join(mini, rel), 'utf8');
const config = JSON.parse(read('app.json'));
const nativeMethods = [
  'getWindowInfo', 'getMenuButtonBoundingClientRect', 'createSelectorQuery',
  'showToast', 'showModal', 'navigateTo', 'switchTab', 'navigateBack', 'setClipboardData'
];
const nativeElements = new Set(['page-meta', 'view', 'block', 'text', 'image', 'input', 'scroll-view', 'picker', 'textarea', 'template']);
const directions = new Set(['browse', 'back', 'tab']);

function modulePath(parent, request) {
  assert.match(request, /^\.\.?\/[a-zA-Z0-9/.-]+$/);
  const candidate = path.resolve(path.dirname(parent), request);
  const file = candidate.endsWith('.js') ? candidate : candidate + '.js';
  assert(file.startsWith(mini + path.sep), 'Module escaped the mini program');
  assert([activeDataset, activeMarketing, activeEnrichment, legacyMarketing].includes(file) || fs.statSync(file).isFile(), 'Missing local module ' + request);
  return file;
}

function harness(datasetOverride, marketingOverride, clock = Date, enrichmentOverride, legacyOverride) {
  const modules = new Map();
  const definitions = new Map();
  const calls = [];
  const forbidden = [];
  const stack = ['/' + routes[0]];
  let app, loadingPage;
  const actions = {
    getWindowInfo: () => ({ statusBarHeight: 24, windowHeight: 800 }),
    getMenuButtonBoundingClientRect: () => ({ bottom: 64 }),
    createSelectorQuery() {
      const selected = [];
      const query = {
        in: () => query,
        select(selector) {
          selected.push(selector);
          return { boundingClientRect: () => query };
        },
        exec(callback) {
          callback(selected.map(selector => selector === '.page-header' ? { bottom: 112 } : { height: 240 }));
        }
      };
      return query;
    },
    setClipboardData({ data }) { calls.push({ kind: 'clipboard', data }); },
    showToast({ title }) { calls.push({ kind: 'toast', title }); },
    showModal({ success }) { calls.push({ kind: 'modal' }); success({ confirm: true }); },
    navigateTo({ url }) { record('browse', url); stack.push(url); },
    switchTab({ url }) { record('tab', url); stack.splice(0, stack.length, url); },
    navigateBack({ delta }) { assert.equal(delta, 1); stack.pop(); record('back', stack.at(-1)); }
  };
  const wx = new Proxy(actions, {
    get(target, key) {
      if (!Object.hasOwn(target, key)) {
        forbidden.push(key);
        throw new Error('Forbidden native capability ' + String(key));
      }
      return target[key];
    }
  });
  function record(kind, url) {
    assert(directions.has(kind));
    const [route] = url.split('?');
    assert(routes.includes(route.slice(1)));
    if (kind === 'tab') assert(config.tabBar.list.some(item => '/' + item.pagePath === route));
    calls.push({ kind, url });
  }

  const context = vm.createContext({
    wx, Date: clock, App(definition) { app = definition; },
    Page(definition) { definitions.set(loadingPage, definition); },
    getCurrentPages: () => stack.slice()
  }, { codeGeneration: { strings: false, wasm: false } });

  function load(file) {
    if (modules.has(file)) return modules.get(file).exports;
    if (file === legacyMarketing && legacyOverride === undefined) throw new Error('Missing legacy marketing fixture');
    if (file === activeEnrichment && enrichmentOverride === undefined) throw new Error('Missing local enrichment fixture');
    if (file === activeMarketing && marketingOverride === undefined) throw new Error('Missing local marketing fixture');
    const source = file === activeDataset
      ? datasetOverride ? 'module.exports = ' + JSON.stringify(datasetOverride)
        : "module.exports = { ...require('./fixtures'), mode: 'SYNTHETIC' };"
      : file === activeMarketing ? 'module.exports = ' + JSON.stringify(marketingOverride) : file === activeEnrichment ? 'module.exports = ' + JSON.stringify(enrichmentOverride) : file === legacyMarketing ? 'module.exports = ' + JSON.stringify(legacyOverride) : fs.readFileSync(file, 'utf8');
    const module = { exports: {} };
    modules.set(file, module);
    const factory = new vm.Script('(function(require,module,exports){\n' + source + '\n})', { filename: file }).runInContext(context);
    factory(request => load(modulePath(file, request)), module, module.exports);
    return module.exports;
  }

  load(path.join(mini, 'app.js'));
  assert(app && typeof app.onLaunch === 'function');
  app.onLaunch();
  const api = load(path.join(mini, 'utils/api.js'));
  const adapter = load(path.join(mini, 'utils/restore-demo-adapter.js'));

  function definition(name) {
    assert(names.includes(name));
    loadingPage = name;
    load(path.join(mini, 'pages', name, name + '.js'));
    return definitions.get(name);
  }

  function page(name, options) {
    const source = definition(name);
    assert(source, 'Page did not register ' + name);
    const instance = { ...source, data: plain(source.data),
      setData(patch, callback) {
        Object.assign(this.data, plain(patch));
        if (callback) callback();
      } };
    if (instance.onLoad) instance.onLoad(options);
    if (instance.onShow) instance.onShow();
    if (instance.onReady) instance.onReady();
    return instance;
  }

  return { calls, forbidden, app, api, adapter, page, definition, wx,
    input: value => vm.runInContext('JSON.parse(' + JSON.stringify(JSON.stringify(value)) + ')', context) };
}

function plain(value) { return JSON.parse(JSON.stringify(value)); }
function tap(data = {}) { return { currentTarget: { dataset: data } }; }
function input(value, data) { return { ...tap(data), detail: { value } }; }
function partText(parts) { return parts.map(part => part.text).filter(Boolean).join(' '); }
function lastCall(h, kind) { return h.calls.filter(call => call.kind === kind).at(-1); }

function inspectTemplate(name, definition) {
  const filename = 'pages/' + name + '/' + name + '.wxml';
  const value = read(filename).replace(/<include\s+src="([^"]+)"\s*\/>/g, (tag, include) => {
    assert.equal(include, '../../templates/intel-detail.wxml');
    checkAsset(path.join(mini, filename), include);
    return read('templates/intel-detail.wxml');
  }).replace(/<!--[\s\S]*?-->/g, '');
  const stack = [];
  let count = 0;
  for (const [, closing, element, attrs] of value.matchAll(/<(\/?)([a-z][\w-]*)\b((?:[^<>'"]|"[^"]*"|'[^']*')*)>/g)) {
    assert(nativeElements.has(element), 'Unapproved WXML element ' + element);
    if (closing) {
      assert.equal(stack.pop(), element, 'WXML tree is unbalanced in ' + name);
      continue;
    }
    if (!attrs.trimEnd().endsWith('/')) stack.push(element);
    for (const [, attribute, handler] of attrs.matchAll(/\b((?:bind|catch|capture-bind|capture-catch):?[a-z-]+)(?:\s*=\s*"([^"]*)")?/g)) {
      assert(handler && typeof definition[handler] === 'function', name + ' has invalid ' + attribute + ' handler');
      count++;
    }
    assert.doesNotMatch(attrs, /\bopen-type\s*=/);
  }
  assert.deepEqual(stack, [], 'WXML tree is unbalanced in ' + name);
  assert(count > 0, 'No page events inspected in ' + name);
  return value;
}

function checkAsset(filename, specifier) {
  const resolved = specifier.startsWith('/') ? path.join(mini, specifier.slice(1)) : path.resolve(path.dirname(filename), specifier);
  assert(resolved.startsWith(mini + path.sep) && fs.statSync(resolved).isFile(), 'Missing local resource ' + specifier);
}

test('app registers eight pages, including favorites, about and review, and retains three tabs', () => {
  assert.deepEqual(config.pages, routes);
  assert.equal(config.window.navigationBarTitleText, '科技金融情报智能体');
  assert.deepEqual(config.tabBar.list.map(item => item.pagePath), [routes[0], routes[3], routes[4]]);
  const files = new Set();
  for (const name of names) for (const ext of ['js', 'json', 'wxml', 'wxss']) files.add('pages/' + name + '/' + name + '.' + ext);
  for (const file of ['app.js', 'app.json', 'app.wxss', 'sitemap.json']) files.add(file);
  for (const rel of files) assert(fs.statSync(path.join(mini, rel)).isFile());
  for (const item of config.tabBar.list) for (const key of ['iconPath', 'selectedIconPath']) {
    checkAsset(path.join(mini, 'app.json'), item[key]);
    assert.deepEqual([...fs.readFileSync(path.join(mini, item[key])).subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  }
  assert.deepEqual(JSON.parse(read(config.sitemapLocation)).rules, [{ action: 'disallow', page: '*' }]);
  const project = JSON.parse(fs.readFileSync(path.join(root, 'project.config.json'), 'utf8'));
  assert.equal(project.appid, 'touristappid');
  assert.equal(project.miniprogramRoot, 'miniprogram/');
  assert.equal(project.compileType, 'miniprogram');
  assert(!Object.hasOwn(project, 'cloudfunctionRoot'));
});

test('all native WXML events match page methods and resource dependencies resolve locally', () => {
  const h = harness();
  for (const name of names) {
    const xml = inspectTemplate(name, h.definition(name));
    const xmlPath = path.join(mini, 'pages', name, name + '.wxml');
    for (const [, specifier] of xml.matchAll(/\bsrc="([^"]+)"/g)) {
      if (specifier.startsWith('{{')) assert(['{{brandLogo}}', '{{emptyImage}}', '{{briefVM.background}}', '{{starIcon}}', '{{aboutIcon}}'].includes(specifier));
      else checkAsset(xmlPath, specifier);
    }
    assert(read('pages/' + name + '/' + name + '.wxss').trim());
  }
  for (const rel of ['app.wxss', ...names.map(name => 'pages/' + name + '/' + name + '.wxss')]) {
    for (const [, specifier] of read(rel).matchAll(/(?:url\(\s*|@import\s+)['"]?([^'"\s);]+)/g)) {
      checkAsset(path.join(mini, rel), specifier);
    }
  }
  assert.deepEqual(h.forbidden, []);
});

test('app launch is synthetic, performs no native I/O, and relaunch resets all changes', () => {
  const h = harness();
  assert.equal(h.app.globalData.runMode, 'SYNTHETIC');
  assert.deepEqual(h.calls, []);
  h.api.saveSettings(h.input({ city: '上海', role: '研究员', industries: ['集成电路'] }));
  h.api.intelDetail('intel-policy-1');
  h.api.adoptLead('lead-chip');
  h.api.navigate('intel', 'intel-industry-1');
  h.app.onLaunch();
  assert.deepEqual(plain(h.api.settings()), { city: '全国', district: '', parks: [], role: '总行管理层', industries: [], nickname: '' });
  assert.equal(h.api.listIntel().some(row => row.isRead), false);
  assert.equal(h.api.listLeads().length, 2);
  assert.equal(h.api.listTodos().length, 2);
  assert.equal(h.api.consumeIntelSelection(), null);
  assert.deepEqual(h.forbidden, []);
});

test('intel filters categories, importance, search and industries and opens a detail', () => {
  const h = harness();
  const page = h.page('intel');
  assert.equal(page.data.totalPages, 2);
  assert.equal(page.data.briefVM.total, 7);
  page.onNextPage();
  assert.equal(page.data.intelList.length, 1);
  page.onCategoryTap(tap({ cat: '同业' }));
  assert(page.data.intelList.length > 0 && page.data.intelList.every(item => item.category === '同业'));
  page.onCategoryTap(tap({ cat: '只看重要' }));
  assert(page.data.intelList.length > 0 && page.data.intelList.every(item => item.importance === 'important'));
  page.onSearchInput(input('中试'));
  assert.deepEqual(page.data.intelList.map(item => item._id), ['intel-industry-1']);
  page.onIntelTap(tap({ id: 'intel-industry-1' }));
  assert.equal(page.data.showDetail, true);
  assert(page.data.detailParts.length > 0 && page.data.detailAiParts.length > 0);
  assert.equal(page.data.intelList[0].isRead, true);
  page.closeDetail();
  assert.equal(page.data.showDetail, false);
  page.onSearchInput(input(''));
  page.onThemeTap(tap({ theme: '人工智能' }));
  assert(page.data.intelList.length > 0 && page.data.intelList.every(item => item.industries.includes('人工智能')));
  page.onBriefTap();
  assert.equal(lastCall(h, 'browse').url, '/pages/brief/brief');
});

test('brief shows three synthetic categories and switches the role analysis in the same card', () => {
  const h = harness();
  h.page('intel').onBriefTap();
  const page = h.page('brief');
  assert.deepEqual(page.data.vm.cards.map(card => card.cat), ['政策', '同业', '行业']);
  page.onSynthTap(tap({ cat: '政策' }));
  const first = partText(page.data.dpAiParts);
  assert.equal(page.data.showDetail, true);
  assert.match(page.data.dpRoleNote, /总行管理层/);
  page.onRoleChange(input('1'));
  assert.equal(page.data.role, '研究员');
  assert.notEqual(partText(page.data.dpAiParts), first);
  assert.match(page.data.dpRoleNote, /研究员/);
  page.onRoleChange(input('2'));
  assert.equal(page.data.role, '营销团队');
  assert.match(page.data.dpRoleNote, /营销团队/);
  assert.equal(h.api.settings().role, '营销团队');
  assert.equal(page.data.dpTitle, page.data.vm.cards[0].title);
});

test('brief source links open only the selected category and source detail', () => {
  const h = harness();
  h.page('intel').onBriefTap();
  const brief = h.page('brief');
  brief.onOpenSource(tap({ cat: '同业' }));
  assert.equal(lastCall(h, 'browse').url, '/pages/source/source?cat=' + encodeURIComponent('同业'));
  const source = h.page('source', { cat: '同业' });
  const items = source.data.list.map(item => item._id);
  assert.deepEqual(items, plain(h.api.brief().featured.同业));
  source.onIntelTap(tap({ id: 'intel-policy-1' }));
  assert.equal(source.data.showDetail, false);
  source.onIntelTap(tap({ id: items[0] }));
  assert.equal(source.data.detailItem.category, '同业');
  source.closeDetail();
  source.onBack();
  assert.equal(lastCall(h, 'back').url, '/pages/brief/brief');
  assert(h.page('source', { cat: '其他' }).data.sourceError);
});

test('brief source navigation handles the raw encoded query for every category', () => {
  const h = harness();
  h.page('intel').onBriefTap();
  const brief = h.page('brief');
  const featured = plain(h.api.brief().featured);
  const prefix = '/pages/source/source?cat=';

  for (const category of ['政策', '同业', '行业']) {
    const expected = featured[category];
    brief.onOpenSource(tap({ cat: category }));
    const { url } = lastCall(h, 'browse');
    assert.equal(url, prefix + encodeURIComponent(category));
    // WeChat passes the raw percent-encoded option to onLoad.
    const source = h.page('source', { cat: url.slice(prefix.length) });
    assert.equal(source.data.cat, category);
    assert.equal(source.data.sourceError, '');
    assert.equal(source.data.list.length, brief.data.vm.cards.find(card => card.cat === category).count);
    assert.deepEqual(source.data.list.map(item => item._id), expected);

    const otherCategory = Object.keys(featured).find(name => name !== category);
    source.onIntelTap(tap({ id: featured[otherCategory][0] }));
    assert.equal(source.data.showDetail, false);
    assert.equal(source.data.detailItem, null);
    source.onIntelTap(tap({ id: expected[0] }));
    assert.equal(source.data.showDetail, true);
    assert.equal(source.data.detailItem._id, expected[0]);
    assert.equal(source.data.detailItem.category, category);
    source.closeDetail();
    assert.equal(source.data.showDetail, false);
    source.onBack();
    assert.equal(lastCall(h, 'back').url, '/pages/brief/brief');

    const direct = h.page('source', { cat: category });
    assert.equal(direct.data.cat, category);
    assert.deepEqual(direct.data.list.map(item => item._id), expected);
  }
});

test('brief source navigation rejects missing, invalid and multiply encoded options', () => {
  const h = harness();
  const invalid = [
    undefined, null, {}, { cat: '' }, { cat: '其他' }, { cat: encodeURIComponent('其他') },
    { cat: encodeURIComponent(encodeURIComponent('政策')) },
    { cat: '%E6%94' }, { cat: '%ZZ' }, { cat: '政策 ' },
    { cat: null }, { cat: 1 }, { cat: ['政策'] }, { cat: { value: '政策' } }
  ];
  for (const options of invalid) {
    const source = h.page('source', options);
    assert(source.data.sourceError);
    assert.equal(source.data.cat, '');
    assert.deepEqual(source.data.list, []);
    source.onIntelTap(tap({ id: 'intel-policy-1' }));
    assert.equal(source.data.showDetail, false);
    assert.equal(source.data.detailItem, null);
  }
});

test('profile persists only in-memory city, industries and role across the five pages', () => {
  const h = harness();
  const page = h.page('profile');
  page.openCity();
  page.selectCity(tap({ v: '上海' }));
  page.openRole();
  page.selectRole(tap({ v: '研究员' }));
  page.openIndustry();
  page.toggleIndustry(tap({ v: '高端装备制造' }));
  page.saveIndustry();
  assert.deepEqual(plain(h.api.settings()), { city: '上海', district: '', parks: [], role: '研究员', industries: ['高端装备制造'], nickname: '' });
  const intel = h.page('intel');
  assert(intel.data.intelList.every(item => ['上海', '全国'].includes(item.city)));
  assert.equal(intel.data.themeIndustries[0], '高端装备制造');
  assert.equal(h.page('brief').data.role, '研究员');
  page.openIndustry();
  page.toggleIndustry(tap({ v: '人工智能' }));
  page.closePicker();
  assert.deepEqual(page.data.selectedIndustries, ['高端装备制造']);
  assert.equal(page.data.showIndustryPicker, false);
});

test('the three product groups and both preference validators match the unique R1 industry vocabulary', () => {
  const h = harness();
  const page = h.page('profile');
  const frontend = require('../../miniprogram/utils/config');
  const schema = require('../../server/cloudbase-recovery/security/schemas.cjs');
  const dictionary = require('../../server/crawl-recovery/dictionary/interface.cjs');
  assert.deepEqual(page.data.industryGroups, [
    { name: '三大先导产业', values: ['集成电路', '生物医药', '人工智能'] },
    { name: '重点产业赛道', values: ['低空经济', '新型储能', '智能机器人', '航空航天', '新能源汽车', '新材料', '高端装备制造', '医疗器械'] },
    { name: '前沿及未来赛道', values: ['大模型', '量子科技', '生物制造', '绿色氢能与核聚变能', '脑机接口', '具身智能', '6G', '深海空天'] }
  ]);
  assert.equal(frontend.industries.length, 19);
  assert.equal(new Set(frontend.industries).size, 19);
  assert.deepEqual([...frontend.industries].sort(), [...dictionary.INDUSTRIES].sort());
  assert.deepEqual(schema.INDUSTRIES, dictionary.INDUSTRIES);
  assert.equal(page.data.industryLimit, 5);
  for (const label of frontend.industries) {
    assert.deepEqual(plain(h.api.saveSettings(h.input({ industries: [label] })).industries), [label]);
    assert.deepEqual(schema.preferences({ industries: [label] }).industries, [label]);
  }
  for (let count = 0; count <= 5; count++) {
    const industries = frontend.industries.slice(0, count);
    assert.deepEqual(plain(h.api.saveSettings(h.input({ industries })).industries), industries);
    assert.deepEqual(schema.preferences({ industries }).industries, industries);
  }
  for (const industries of [frontend.industries.slice(0, 6), ['人工智能', '人工智能'], ['未知领域'],
    ['养老科技'], ['碳中和与绿色金融']]) {
    assert.throws(() => h.api.saveSettings(h.input({ industries })));
    assert.throws(() => schema.preferences({ industries }), /INVALID_INPUT/);
  }
  assert.deepEqual(plain(h.api.settings()).industries, frontend.industries.slice(0, 5));
  assert.throws(() => schema.preferences({ role: 'admin', industries: [] }), /INVALID_INPUT/);
  assert.throws(() => schema.preferences({ businessRole: 'admin', industries: [] }), /INVALID_INPUT/);
  assert.throws(() => schema.preferences({ industries: [{ isAdmin: true }] }), /INVALID_INPUT/);
  const { preferences } = require('../../server/cloudbase-recovery/business/preferences.cjs');
  assert.equal(preferences({ businessRole: 'management', industries: frontend.industries.slice(0, 5) }).grantsAuthorization, false);
});

test('industry picker keeps draft choices until confirmation and refuses a sixth without losing selections', () => {
  const h = harness();
  const page = h.page('profile');
  const choices = ['集成电路', '生物医药', '人工智能', '低空经济', '绿色氢能与核聚变能'];
  page.openIndustry();
  for (const v of choices) page.toggleIndustry(tap({ v }));
  page.toggleIndustry(tap({ v: '6G' }));
  assert.equal(lastCall(h, 'toast').title, '最多选择5个行业');
  assert.deepEqual(page.data.draftIndustries, choices);
  assert.deepEqual(plain(h.api.settings()).industries, []);
  page.saveIndustry();
  assert.deepEqual(page.data.selectedIndustries, choices);
  page.openIndustry();
  page.toggleIndustry(tap({ v: '生物医药' }));
  assert.equal(page.data.draftIndustries.length, 4);
  page.clearIndustries();
  page.closePicker();
  assert.deepEqual(plain(h.api.settings()).industries, choices);
  page.openIndustry();
  assert.deepEqual(page.data.draftIndustries, choices);
  page.clearIndustries();
  page.saveIndustry();
  assert.deepEqual(plain(h.api.settings()).industries, []);
});

test('saved industries and immediate role changes rank actual home items, and clearing restores the baseline', () => {
  const h = harness();
  const home = h.page('intel');
  const profile = h.page('profile');
  const ids = () => home.data.intelList.map(row => row._id);
  const baseline = ids();
  assert.deepEqual(baseline.slice(0, 3), ['intel-peer-1', 'intel-policy-1', 'intel-industry-1']);
  home.onNextPage();
  home.onShow();
  assert.equal(home.data.currentPage, 2);
  assert.equal(home.data.intelList.length, 1);
  profile.openIndustry();
  profile.toggleIndustry(tap({ v: '集成电路' }));
  profile.saveIndustry();
  home.onShow();
  assert.equal(home.data.currentPage, 1);
  assert.equal(ids()[0], 'intel-policy-1');
  profile.openIndustry();
  profile.clearIndustries();
  profile.toggleIndustry(tap({ v: '高端装备制造' }));
  profile.saveIndustry();
  home.onShow();
  assert.equal(ids()[0], 'intel-peer-1');
  profile.openIndustry();
  profile.clearIndustries();
  profile.saveIndustry();
  home.onShow();
  assert.deepEqual(ids(), baseline);
  home.onNextPage();
  home.onRoleSelect(tap({ role: '研究员' }));
  assert.equal(home.data.currentPage, 1);
  assert.deepEqual(ids().slice(0, 3), ['intel-industry-1', 'intel-policy-1', 'intel-peer-1']);
  home.onRoleSelect(tap({ role: '营销团队' }));
  assert.deepEqual(ids().slice(0, 3), ['intel-industry-1', 'intel-peer-1', 'intel-policy-1']);
  home.onRoleSelect(tap({ role: '总行管理层' }));
  assert.deepEqual(ids(), baseline);
});

test('ranker applies strict archive dates, city bonuses and deterministic date and ID tiebreaks', () => {
  const { rankIntel, latestIntelDate } = require('../../miniprogram/utils/intel-ranking');
  const row = (_id, city, ingestedDate, extra = {}) => ({
    _id, city, category: '政策', importance: 'normal', industries: [], ingestedDate, ...extra
  });
  const rows = [
    row('same-date-z', '上海', '2026-07-16'), row('day-7', '上海', '2026-07-13'),
    row('fallback-8', '上海', '2026-02-30', { publishDate: '2026-07-12' }),
    row('nationwide-2', '全国', '2026-07-18'), row('important', '北京', '2026-07-01', { importance: 'important' }),
    row('day-3', '上海', '2026-07-17'), row('no-date-z', '上海', '2026-7-20'),
    row('day-1', '北京', '2026-07-19'), row('same-date-a', '上海', '2026-07-16'),
    row('no-date-a', '上海', undefined), row('latest', '北京', '2026-07-20', { publishDate: '2026-08-01' })
  ];
  const original = structuredClone(rows);
  const latest = latestIntelDate(rows);
  assert.equal(latest, Date.UTC(2026, 6, 20));
  assert.equal(latestIntelDate([row('invalid', '全国', '2026-02-31')]), null);
  assert.deepEqual(rankIntel(rows, { industries: [], city: '上海', role: '总行管理层' }, latest).map(item => item._id),
    ['important', 'day-3', 'latest', 'day-1', 'nationwide-2', 'same-date-a', 'same-date-z', 'day-7',
      'fallback-8', 'no-date-a', 'no-date-z']);
  assert.deepEqual(rows, original);

  const tags = ['人工智能', '集成电路', '生物医药'];
  const withTags = [
    row('z-three', '全国', '', { industries: tags }), row('a-two', '全国', '', { industries: tags.slice(0, 2) }),
    row('0-duplicate', '全国', '', { industries: [tags[0], tags[0]] }), row('b-none', '全国', '')
  ];
  assert.deepEqual(rankIntel(withTags, { industries: tags, city: '全国', role: '总行管理层' }, null).map(item => item._id),
    ['a-two', 'z-three', '0-duplicate', 'b-none']);
});

test('home filters category, search, city and topic before slicing a globally ranked list without duplicates', () => {
  const fixtures = require('../../miniprogram/demo-data/fixtures');
  const sample = fixtures.intel.find(row => row._id === 'intel-industry-1');
  const intel = Array.from({ length: 9 }, (_, i) => ({
    ...sample, _id: 'rank-' + (i + 1), title: '分页样例 ' + (i + 1), city: i % 2 ? '上海' : '全国',
    industries: [6, 8].includes(i) ? ['集成电路', '人工智能'] : ['集成电路'],
    importance: i === 7 ? 'important' : 'normal'
  }));
  const first = intel[0];
  intel.push({ ...first, _id: 'bad-city', city: '北京' }, { ...first, _id: 'bad-topic', industries: ['人工智能'] },
    { ...first, _id: 'bad-search', title: '另一个样例' }, { ...first, _id: 'bad-category', category: '同业' });
  const h = harness({ ...fixtures, intel, mode: 'SYNTHETIC' });
  h.api.saveSettings(h.input({ city: '上海', industries: ['人工智能'] }));
  const home = h.page('intel');
  home.onThemeTap(tap({ theme: '集成电路' }));
  home.onSearchInput(input('分页'));
  assert.equal(home.data.totalPages, 2);
  const pageOne = home.data.intelList.map(row => row._id);
  home.onNextPage();
  const ids = [...pageOne, ...home.data.intelList.map(row => row._id)];
  assert.deepEqual(ids, ['rank-8', 'bad-category', 'rank-7', 'rank-9', 'rank-2', 'rank-4', 'rank-6', 'rank-1', 'rank-3', 'rank-5']);
  assert.equal(new Set(ids).size, 10);
  const filtered = h.api.listIntel(h.input({ category: '行业', industry: '集成电路', search: '分页' }));
  assert.deepEqual(Array.from(filtered, row => row._id), ids.filter(id => id !== 'bad-category'));
});

test('marketing uses source IDs, edits and ignores sample leads, and adopts once', () => {
  const h = harness();
  const page = h.page('marketing');
  page.onLeadSearchInput(input('微电子'));
  assert.deepEqual(page.data.displayLeads.map(lead => lead._id), ['lead-chip']);
  page.onSourceTap(tap({ id: page.data.displayLeads[0].sourceIntelId }));
  assert.equal(lastCall(h, 'tab').url, '/pages/intel/intel');
  assert.equal(h.page('intel').data.detailItem._id, 'intel-industry-1');
  page.onEditLead(tap({ id: 'lead-chip' }));
  page.onEditFormInput(input('本地中试样例', { f: 'title' }));
  page.onEditUrgency(tap({ u: 'watch' }));
  page.onEditProductToggle(tap({ p: '结算服务咨询' }));
  page.onSaveEdit();
  assert.equal(h.api.getLead('lead-chip').title, '本地中试样例');
  assert(h.api.getLead('lead-chip').products.includes('结算服务咨询'));
  page.onIgnoreLead(tap({ id: 'lead-park' }));
  assert.throws(() => h.api.getLead('lead-park'), /已处理/);
  page.onAdoptLead(tap({ id: 'lead-chip' }));
  page.onAdoptLead(tap({ id: 'lead-chip' }));
  const tasks = plain(h.api.listTodos()).filter(item => item._id === 'follow-up-lead-chip');
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].title, '跟进：本地中试样例');
  assert.throws(() => h.api.adoptLead('lead-park'), /已处理/);
});

test('filtered and sorted todo actions address the displayed ID for edit, toggle and delete', () => {
  const h = harness();
  const page = h.page('marketing');
  const original = plain(h.api.getTodo('todo-peer'));
  page.onTabSwitch(tap({ tab: 'todos' }));
  assert.equal(page.data.sortedTodos[0]._id, 'todo-peer');
  page.onTodoSearchInput(input('简报'));
  assert.deepEqual(page.data.pagedTodos.map(item => item._id), ['todo-brief']);
  const id = page.data.pagedTodos[0]._id;
  page.onEditTodo(tap({ id }));
  page.onFormInput(input('已修改的合成任务', { f: 'title' }));
  page.onDateChange(input('2026-10-01'));
  page.onSaveTodo();
  assert.equal(h.api.getTodo(id).title, '已修改的合成任务');
  page.onToggleTodo(tap({ id }));
  assert.equal(h.api.getTodo(id).completed, true);
  page.onDeleteTodo(tap({ id }));
  assert.throws(() => h.api.getTodo(id), /不存在/);
  assert.deepEqual(plain(h.api.getTodo('todo-peer')), original);
});

test('marketing creates a validated local todo through the native form handlers', () => {
  const h = harness();
  const page = h.page('marketing');
  page.onNewTodo();
  page.onSaveTodo();
  assert.equal(h.api.listTodos().length, 2);
  page.onFormInput(input('合成研讨跟进', { f: 'title' }));
  page.onFormInput(input('合成会议室', { f: 'location' }));
  page.onDateChange(input('2026-02-31'));
  page.onSaveTodo();
  assert.equal(h.api.listTodos().length, 2);
  assert.match(lastCall(h, 'toast').title, /有效日期/);
  page.onDateChange(input('2026-10-02'));
  page.onSaveTodo();
  const added = h.api.listTodos().find(item => item.title === '合成研讨跟进');
  assert(added && added.location === '合成会议室');
  assert.equal(added.completed, false);
  assert.equal(page.data.showTodoForm, false);

  const longTitle = '长'.repeat(80);
  h.api.editLead(h.input({ id: 'lead-chip', title: longTitle, description: '', urgency: 'normal', products: [] }));
  const followUp = h.api.adoptLead('lead-chip');
  const created = plain(h.api.getTodo(followUp.todoId));
  const { title, targetOrg, deadline, location, remark } = created;
  assert.equal(title, '跟进：' + longTitle);
  assert.equal(h.api.saveTodo(h.input({ id: followUp.todoId, title, targetOrg, deadline, location, remark })).title, title);
});

function historyMarketingFixture() {
  const { marketingFixture } = require('../simbank/marketing-fixture.cjs');
  const { projectMarketing } = require('../../scripts/simbank/project-marketing.cjs');
  const { dataset, digest, runs } = marketingFixture();
  return { dataset, marketing: projectMarketing(dataset, digest, runs) };
}

test('historical marketing cards and product details retain status, context and original intel navigation', () => {
  const { dataset, marketing } = historyMarketingFixture();
  const h = harness(dataset, marketing);
  const page = h.page('marketing');
  assert.equal(page.data.marketingReady, true);
  assert.equal(page.data.displayLeads.length, 3);
  const [equity, partner] = page.data.displayLeads;
  assert.equal(equity.title, equity.scope.transaction);
  assert.equal(equity.infoDate, '2026-07-19');
  assert(equity.sourceNames.includes('合成来源'));
  assert.deepEqual(equity.matches.map(row => row.status), ['verify', 'verify', 'research_only', 'excluded']);
  assert.equal(equity.products.length, 2);
  page.onProductTap(tap({ leadId: equity._id, matchId: equity.matches[0].id }));
  assert.equal(page.data.productInfo.version, '2.4.1');
  assert.equal(page.data.productInfo.status, 'verify');
  assert.equal(page.data.productInfo.ruleId, 'FK-R-MARKETING-0-0');
  assert.match(page.data.productInfo.signalText, /正文第 1 段/);
  assert.match(page.data.productInfo.handoffText, /研究储备/);
  assert.equal(page.data.productInfo.groupSize, 2);
  page.onProductTap(tap({ leadId: partner._id, matchId: partner.matches[0].id }));
  assert.equal(page.data.productInfo.partner, true);
  page.onSourceTap(tap({ id: partner.sourceIntelId }));
  assert.equal(lastCall(h, 'tab').url, '/pages/intel/intel');
  assert.equal(h.page('intel').data.detailItem._id, partner.sourceIntelId);
  assert.throws(() => h.api.navigate('intel', 'rejected'), /不存在/);
  assert.deepEqual(plain(h.api.getLead(equity._id).matches), plain(equity.matches));
});

test('historical adoption links verified-output metadata to an editable in-memory verification todo exactly once', () => {
  const { dataset, marketing } = historyMarketingFixture();
  class LocalClock extends Date {
    constructor(...args) { super(...(args.length ? args : [2026, 11, 1, 12])); }
  }
  const h = harness(dataset, marketing, LocalClock);
  const page = h.page('marketing');
  const [lead, ignored] = page.data.displayLeads;
  page.onAdoptLead(tap({ id: lead._id }));
  page.onAdoptLead(tap({ id: lead._id }));
  page.onIgnoreLead(tap({ id: ignored._id }));
  assert.throws(() => h.api.adoptLead(ignored._id), /已处理/);
  assert.equal(page.data.displayLeads.length, 1);
  assert.equal(h.api.listTodos().length, 1);
  const todo = plain(h.api.listTodos()[0]);
  assert.equal(todo.createdAt, '2026-12-01');
  assert.notEqual(todo.createdAt, todo.infoDate);
  assert.equal(todo.deadline, '');
  assert.equal(todo.remark, '');
  assert.equal(todo.sourceIntelId, lead.sourceIntelId);
  assert.equal(todo.knowledgeVersion, '2.4.1');
  assert.equal(todo.matchStatus, 'verify');
  assert.deepEqual(todo.productIds, lead.matches.filter(row => row.status === 'verify').map(row => row.id));
  assert.throws(() => h.api.saveTodo(h.input({ id: todo._id, matchStatus: 'priority', deadline: '', remark: '' })), /只可修改/);
  page.onNewTodo();
  assert.equal(page.data.showTodoForm, true);
  assert.equal(page.data.editTodoId, '');
  page.onCancelForm();
  page.onEditTodo(tap({ id: todo._id }));
  page.onFormInput(input('人工备注', { f: 'remark' }));
  page.onDateChange(input('2026-11-30'));
  page.onSaveTodo();
  assert.equal(page.data.pagedTodos[0].isExpired, true);
  assert.equal(h.api.getTodo(todo._id).remark, '人工备注');
  page.onEditTodo(tap({ id: todo._id }));
  page.onClearDeadline();
  page.onSaveTodo();
  assert.equal(h.api.getTodo(todo._id).deadline, '');
  page.onToggleTodo(tap({ id: todo._id }));
  assert.equal(h.api.getTodo(todo._id).completed, true);
  page.onToggleTodo(tap({ id: todo._id }));
  assert.equal(h.api.getTodo(todo._id).completed, false);
  page.onDeleteTodo(tap({ id: todo._id }));
  assert.equal(h.api.adoptLead(lead._id).outcome, 'ALREADY_ADOPTED');
  assert.equal(h.api.listTodos().length, 0);
  h.app.onLaunch();
  assert.equal(h.api.listLeads().length, 3);
  assert.equal(h.api.listTodos().length, 0);
  assert.equal(h.api.listLeads()[0].matches[0].status, 'verify');
});

test('missing, stale and disallowed history projections stay unprepared without leaking across modes', () => {
  const { dataset, marketing } = historyMarketingFixture();
  const invalidSource = structuredClone(marketing);
  invalidSource.leads[0].sourceIntelId = 'rejected';
  for (const unavailable of [undefined, null, { ...marketing, datasetVersion: 'stale' }, invalidSource]) {
    const h = harness(dataset, unavailable);
    const page = h.page('marketing');
    assert.equal(page.data.marketingReady, false);
    assert.deepEqual(page.data.displayLeads, []);
    assert.deepEqual(page.data.pagedTodos, []);
    assert.throws(() => h.api.adoptLead(marketing.leads[0]._id), /未准备好/);
  }
  const h = harness(undefined, marketing);
  assert.equal(h.api.historical, false);
  assert.deepEqual(plain(h.api.listLeads()).map(row => row._id), ['lead-chip', 'lead-park']);
});

test('adapter rejects unconnected workflow operations and any unregistered or malformed route', () => {
  const h = harness();
  for (const operation of ['generateLead', 'recomputeBrief', 'rejectIntel', 'demoteBrief', 'login', 'request', 'constructor', '__proto__']) {
    assert.throws(() => h.adapter.request(operation), /尚未接入/);
  }
  for (const page of ['agent', 'webview', 'feedback', 'approval', 'https://example.invalid', '__proto__']) {
    assert.throws(() => h.api.navigate(page), /不在本地演示范围/);
  }
  assert.throws(() => h.api.navigate('source', '同业?external=1'), /不在本地演示范围/);
  assert.throws(() => h.api.navigate('intel', 'missing-id'), /不存在/);
  assert.throws(() => h.api.saveSettings(h.input({ isAdmin: true })), /不可修改/);
  assert.deepEqual(h.calls, []);
});

test('workspace code contains only the allowlisted local native calls and removes sensitive routes and configuration', () => {
  const forbidden = /\b(?:https?|wss?):\/\/|\bwx[a-f\d]{16}\b|REAL_INTEL_READONLY|INTEL_CLOUD_ENV|recovery-(?:transport|session)|\b(?:wsToken|wsUrl|envId|apiKey|secretId|cloudfunctionRoot)\b|上海银行|上银|Bank of Shanghai|bosc\.(?:cn|com)|本行|我行|行内|深蓝|内部体验|申请体验|科创投联贷|选择权贷款|远期共赢利息贷款|安企贷|孵化贷|@import\s+['"]https?/i;
  const unconnected = /\/pages\/(?:agent|monitor|approval|webview|feedback|welcome)\/|\b(?:onAskAgent|onAskDeepblue|onSaveTap|onDemoShare|onApplyAccess|onReApply)\b|管理员|真实模型配额|重算简报|生成新商机/;
  const code = fs.readdirSync(mini, { recursive: true }).filter(rel =>
    ![activeDataset, activeMarketing, activeEnrichment, legacyMarketing].includes(path.join(mini, rel)) && /\.(?:js|json|wxml|wxss)$/.test(rel));
  assert.equal(code.length, 49);
  assert(code.includes('demo-data/dataset.js'));
  assert(code.includes('utils/intel-ranking.js'));
  for (const rel of code) {
    const value = read(rel);
    const briefLabel = ['pages/intel/intel.wxml', 'pages/brief/brief.wxml'].includes(rel);
    assert.doesNotMatch(briefLabel ? value.replace("historical ? '深蓝简报' : '每日简报'", '') : value, forbidden, rel);
    assert.doesNotMatch(value, unconnected, rel);
    if (rel !== 'utils/restore-demo-adapter.js') assert.doesNotMatch(value, /\/pages\/(?:review|favorites|about)\//, rel);
    if (!rel.endsWith('.js')) continue;
    assert.doesNotMatch(value, /\beval\s*\(|\bnew\s+Function\b|\bimport\s*\(|\bglobalThis\b|\bprocess\b|\bXMLHttpRequest\b|\bWebSocket\b|\bfetch\s*\(/, rel);
    const uses = [...value.matchAll(/\bwx\b/g)].map(match => value.slice(match.index).match(/^wx\s*\.\s*([a-zA-Z]\w*)/)?.[1]);
    assert(uses.every(method => nativeMethods.includes(method)), 'Nonlocal native call in ' + rel);
    const imports = [...value.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g)];
    assert.equal(imports.length, [...value.matchAll(/\brequire\s*\(/g)].length, rel + ' has a dynamic module load');
    for (const [, request] of imports) modulePath(path.join(mini, rel), request);
  }
});

function submitReview(h, id, transition, rejectReasons = []) {
  const { review, session } = h.api.reviewDetail(id);
  return h.api.submitReview(h.input({ id, transition, session, expectedState: review.reviewStatus, rejectReasons }));
}

test('home headlines use original card titles for each archive date and the full brief keeps complete bullets', () => {
  const { prepare } = require('../../scripts/history/transform.cjs');
  const { multiDateFixture } = require('../history-preview/fixtures.cjs');
  const archive = multiDateFixture();
  const { dataset } = prepare(archive.intel, archive.briefs, archive.sources);
  const h = harness(dataset);
  const home = h.page('intel'), brief = h.page('brief');
  for (const [index, date] of h.api.briefDates.entries()) {
    brief.onDateChange(input(String(index)));
    home.onShow();
    const original = archive.briefs.find(entry => entry.date === date);
    assert.equal(home.data.briefVM.dateLabel, date);
    assert.equal(home.data.briefVM.background, '/images/legacy-local/bg-' + (Number(date.slice(8)) % 7 + 1) + '.jpg');
    assert.equal(home.data.briefVM.total, original.stats.total);
    assert.equal(home.data.briefVM.headlines[0].text, original.synthCards.政策.title);
    assert.equal(brief.data.vm.bullets[0].text, original.briefBullets.政策);
    assert.notEqual(home.data.briefVM.headlines[0].text, brief.data.vm.bullets[0].text);
  }
  h.api.setOperatorMode(true);
  submitReview(h, 'pending-pool', 'rejected');
  home.onShow();
  brief.onShow();
  assert.equal(home.data.briefVM.total, dataset.briefs[dataset.date].stats.total);
  assert(!home.data.briefVM.headlines.some(row => row.cat === '政策'));
  assert(!brief.data.vm.bullets.some(row => row.cat === '政策'));
});

test('favorites toggle the same ID across the feed, sources, shared detail and searchable collection', () => {
  const h = harness();
  const home = h.page('intel');
  const source = h.page('source', { cat: '政策' });
  const [item] = source.data.list;
  home.onFavoriteTap(tap({ id: item._id }));
  source.onShow();
  assert(source.data.list[0].isFavorited);
  source.onIntelTap(tap({ id: item._id }));
  assert(source.data.detailItem.isFavorited);
  h.page('profile').openFavorites();
  assert.equal(lastCall(h, 'browse').url, '/pages/favorites/favorites');
  const favorites = h.page('favorites');
  favorites.onSearchInput(input('无匹配'));
  assert.equal(favorites.data.favList.length, 0);
  favorites.onSearchInput(input(item.source));
  favorites.onSearchConfirm();
  assert.deepEqual(favorites.data.favList.map(row => row._id), [item._id]);
  favorites.onIntelTap(tap({ id: item._id }));
  assert.equal(favorites.data.detailItem._id, item._id);
  assert(favorites.data.detailParts.length > 0 && favorites.data.detailAiParts.length > 0);
  favorites.onFavoriteTap(tap({ id: item._id }));
  assert.equal(favorites.data.detailItem, null);
  assert.equal(favorites.data.favList.length, 0);
  source.onShow();
  assert(!source.data.detailItem.isFavorited);
  source.onFavoriteTap(tap({ id: item._id }));
  home.onShow();
  assert(h.api.intelDetail(item._id).isFavorited);
  favorites.onBack();
  assert.equal(lastCall(h, 'back').url, '/pages/intel/intel');
});

test('the collection and a cached favorite detail cannot disclose a rejected record or accept the ID again', () => {
  const { dataset, marketing } = historyMarketingFixture();
  const h = harness(dataset, marketing);
  const id = 'policy-one';
  h.api.toggleFavorite(id);
  const favorites = h.page('favorites');
  favorites.onIntelTap(tap({ id }));
  assert(favorites.data.showDetail);
  h.api.setOperatorMode(true);
  submitReview(h, id, 'rejected');
  favorites.onShow();
  assert(!favorites.data.showDetail);
  assert.equal(h.api.isFavorite(id), false);
  assert.equal(favorites.data.favList.length, 0);
  assert.throws(() => h.api.intelDetail(id), /不存在/);
  assert.throws(() => h.api.toggleFavorite(id), /不存在/);
  favorites.onIntelTap(tap({ id }));
  assert.equal(favorites.data.detailItem, null);
});

test('about explains the archive and enables review separately from business role, with page and API guards', () => {
  const { dataset, marketing } = historyMarketingFixture();
  const h = harness(dataset, marketing);
  const profile = h.page('profile'), home = h.page('intel');
  profile.openAbout();
  assert.equal(lastCall(h, 'browse').url, '/pages/about/about');
  const about = h.page('about');
  assert(about.data.historical);
  assert.match(read('pages/about/about.wxml'), /模拟银行.*事后研判/);
  assert.match(read('pages/about/about.wxml'), /本次运行中，重启后清空/);
  const reviewPage = h.page('review', { id: 'policy-one' });
  assert.equal(reviewPage.data.operator, false);
  assert.deepEqual(reviewPage.data.items, []);
  assert.equal(reviewPage.data.detail, null);
  h.api.saveSettings(h.input({ role: '总行管理层' }));
  assert.throws(() => h.api.saveSettings(h.input({ operator: true })), /不可修改/);
  assert.throws(() => h.api.setOperatorMode('true'), /无效/);
  for (const work of [() => h.api.navigate('review'), () => h.api.reviewList(), () => h.api.reviewDetail('policy-one'),
    () => h.api.submitReview(h.input({ id: 'policy-one', transition: 'rejected' }))]) {
    assert.throws(work, /启用运营演示/);
  }
  profile.openNickname();
  profile.onNicknameInput(input('  新昵称  '));
  profile.saveNickname();
  assert.equal(profile.data.nickname, '新昵称');
  assert.equal(h.api.settings().nickname, '新昵称');
  about.onToggleOperator();
  home.onShow();
  profile.onShow();
  assert(home.data.operator && profile.data.operator);
  assert(h.api.reviewList().counts.pending > 0);
  reviewPage.onShow();
  reviewPage.onDetail(tap({ id: 'policy-one' }));
  assert(reviewPage.data.detail);
  const { session } = h.api.reviewDetail('policy-one');
  about.onToggleOperator();
  reviewPage.onShow();
  assert(!reviewPage.data.operator && reviewPage.data.detail === null);
  assert.deepEqual(reviewPage.data.items, []);
  about.onToggleOperator();
  assert.throws(() => h.api.submitReview(h.input({ id: 'policy-one', expectedState: 'pending',
    session, transition: 'rejected' })), /状态已更新/);
  h.app.onLaunch();
  assert.equal(h.api.operatorMode(), false);
  assert.equal(h.api.settings().nickname, '');
  assert.equal(h.api.listFavorites().length, 0);
});

test('the public app needs no private artwork, with local image bindings inactive in synthetic mode', () => {
  const h = harness();
  const intel = h.page('intel'), marketing = h.page('marketing'), profile = h.page('profile');
  for (const [page, keys] of [[intel, ['brandLogo', 'emptyImage']], [marketing, ['brandLogo', 'emptyImage']],
    [profile, ['brandLogo', 'starIcon', 'aboutIcon']], [h.page('favorites'), ['emptyImage']]]) {
    for (const key of keys) assert.equal(page.data[key], '');
  }
  assert.equal(intel.data.briefVM.background, '');
  assert.equal(intel.data.briefVM.headlines.length, 3);
  assert.equal(h.api.operatorMode(), false);
  assert.deepEqual(h.forbidden, []);
  assert.match(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), /^\/miniprogram\/images\/legacy-local\/$/m);
});

test('session patches match the original reviewPatch for keep and rejection with the nine stable reason labels', () => {
  const original = require('../../server/cloudbase-recovery/management/review.cjs');
  const { dataset, marketing } = historyMarketingFixture();
  const h = harness(dataset, marketing);
  h.api.setOperatorMode(true);
  const page = h.page('review');
  assert.deepEqual(page.data.reasons.map(item => item.code), [...original.REJECT_REASONS]);
  assert.deepEqual(page.data.reasons.map(item => item.label), ['与科创无关', '情报扭曲事实', '情报分类错误', 'AI编写效果差',
    '重复内容', '整体质量差', '辖区外内容', '价值不足', '来源不可靠']);
  const reasons = ['DUPLICATE', 'LOW_QUALITY'];
  const { review: pending } = h.api.reviewDetail('demoted');
  submitReview(h, 'demoted', 'kept');
  const { review: kept } = h.api.reviewDetail('demoted');
  assert.deepEqual(plain(kept), original.reviewPatch(plain(pending), 'kept', [], kept.reviewedAt));
  assert(h.api.intelAvailable('demoted'));
  assert(!plain(h.api.reviewList()).items.some(row => row._id === 'demoted'));
  submitReview(h, 'demoted', 'rejected', reasons);
  const { review: rejected, session } = h.api.reviewDetail('demoted', 'rejected');
  assert.deepEqual(plain(rejected), original.reviewPatch(plain(kept), 'rejected', reasons, rejected.reviewedAt));
  assert.equal(h.api.reviewList().reasonCounts.DUPLICATE, 1);
  assert.equal(h.api.reviewList().reasonCounts.LOW_QUALITY, 1);
  assert.throws(() => h.api.reviewDetail('demoted'), /状态已更新/);
  assert.throws(() => h.api.submitReview(h.input({ id: 'demoted', transition: 'rejected', session,
    expectedState: 'rejected', rejectReasons: [] })), /不可重复/);
});

test('review shows search and pagination, supports direct detail, and cancellation or skipped reasons is explicit', () => {
  const { dataset, marketing } = historyMarketingFixture();
  for (let index = 0; index < 10; index++) {
    dataset.intel.push({ ...dataset.intel[0], _id: 'local-demo-' + index,
      title: '可分页记录 ' + index, source: '回归来源' });
  }
  const h = harness(dataset, marketing);
  h.api.setOperatorMode(true);
  h.page('profile').openReview();
  assert.equal(lastCall(h, 'browse').url, '/pages/review/review');
  const page = h.page('review');
  page.onSearch(input('回归来源'));
  assert.equal(page.data.totalPages, 2);
  assert.equal(page.data.items.length, 8);
  page.onNext();
  assert.deepEqual(page.data.items.map(row => row._id), ['local-demo-8', 'local-demo-9']);
  page.onDetail(tap({ id: 'local-demo-8' }));
  assert.equal(page.data.detail.id, 'local-demo-8');
  assert.match(partText(page.data.detail.analysis), /虚构的长期融资需求/);
  page.onReject(tap({ id: 'local-demo-8' }));
  page.onReason(tap({ code: 'LOW_QUALITY' }));
  page.onCancelReject();
  assert.equal(page.data.draft, null);
  assert(h.api.intelAvailable('local-demo-8'));
  page.onReject(tap({ id: 'local-demo-8' }));
  page.onReason(tap({ code: 'DUPLICATE' }));
  page.onConfirmReject(tap({ skip: true }));
  assert.equal(h.api.reviewList().counts.rejected, 1);
  assert.deepEqual(plain(h.api.reviewDetail('local-demo-8', 'rejected').review.rejectReasons), []);
  const home = h.page('intel');
  home.openIntel('policy-one');
  home.onReviewIntel();
  const url = lastCall(h, 'browse').url;
  assert.match(url, /^\/pages\/review\/review\?id=/);
  const detail = h.page('review', { id: url.split('=')[1] });
  assert.equal(detail.data.detail.id, 'policy-one');
  detail.onKeep(tap({ id: 'policy-one' }));
  assert.equal(h.api.reviewList().counts.kept, 1);
  assert(h.api.intelAvailable('policy-one'));
});

test('invalid or stale reviews leave visibility, briefs, marketing, pending navigation and tasks intact', () => {
  const { dataset, marketing } = historyMarketingFixture();
  const h = harness(dataset, marketing);
  h.api.setOperatorMode(true);
  const [lead] = h.api.listLeads();
  h.api.adoptLead(lead._id);
  const id = lead.sourceIntelId;
  const { session } = h.api.reviewDetail(id);
  const snapshot = () => plain([h.api.listIntel(), h.api.brief(), h.api.listLeads(), h.api.listTodos(), h.api.reviewList()]);
  const before = snapshot();
  const base = { id, transition: 'rejected', session, expectedState: 'pending' };
  for (const fields of [{ id: 'missing' }, { session: session - 1 }, { expectedState: 'kept' },
    { rejectReasons: ['MISSING'] }, { rejectReasons: ['DUPLICATE', 'DUPLICATE'] },
    { rejectReasons: [['DUPLICATE']] }, { reviewedAt: 'forged' }]) {
    assert.throws(() => h.api.submitReview(h.input({ ...base, ...fields })), /复核|拒绝原因/);
    assert.deepEqual(snapshot(), before);
  }
  h.api.navigate('intel', id);
  submitReview(h, id, 'kept');
  assert.throws(() => h.api.submitReview(h.input(base)), /状态已更新/);
  assert.equal(h.api.consumeIntelSelection(), id);
});

test('rejecting a featured or backup reference disables its complete category and refreshes cached brief and source pages', () => {
  const { dataset } = historyMarketingFixture();
  const brief = dataset.briefs[dataset.date];
  brief.featured.同业 = ['unreviewed'];
  brief.pool.同业 = ['unreviewed'];
  brief.synthCards.同业 = { ...brief.synthCards.政策, title: '同业合成简报' };
  brief.briefBullets.同业 = '不受政策剔除影响';
  for (const id of ['policy-one', 'pending-pool']) {
    const h = harness(dataset);
    h.api.setOperatorMode(true);
    const initial = plain(h.api.brief());
    const old = plain(h.api.brief('2026-06-08'));
    const home = h.page('intel');
    const page = h.page('brief');
    page.onSynthTap(tap({ cat: '政策' }));
    const source = h.page('source', { cat: encodeURIComponent('政策'), date: dataset.date });
    source.onIntelTap(tap({ id: 'policy-two' }));
    assert(source.data.showDetail && page.data.showDetail);
    source.onReviewIntel();
    assert.equal(lastCall(h, 'browse').url, '/pages/review/review?id=policy-two');
    submitReview(h, id, 'rejected', ['DUPLICATE']);
    const updated = plain(h.api.brief());
    assert.deepEqual(updated.stats, initial.stats);
    assert.equal(updated.date, initial.date);
    assert.deepEqual(updated.synthCards.同业, initial.synthCards.同业);
    assert.deepEqual(updated.pool.同业, initial.pool.同业);
    assert.deepEqual(plain(h.api.brief('2026-06-08')), old);
    assert.equal(old.synthCards.行业, null);
    assert.deepEqual(updated.reviewWithheld, ['政策']);
    assert.deepEqual([updated.synthCards.政策, updated.briefBullets.政策, updated.featured.政策, updated.pool.政策], [null, '', [], null]);
    assert.throws(() => h.api.navigate('source', '政策', dataset.date), /人工复核/);
    home.onShow();
    page.onShow();
    source.onShow();
    assert.equal(home.data.briefVM.reviewWithheld, '政策');
    assert(home.data.briefVM.bullets.every(row => row.cat !== '政策'));
    assert.equal(page.data.showDetail, false);
    assert.deepEqual(page.data.dpAiParts, []);
    assert.equal(source.data.showDetail, false);
    assert.deepEqual(source.data.list, []);
    assert.match(source.data.sourceError, /人工复核/);
    source.onIntelTap(tap({ id: 'policy-two' }));
    assert.equal(source.data.showDetail, false);
  }
});

test('rejection blocks cached marketing details and adoption, preserves a marked todo and removes the source from all ordinary entry points', () => {
  const { dataset, marketing } = historyMarketingFixture();
  const h = harness(dataset, marketing);
  h.api.setOperatorMode(true);
  const page = h.page('marketing');
  const [lead, nextLead] = h.api.listLeads();
  const id = lead.sourceIntelId;
  const original = h.api.intelDetail(id);
  const home = h.page('intel');
  home.openIntel(id);
  h.api.navigate('intel', id);
  const todoId = h.api.adoptLead(lead._id).todoId;
  h.api.saveTodo(h.input({ id: todoId, remark: '人工保留记录', deadline: '' }));
  page.onProductTap(tap({ leadId: nextLead._id, matchId: nextLead.matches[0].id }));
  assert(page.data.showProductInfo);
  submitReview(h, id, 'rejected');
  submitReview(h, nextLead.sourceIntelId, 'rejected');
  assert.equal(h.api.consumeIntelSelection(), null);
  home.onShow();
  assert.equal(home.data.detailItem, null);
  assert(!home.data.intelList.some(row => row._id === id));
  assert(!h.api.listIntel(h.input({ search: original.title })).length);
  assert.throws(() => h.api.intelDetail(id), /不存在/);
  assert.throws(() => h.api.navigate('intel', id), /不存在/);
  assert.throws(() => h.api.navigate('review', id), /不存在/);
  assert.equal(h.page('review', { id }).data.detail, null);
  assert.throws(() => h.api.adoptLead(lead._id), /来源已剔除/);
  assert.throws(() => h.api.adoptLead(nextLead._id), /来源已剔除/);
  page.onProductTap(tap({ leadId: nextLead._id, matchId: nextLead.matches[0].id }));
  assert.equal(page.data.showProductInfo, false);
  assert.throws(() => h.api.leadMatch(nextLead._id, nextLead.matches[0].id), /来源已剔除/);
  page.onShow();
  assert.equal(page.data.displayLeads.length, 1);
  const [todo] = page.data.pagedTodos;
  assert(todo.sourceInvalidated);
  assert.equal(todo.sourceIntelId, id);
  assert.equal(todo.sourceTitle, '');
  assert.deepEqual(todo.products, []);
  assert.deepEqual(todo.productIds, Array.from(lead.matches.filter(row => row.status === 'verify'), row => row.id));
  assert.equal(todo.remark, '人工保留记录');
  h.api.saveTodo(h.input({ id: todoId, remark: '改为补核', deadline: '' }));
  h.api.completeTodo(todoId, true);
  assert(h.api.getTodo(todoId).completed);
  h.api.deleteTodo(todoId);
  assert.equal(h.api.listTodos().length, 0);
});

test('reset restores the exact initial history and cannot revive previously denied or ambiguous records; synthetic state stays separate', () => {
  const { dataset, marketing } = historyMarketingFixture();
  dataset.intel.push({ _id: 'old-rejection', admission: 'APPROVED_PRIVATE', rejected: true },
    { _id: 'old-ambiguous' });
  const h = harness(dataset, marketing);
  const synthetic = harness();
  h.api.setOperatorMode(true);
  synthetic.api.setOperatorMode(true);
  const id = h.api.listLeads()[0].sourceIntelId;
  const synopsis = h => plain([h.api.listIntel(), h.api.brief(), h.api.listLeads(), h.api.reviewList()]);
  const before = synopsis(h);
  const other = synopsis(synthetic);
  const { session } = h.api.reviewDetail(id);
  submitReview(h, id, 'rejected');
  assert(!h.api.intelAvailable(id));
  assert.deepEqual(synopsis(synthetic), other);
  h.app.onLaunch();
  assert.equal(h.api.operatorMode(), false);
  h.api.setOperatorMode(true);
  assert.deepEqual(synopsis(h), before);
  assert.equal(h.api.listLeads().length, 3);
  for (const id of ['old-rejection', 'old-ambiguous', 'rejected', 'ambiguous']) {
    assert(!h.api.intelAvailable(id));
    assert.throws(() => h.api.reviewDetail(id, 'rejected'), /不存在/);
  }
  assert.throws(() => h.api.submitReview(h.input({ id, transition: 'rejected', session, expectedState: 'pending' })), /状态已更新/);
  const syntheticId = synthetic.api.briefSources('政策')[0]._id;
  const initial = plain(synthetic.api.brief().stats);
  submitReview(synthetic, syntheticId, 'rejected');
  assert.deepEqual(plain(synthetic.api.brief().stats), initial);
  assert.equal(synthetic.api.briefSources('政策').length, 0);
  assert.deepEqual(synopsis(h), before);
});

test('runtime negative controls deny network, cloud, identity, storage and location APIs', () => {
  const h = harness();
  for (const native of ['request', 'cloud', 'connectSocket', 'login', 'getUserInfo', 'getUserProfile',
    'uploadFile', 'downloadFile', 'getLocation', 'chooseLocation', 'setStorageSync', 'getStorageSync']) {
    assert.throws(() => h.wx[native], /Forbidden native capability/);
  }
  assert.equal(h.forbidden.length, 12);
  assert.deepEqual(h.calls, []);
});

test('historical pages retain original statistics and roles, reject inaccessible IDs and disable synthetic marketing', () => {
  const { prepare } = require('../../scripts/history/transform.cjs');
  const { fixture } = require('../history-preview/fixtures.cjs');
  const input = fixture();
  const { dataset } = prepare(input.intel, [input.brief], input.sources);
  dataset.intel.push({ ...input.intel.find(row => row._id === 'rejected') });
  const h = harness(dataset);
  assert.equal(h.app.globalData.runMode, 'HISTORICAL');
  const intel = h.page('intel');
  assert.equal(intel.data.todayDate, input.date);
  assert.equal(intel.data.briefVM.total, 30);
  assert(intel.data.themeIndustries.includes('养老科技'));
  assert(h.api.listIntel(h.input({})).some(row => row._id === 'excluded-theme'));
  assert(h.api.listIntel(h.input({})).some(row => row._id === 'demoted'));
  assert(h.api.listIntel(h.input({ industry: '养老科技' })).some(row => row._id === 'excluded-theme'));
  for (const id of ['rejected', 'ambiguous', 'hidden', 'intel-policy-1']) {
    assert.equal(h.api.listIntel(h.input({ search: id })).length, 0);
    assert.throws(() => h.api.intelDetail(id), /不存在/);
    assert.throws(() => h.api.navigate('intel', id), /不存在/);
  }
  assert.equal(h.api.briefSources('行业').length, 0);
  assert.throws(() => h.api.navigate('source', '行业', input.date), /暂不可展示/);
  assert(h.page('source', { cat: '行业', date: input.date }).data.sourceError);
  intel.onBriefTap();
  const brief = h.page('brief');
  assert.deepEqual(brief.data.vm.cards.map(card => card.cat), ['政策']);
  brief.onOpenSource(tap({ cat: '政策' }));
  const query = lastCall(h, 'browse').url.split('?')[1].split('&').map(entry => entry.split('='));
  const source = h.page('source', Object.fromEntries(query));
  assert.deepEqual(source.data.list.map(row => row._id), ['policy-two', 'policy-one']);
  source.onIntelTap(tap({ id: 'rejected' }));
  assert.equal(source.data.showDetail, false);
  source.onIntelTap(tap({ id: 'policy-two' }));
  assert.equal(source.data.detailItem._id, 'policy-two');
  assert(source.data.detailAiParts.length > 0);
  for (const [index, expected] of ['风险组合', '研究变量', '服务场景'].entries()) {
    brief.onRoleChange({ detail: { value: String(index) } });
    brief.onSynthTap(tap({ cat: '政策' }));
    assert.equal(brief.data.dpRoleNote, brief.data.role + ' · AI 分析');
    assert.equal(partText(brief.data.dpAiParts), expected);
  }
  const marketing = h.page('marketing');
  assert.equal(marketing.data.historical, true);
  assert.deepEqual(marketing.data.displayLeads, []);
  assert.deepEqual(marketing.data.pagedTodos, []);
  const manual = h.api.saveTodo(h.input({ title: '本机人工事项' }));
  assert.equal(manual.sourceIntelId, '');
  assert.equal(manual.origin, 'manual');
  assert.deepEqual(plain(manual.products), []);
  assert.deepEqual(h.forbidden, []);
});

test('home ranking keeps legacy tags and visibility gates while all three archived briefs stay unchanged', () => {
  const { prepare } = require('../../scripts/history/transform.cjs');
  const { multiDateFixture } = require('../history-preview/fixtures.cjs');
  const archive = multiDateFixture();
  const totals = { '2026-06-08': 37, '2026-06-22': 136, '2026-07-20': 236 };
  for (const brief of archive.briefs) {
    brief.stats.total = totals[brief.date];
    brief.stats.byCategory = { 政策: totals[brief.date] - 2, 同业: 1, 行业: 1 };
  }
  archive.intel.find(item => item._id === 'policy-one').industries.push('人工智能', '碳中和与绿色金融');
  const { dataset } = prepare(archive.intel, archive.briefs, archive.sources);
  dataset.intel.push(...archive.intel.filter(row => ['rejected', 'ambiguous'].includes(row._id)));
  const h = harness(dataset);
  const categories = ['政策', '同业', '行业'];
  const digestBriefs = () => Object.fromEntries(Object.keys(totals).map(date => [date, {
    record: plain(h.api.brief(date)),
    sources: categories.map(category => Array.from(h.api.briefSources(category, date), row => row._id))
  }]));
  const before = digestBriefs();
  assert.equal(before['2026-06-08'].record.synthCards.行业, null);
  assert(before['2026-06-08'].record.unavailable.includes('行业'));
  assert.deepEqual(before['2026-07-20'].sources[0], ['policy-two', 'policy-one']);
  assert.deepEqual(Object.values(before).map(brief => brief.record.stats.total), [37, 136, 236]);

  h.api.saveSettings(h.input({ industries: ['人工智能'], role: '研究员', city: '上海' }));
  for (const label of ['养老科技', '碳中和与绿色金融']) {
    assert(h.api.industryTags.includes(label));
    const matches = h.api.listIntel(h.input({ industry: label, search: label }));
    assert(matches.some(row => row._id === 'policy-one'));
    assert(matches.every(row => row.industries.includes(label)));
  }
  const visibleIds = Array.from(h.api.listIntel(), row => row._id);
  assert(visibleIds.includes('demoted') && visibleIds.includes('excluded-theme'));
  assert(h.api.listIntel(h.input({ industry: '养老科技' })).some(row => row._id === 'excluded-theme'));
  for (const id of ['rejected', 'ambiguous']) {
    assert(!visibleIds.includes(id));
    assert.equal(h.api.listIntel(h.input({ search: id })).length, 0);
    assert.throws(() => h.api.intelDetail(id), /不存在/);
  }
  assert.deepEqual(digestBriefs(), before);
});

test('brief selection navigates with explicit date and never reuses another date’s sources', () => {
  const { prepare } = require('../../scripts/history/transform.cjs');
  const { multiDateFixture } = require('../history-preview/fixtures.cjs');
  const archive = multiDateFixture();
  const { dataset } = prepare(archive.intel, archive.briefs, archive.sources);
  const h = harness(dataset);
  h.page('intel').onBriefTap();
  const page = h.page('brief');
  assert.equal(page.data.dateIndex, 2);
  page.onRoleChange(input('1'));
  const cases = [['2026-06-08', ['previous-policy-0']], ['2026-06-22', ['previous-policy-1']],
    ['2026-07-20', ['policy-two', 'policy-one']]];
  for (const [i, [date, ids]] of cases.entries()) {
    page.onSynthTap(tap({ cat: '政策' }));
    assert(page.data.showDetail);
    page.onDateChange(input(String(i)));
    assert(!page.data.showDetail);
    assert.equal(page.data.vm.dateLabel, date);
    assert.equal(page.data.role, '研究员');
    page.onOpenSource(tap({ cat: '政策' }));
    const url = lastCall(h, 'browse').url;
    assert.equal(url, '/pages/source/source?cat=' + encodeURIComponent('政策') + '&date=' + date);
    const source = h.page('source', { cat: encodeURIComponent('政策'), date });
    assert.equal(source.data.sourceDate, date);
    assert.deepEqual(source.data.list.map(row => row._id), ids);
    source.onIntelTap(tap({ id: ids[0] }));
    assert.equal(source.data.detailItem._id, ids[0]);
    assert.deepEqual(source.data.list.map(row => row._id), ids);
    source.onBack();
  }
  for (const date of [undefined, '2026-07-21', '__proto__']) {
    const source = h.page('source', { cat: '政策', date });
    assert.equal(source.data.list.length, 0);
    assert(source.data.sourceError);
  }
  assert.equal(h.api.briefSources('行业', '2026-06-08').length, 0);
  const conflict = h.page('source', { cat: '行业', date: '2026-06-08' });
  assert.equal(conflict.data.list.length, 0);
  assert(conflict.data.sourceError);
});

test('archive weights affect feed order without modifying preference, brief sources or hotspot eligibility', () => {
  const { enrichmentFixture } = require('../history-preview/enrichment-fixture.cjs');
  const { dataset, data } = enrichmentFixture();
  const base = harness(dataset);
  const h = harness(dataset, undefined, Date, data);
  const ids = (app, filters) => Array.from(app.api.listIntel(app.input(filters)), row => row._id);
  assert(ids(base, {}).indexOf('a-without-priority') < ids(base, {}).indexOf('policy-one'));
  assert(ids(h, {}).indexOf('a-without-priority') > ids(h, {}).indexOf('policy-one'));
  const { rankIntel } = require('../../miniprogram/utils/intel-ranking');
  const tied = { category: '政策', city: '全国', importance: 'normal' };
  const single = { ...tied, _id: 'single-a', industries: ['大模型'] };
  const multiple = { ...tied, _id: 'two-b', industries: ['大模型', '养老科技'] };
  assert.deepEqual(rankIntel([multiple, single], h.api.settings(), null, data.operations.priority), [single, multiple]);
  const synthetic = harness(undefined, undefined, Date, data);
  assert.equal(synthetic.api.mode, 'SYNTHETIC');
  assert.deepEqual(plain(synthetic.api.industryThemes()), []);
  assert.deepEqual(plain(h.api.settings()), plain(base.api.settings()));
  assert.deepEqual(plain(h.api.brief()), plain(base.api.brief()));
  assert.deepEqual(Array.from(h.api.briefSources('政策'), row => row._id),
    Array.from(base.api.briefSources('政策'), row => row._id));
  assert(ids(h, { industry: '养老科技' }).includes('excluded-theme'));
  const elder = ids(h, { theme: '养老科技' });
  assert(!elder.includes('excluded-theme') && elder.includes('demoted'));
  assert.throws(() => ids(h, { theme: '人工智能' }), /范围/);
  const page = h.page('intel');
  page.toggleHotspotMenu(tap());
  assert(page.data.showThemeMenu);
  page.onHotspotTap(tap({ industry: '大模型' }));
  assert.equal(page.data.activeHotspot, '大模型');
  assert.deepEqual(Array.from(page.data.intelList, row => row._id), ['policy-two']);
  assert.throws(() => h.api.priorityIndustries(), /启用运营演示/);
  h.api.setOperatorMode(true);
  assert.deepEqual(plain(h.api.priorityIndustries()), [{ industry: '养老科技', weight: 7 }, { industry: '大模型', weight: 7 }]);
});

test('district and parks use exact city scope, reset dependent choices and retain national sources', () => {
  const { enrichmentFixture } = require('../history-preview/enrichment-fixture.cjs');
  const { dataset, data } = enrichmentFixture();
  const h = harness(dataset, undefined, Date, data);
  const ids = () => Array.from(h.api.listIntel(), row => row._id);
  const profile = h.page('profile');
  const home = h.page('intel');
  profile.selectCity(tap({ v: '上海' }));
  profile.openDistrict();
  assert.deepEqual(plain(profile.data.districts), ['示例东区', '示例西区']);
  profile.selectDistrict(tap({ v: '示例东区' }));
  assert(!ids().includes('pending-pool') && ids().includes('policy-one'));
  assert(ids().includes('demoted'));
  profile.openPark();
  profile.togglePark(tap({ v: '同名园' }));
  profile.togglePark(tap({ v: '另一园' }));
  profile.togglePark(tap({ v: '另一园' }));
  profile.saveParks();
  assert.deepEqual(plain(h.api.settings().parks), ['同名园']);
  assert(!ids().includes('policy-two') && !ids().includes('pending-pool') && ids().includes('policy-one'));
  home.setData({ currentPage: 2 });
  home.onShow();
  assert.equal(home.data.currentPage, 1);
  profile.selectDistrict(tap({ v: '示例西区' }));
  assert.deepEqual(plain(h.api.settings().parks), []);
  profile.selectCity(tap({ v: '北京' }));
  assert.equal(h.api.settings().district, '');
  assert(!ids().includes('combined-city'));
  assert.throws(() => h.api.saveSettings(h.input({ district: '示例西区' })), /范围/);
  assert.deepEqual(Array.from(h.api.listIntel(h.input({ search: '示例器件公司' }))), []);
  profile.selectCity(tap({ v: '全国' }));
  for (const search of ['示例器件公司', '同名园', '合成发布者']) {
    assert(Array.from(h.api.listIntel(h.input({ search })), row => row._id).includes('policy-one'));
  }
});

test('copy actions share the visible ID gate across intel, source and favorites', () => {
  const { enrichmentFixture } = require('../history-preview/enrichment-fixture.cjs');
  const { dataset, data, records } = enrichmentFixture();
  const h = harness(dataset, undefined, Date, data);
  const home = h.page('intel');
  const source = h.page('source', { cat: '政策', date: h.api.date });
  const favorites = h.page('favorites');
  const id = 'policy-one';
  const good = tap({ id, kind: 'source' });
  const content = tap({ id, kind: 'content' });
  for (const page of [home, source, favorites]) {
    page.onCopyIntel(good);
    assert.equal(lastCall(h, 'clipboard').data, records[id].originalUrl);
    page.onCopyIntel(content);
    assert.match(lastCall(h, 'clipboard').data, /AI 分析.*仅供参考/);
  }
  const count = h.calls.filter(call => call.kind === 'clipboard').length;
  home.onCopyIntel(tap({ id: 'policy-two', kind: 'source' }));
  assert.equal(lastCall(h, 'toast').title, '暂无原文链接');
  assert.equal(h.calls.filter(call => call.kind === 'clipboard').length, count);
  h.api.toggleFavorite(id);
  h.api.setOperatorMode(true);
  submitReview(h, id, 'rejected');
  for (const page of [home, source, favorites]) {
    page.onCopyIntel(good);
    page.onCopyIntel(content);
  }
  assert.equal(h.calls.filter(call => call.kind === 'clipboard').length, count);
  assert(!h.api.isFavorite(id));
  assert.deepEqual(h.forbidden, []);
});

function legacyWorkspace() {
  const { dataset, marketing } = historyMarketingFixture();
  const { archiveModule, sha256 } = require('../../miniprogram/utils/dataset-fingerprint');
  const sim = marketing.leads[0];
  const source = dataset.intel.find(item => item._id !== sim.sourceIntelId);
  const lead = (number, sourceIntelId, extra = {}) => ({
    _id: 'legacy-' + String(number).repeat(32), sourceIntelId, legacyStatus: 'pending', archiveDate: '2026-07-20',
    originalInfoDate: '07-19', urgency: 'high', title: '合成历史建议 ' + number, description: '有来源的合成说明',
    actionSuggestion: '核对披露依据', deadlineHint: '本季度内', subjectCompany: '合成企业', park: '',
    targetType: '企业', products: ['历史产品方向'], hasChain: false, hasSasac: false, group: '', match: '', ...extra
  });
  const match = { id: sim._id, scopeSha256: sha256(JSON.stringify(['subject','transaction','project','purpose'].map(k => sim.scope[k]))) };
  const rows = [lead(1, sim.sourceIntelId, { match }), lead(2, sim.sourceIntelId), lead(3, source._id, { legacyStatus: 'adopted' }),
    lead(4, source._id, { legacyStatus: 'ignored' })];
  const projection = { schema: 1, mode: 'HISTORICAL', datasetVersion: dataset.version, datasetSha256: sha256(archiveModule(dataset)),
    archiveSha256: 'c'.repeat(64), leads: rows };
  return { dataset, marketing, projection, rows, sim };
}

test('same-event legacy advice shares one adoption with a verified official match and histories stay read-only', () => {
  const { dataset, marketing, projection, rows, sim } = legacyWorkspace();
  const h = harness(dataset, marketing, Date, undefined, projection);
  const page = h.page('marketing');
  const formal = h.api.listLeads().find(item => item._id === sim._id);
  assert.equal(formal.alternatives[0]._id, rows[0]._id);
  assert.equal(formal.origin, 'simbank');
  assert(formal.sameSourceUnconfirmed);
  assert(h.api.listLeads().some(item => item._id === rows[1]._id));
  page.onLeadView(tap({ view: 'adopted' }));
  assert.equal(page.data.displayLeads[0]._id, rows[2]._id);
  assert.throws(() => h.api.getLead(rows[2]._id), /已处理/);
  assert.throws(() => h.api.adoptLead(rows[2]._id), /已处理/);
  page.onLeadView(tap({ view: 'ignored' }));
  assert.equal(page.data.displayLeads[0]._id, rows[3]._id);
  assert.equal(h.api.listTodos().length, 0);
  const result = h.api.adoptLead(rows[0]._id);
  assert.equal(h.api.adoptLead(sim._id).outcome, 'ALREADY_ADOPTED');
  const todo = h.api.getTodo(result.todoId);
  assert.equal(todo.matchStatus, 'verify');
  assert.equal(todo.deadline, '');
  assert.deepEqual(plain(todo.productIds), sim.matches.filter(row => row.status === 'verify').map(row => row.id));
  h.api.deleteTodo(todo._id);
  assert.equal(h.api.adoptLead(rows[0]._id).outcome, 'ALREADY_ADOPTED');
  assert(h.api.listLeads().some(item => item._id === rows[1]._id));
});

test('manual lead edits leave original advice and matcher evidence intact, and reject stale edits after review', () => {
  const { dataset, marketing, projection, rows, sim } = legacyWorkspace();
  const h = harness(dataset, marketing, Date, undefined, projection);
  const page = h.page('marketing');
  const initial = plain(h.api.leadMatch(sim._id, sim.matches[0].id).match);
  page.onEditLead(tap({ id: sim._id }));
  page.onEditFormInput(input('人工标题', { f: 'title' }));
  page.onEditFormInput(input('人工备注', { f: 'remark' }));
  page.onEditFormInput(input('确认公示', { f: 'actionPlan' }));
  page.onEditUrgency(tap({ u: 'urgent' }));
  page.onSaveEdit();
  assert.equal(h.api.getLead(sim._id).followUp.title, '人工标题');
  assert.deepEqual(plain(h.api.leadMatch(sim._id, sim.matches[0].id).match), initial);
  assert.throws(() => h.api.editLead(h.input({ id: sim._id, products: ['改写'] })), /只可修改/);
  assert.equal(h.api.getLead(rows[0]._id).actionSuggestion, '核对披露依据');
  page.onEditLead(tap({ id: rows[0]._id }));
  assert(page.data.showEditForm);
  h.api.setOperatorMode(true);
  submitReview(h, sim.sourceIntelId, 'rejected');
  page.onShow();
  assert.equal(page.data.showEditForm, false);
  for (const id of [rows[0]._id, rows[1]._id, sim._id]) {
    assert.throws(() => h.api.getLead(id), /来源已剔除/);
    assert.throws(() => h.api.adoptLead(id), /来源已剔除/);
    assert.throws(() => h.api.editLead(h.input({ id })), /来源已剔除/);
  }
  assert(!h.api.listLeads().some(item => item.sourceIntelId === sim.sourceIntelId));
});

test('manual historical todos remain available without any valid lead projection and reject evidence mutation', () => {
  const { dataset, projection } = legacyWorkspace();
  const h = harness(dataset, undefined, Date, undefined, { ...projection, datasetVersion: 'stale' });
  const page = h.page('marketing');
  assert.equal(page.data.marketingReady, false);
  page.onTabSwitch(tap({ tab: 'todos' }));
  page.onNewTodo();
  for (const [field, value] of Object.entries({ title: '手工任务', targetOrg: '合成主体', location: '手录地点', remark: '待核' })) {
    page.onFormInput(input(value, { f: field }));
  }
  page.onSaveTodo();
  const [todo] = h.api.listTodos();
  assert.equal(todo.origin, 'manual');
  assert.equal(todo.sourceIntelId, '');
  assert.equal(todo.deadline, '');
  assert.equal(todo.location, '手录地点');
  assert.throws(() => h.api.saveTodo(h.input({ id: todo._id, sourceIntelId: 'fake' })), /只可修改/);
  page.onEditTodo(tap({ id: todo._id }));
  page.onFormInput(input('改名', { f: 'title' }));
  page.onSaveTodo();
  assert.equal(h.api.getTodo(todo._id).title, '改名');
  page.onToggleTodo(tap({ id: todo._id }));
  assert(h.api.getTodo(todo._id).completed);
  page.onToggleTodo(tap({ id: todo._id }));
  assert(!h.api.getTodo(todo._id).completed);
  page.onDeleteTodo(tap({ id: todo._id }));
  assert.equal(h.api.listTodos().length, 0);
});
