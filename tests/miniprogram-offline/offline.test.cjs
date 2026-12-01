'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');
const mini = path.join(root, 'miniprogram');
const activeDataset = path.join(mini, 'demo-data/active-dataset.js');
const names = ['intel', 'brief', 'source', 'marketing', 'profile'];
const routes = names.map(name => 'pages/' + name + '/' + name);
const read = rel => fs.readFileSync(path.join(mini, rel), 'utf8');
const config = JSON.parse(read('app.json'));
const nativeMethods = [
  'getWindowInfo', 'getMenuButtonBoundingClientRect', 'createSelectorQuery',
  'showToast', 'showModal', 'navigateTo', 'switchTab', 'navigateBack'
];
const nativeElements = new Set(['page-meta', 'view', 'block', 'text', 'image', 'input', 'scroll-view', 'picker', 'textarea']);
const directions = new Set(['browse', 'back', 'tab']);

function modulePath(parent, request) {
  assert.match(request, /^\.\.?\/[a-zA-Z0-9/.-]+$/);
  const candidate = path.resolve(path.dirname(parent), request);
  const file = candidate.endsWith('.js') ? candidate : candidate + '.js';
  assert(file.startsWith(mini + path.sep), 'Module escaped the mini program');
  assert(file === activeDataset || fs.statSync(file).isFile(), 'Missing local module ' + request);
  return file;
}

function harness(historicalDataset) {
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
    wx, App(definition) { app = definition; },
    Page(definition) { definitions.set(loadingPage, definition); },
    getCurrentPages: () => stack.slice()
  }, { codeGeneration: { strings: false, wasm: false } });

  function load(file) {
    if (modules.has(file)) return modules.get(file).exports;
    const source = file === activeDataset
      ? historicalDataset ? 'module.exports = ' + JSON.stringify(historicalDataset)
        : "module.exports = { ...require('./fixtures'), mode: 'SYNTHETIC' };"
      : fs.readFileSync(file, 'utf8');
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
  const value = read('pages/' + name + '/' + name + '.wxml').replace(/<!--[\s\S]*?-->/g, '');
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

test('app registers exactly five pages and three tabs with local assets', () => {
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
    for (const [, specifier] of xml.matchAll(/\bsrc="([^"]+)"/g)) checkAsset(xmlPath, specifier);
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
  assert.deepEqual(plain(h.api.settings()), { city: '全国', role: '总行管理层', industries: [] });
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
  page.toggleIndustry(tap({ v: '工业软件' }));
  page.saveIndustry();
  assert.deepEqual(plain(h.api.settings()), { city: '上海', role: '研究员', industries: ['工业软件'] });
  const intel = h.page('intel');
  assert(intel.data.intelList.every(item => ['上海', '全国'].includes(item.city)));
  assert.equal(intel.data.themeIndustries[0], '工业软件');
  assert.equal(h.page('brief').data.role, '研究员');
  page.openIndustry();
  page.toggleIndustry(tap({ v: '人工智能' }));
  page.closePicker();
  assert.deepEqual(page.data.selectedIndustries, ['工业软件']);
  assert.equal(page.data.showIndustryPicker, false);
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

test('adapter rejects unconnected workflow operations and any unregistered or malformed route', () => {
  const h = harness();
  for (const operation of ['generateLead', 'recomputeBrief', 'rejectIntel', 'demoteBrief', 'login', 'request', 'constructor', '__proto__']) {
    assert.throws(() => h.adapter.request(operation), /尚未接入/);
  }
  for (const page of ['agent', 'webview', 'favorites', 'approval', 'https://example.invalid', '__proto__']) {
    assert.throws(() => h.api.navigate(page), /不在本地演示范围/);
  }
  assert.throws(() => h.api.navigate('source', '同业?external=1'), /不在本地演示范围/);
  assert.throws(() => h.api.navigate('intel', 'missing-id'), /不存在/);
  assert.throws(() => h.api.saveSettings(h.input({ isAdmin: true })), /不可修改/);
  assert.deepEqual(h.calls, []);
});

test('workspace code contains only the allowlisted local native calls and removes sensitive routes and configuration', () => {
  const forbidden = /\b(?:https?|wss?):\/\/|\bwx[a-f\d]{16}\b|REAL_INTEL_READONLY|INTEL_CLOUD_ENV|recovery-(?:transport|session)|\b(?:wsToken|wsUrl|envId|apiKey|secretId|cloudfunctionRoot)\b|上海银行|上银|Bank of Shanghai|bosc\.(?:cn|com)|本行|我行|行内|深蓝|内部体验|申请体验|科创投联贷|选择权贷款|远期共赢利息贷款|安企贷|孵化贷|@import\s+['"]https?/i;
  const unconnected = /\/pages\/(?:agent|review|monitor|approval|webview|feedback|favorites|welcome|about)\/|\b(?:onAskAgent|onAskDeepblue|onSaveTap|onDemoShare|onApplyAccess|onReApply|onFavoriteTap)\b|管理员|真实模型配额|重算简报|生成新商机/;
  const code = fs.readdirSync(mini, { recursive: true }).filter(rel =>
    path.join(mini, rel) !== activeDataset && /\.(?:js|json|wxml|wxss)$/.test(rel));
  assert.equal(code.length, 30);
  assert(code.includes('demo-data/dataset.js'));
  for (const rel of code) {
    const value = read(rel);
    assert.doesNotMatch(value, forbidden, rel);
    assert.doesNotMatch(value, unconnected, rel);
    if (!rel.endsWith('.js')) continue;
    assert.doesNotMatch(value, /\beval\s*\(|\bnew\s+Function\b|\bimport\s*\(|\bglobalThis\b|\bprocess\b|\bXMLHttpRequest\b|\bWebSocket\b|\bfetch\s*\(/, rel);
    const uses = [...value.matchAll(/\bwx\b/g)].map(match => value.slice(match.index).match(/^wx\s*\.\s*([a-zA-Z]\w*)/)?.[1]);
    assert(uses.every(method => nativeMethods.includes(method)), 'Nonlocal native call in ' + rel);
    const imports = [...value.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g)];
    assert.equal(imports.length, [...value.matchAll(/\brequire\s*\(/g)].length, rel + ' has a dynamic module load');
    for (const [, request] of imports) modulePath(path.join(mini, rel), request);
  }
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
  assert(!h.api.listIntel(h.input({ industry: '养老科技' })).some(row => row._id === 'excluded-theme'));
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
    assert.match(brief.data.dpRoleNote, /历史 AI 分析/);
    assert.equal(partText(brief.data.dpAiParts), expected);
  }
  const marketing = h.page('marketing');
  assert.equal(marketing.data.historical, true);
  assert.deepEqual(marketing.data.displayLeads, []);
  assert.deepEqual(marketing.data.pagedTodos, []);
  assert.throws(() => h.api.saveTodo(h.input({ title: '不会写入' })), /尚未接入/);
  assert.deepEqual(h.forbidden, []);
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
