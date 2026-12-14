'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '../..');
const mini = path.join(root, 'miniprogram');
const activeDataset = path.join(mini, 'demo-data/active-dataset.js');
const activeMarketing = path.join(mini, 'demo-data/active-marketing.js');
const activeEnrichment = path.join(mini, 'demo-data/active-enrichment.js');
const legacyMarketing = path.join(mini, 'demo-data/active-legacy-marketing.js');
const productDetails = path.join(mini, 'demo-data/active-product-details.js');
const agentAccess = path.join(mini, 'demo-data/active-agent.js');
const names = ['intel', 'brief', 'agent', 'source', 'marketing', 'profile', 'review', 'favorites', 'welcome', 'monitor'];
const routes = names.map(name => 'pages/' + name + '/' + name);
const endpoint = path.join(mini, 'utils/mobile-endpoint.js');
const tracked = rel => execFileSync('git', ['show', 'HEAD:' + rel], { cwd: root, encoding: 'utf8' });
const publicEndpoint = tracked('miniprogram/utils/mobile-endpoint.js');
const read = rel => rel === 'utils/mobile-endpoint.js' ? publicEndpoint : fs.readFileSync(path.join(mini, rel), 'utf8');
const config = JSON.parse(read('app.json'));
const nativeMethods = [
  'getWindowInfo', 'getMenuButtonBoundingClientRect', 'createSelectorQuery',
  'showToast', 'showModal', 'navigateTo', 'switchTab', 'navigateBack', 'setClipboardData'
];
const nativeElements = new Set(['page-meta', 'view', 'block', 'text', 'image', 'input', 'scroll-view', 'picker', 'textarea', 'template', 'button']);
const directions = new Set(['browse', 'back', 'tab']);

function modulePath(parent, request) {
  assert.match(request, /^\.\.?\/[a-zA-Z0-9/.-]+$/);
  const candidate = path.resolve(path.dirname(parent), request);
  const file = candidate.endsWith('.js') ? candidate : candidate + '.js';
  assert(file.startsWith(mini + path.sep), 'Module escaped the mini program');
  assert([activeDataset, activeMarketing, activeEnrichment, legacyMarketing, productDetails, agentAccess].includes(file) || fs.statSync(file).isFile(), 'Missing local module ' + request);
  return file;
}

function harness(datasetOverride, marketingOverride, clock = Date, enrichmentOverride, legacyOverride, cityParksOverride) {
  const modules = new Map();
  const definitions = new Map();
  const calls = [];
  const forbidden = [];
  const intervals = new Set();
  const stack = ['/' + routes[0]];
  let app, loadingPage;
  const actions = {
    getDeviceInfo: () => ({ platform: cityParksOverride ? 'devtools' : 'ios' }),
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
        selectAll() { selected.push(null); return { fields: () => query }; },
        exec(callback) {
          callback(selected.map(selector => selector === null ? [] : selector === '.page-header' ? { bottom: 112 } : { height: 240 }));
        }
      };
      return query;
    },
    setClipboardData({ data }) { calls.push({ kind: 'clipboard', data }); },
    showToast({ title }) { calls.push({ kind: 'toast', title }); },
    showModal({ title, content, showCancel, success }) {
      calls.push({ kind: 'modal', title, content, showCancel });
      if (success) success({ confirm: true });
    },
    navigateTo({ url }) { record('browse', url); stack.push(url); },
    switchTab({ url }) { record('tab', url); stack.splice(0, stack.length, url); },
    navigateBack({ delta }) { assert.equal(delta, 1); stack.pop(); record('back', stack.at(-1)); }
  };
  if (cityParksOverride) actions.getStorageSync = key => {
    assert.equal(key, 'deepblue:city-parks:2026-08-14');
    calls.push({ kind: 'city-parks-read' });
    return cityParksOverride;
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
    wx, Date: clock, setInterval(callback) { intervals.add(callback); return callback; },
    clearInterval(callback) { intervals.delete(callback); }, App(definition) { app = definition; },
    Page(definition) { definitions.set(loadingPage, definition); },
    getCurrentPages: () => stack.slice()
  }, { codeGeneration: { strings: false, wasm: false } });

  function load(file) {
    if (modules.has(file)) return modules.get(file).exports;
    if (file === agentAccess) throw new Error('Missing agent pairing in offline fixture');
    if (file === productDetails) throw new Error('Missing optional product description fixture');
    if (file === legacyMarketing && legacyOverride === undefined) throw new Error('Missing legacy marketing fixture');
    if (file === activeEnrichment && enrichmentOverride === undefined) throw new Error('Missing local enrichment fixture');
    if (file === activeMarketing && marketingOverride === undefined) throw new Error('Missing local marketing fixture');
    const source = file === endpoint ? publicEndpoint : file === activeDataset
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

  return { calls, forbidden, app, api, adapter, page, definition, wx, intervals,
    transport: load(path.join(mini, 'utils/agent-transport.js')),
    input: value => vm.runInContext('JSON.parse(' + JSON.stringify(JSON.stringify(value)) + ')', context) };
}

function plain(value) { return JSON.parse(JSON.stringify(value)); }
function tap(data = {}) { return { currentTarget: { dataset: data } }; }
function input(value, data) { return { ...tap(data), detail: { value } }; }
function partText(parts) { return parts.map(part => part.text ?? part.inlines?.map(segment => segment.text).join('')).filter(Boolean).join(' '); }
function lastCall(h, kind) { return h.calls.filter(call => call.kind === kind).at(-1); }

function expandTemplate(filename) {
  return read(filename).replace(/<include\s+src="([^"]+)"\s*\/>/g, (tag, include) => {
    const target = path.normalize(path.join(path.dirname(filename), include));
    assert(['templates/intel-detail.wxml', 'templates/detail-markdown-part.wxml'].includes(target));
    checkAsset(path.join(mini, filename), include);
    return expandTemplate(target);
  });
}

function inspectTemplate(name, definition) {
  const filename = 'pages/' + name + '/' + name + '.wxml';
  const value = expandTemplate(filename).replace(/<!--[\s\S]*?-->/g, '');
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

test('app registers the restored welcome page and retains three tabs', () => {
  const welcome = 'pages/welcome/welcome';
  assert.deepEqual(config.pages, [welcome, ...routes.filter(route => route !== welcome)]);
  assert.equal(config.window.navigationBarTitleText, '深蓝智研');
  assert.deepEqual(config.tabBar.list.map(item => item.pagePath), ['pages/intel/intel', 'pages/marketing/marketing', 'pages/profile/profile']);
  const files = new Set();
  for (const name of names) for (const ext of ['js', 'json', 'wxml', 'wxss']) files.add('pages/' + name + '/' + name + '.' + ext);
  for (const file of ['app.js', 'app.json', 'app.wxss', 'sitemap.json']) files.add(file);
  for (const rel of files) assert(fs.statSync(path.join(mini, rel)).isFile());
  for (const item of config.tabBar.list) for (const key of ['iconPath', 'selectedIconPath']) {
    checkAsset(path.join(mini, 'app.json'), item[key]);
    assert.deepEqual([...fs.readFileSync(path.join(mini, item[key])).subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  }
  assert.deepEqual(JSON.parse(read(config.sitemapLocation)).rules, [{ action: 'disallow', page: '*' }]);
  const project = JSON.parse(tracked('project.config.json'));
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
      if (specifier.startsWith('{{')) assert(['{{brandLogo}}', '{{welcomeImage}}', '{{thinkingImage}}', '{{emptyImage}}', '{{homeBriefBackground || briefVM.background}}', '{{headerPhoto}}'].includes(specifier));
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
  assert.equal(page.data.totalPages, 1);
  assert.equal(page.data.briefVM.total, 7);
  assert.equal(page.data.intelList.length, 7);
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
  const industryRows = h.api.listIntel(h.input({ industry: '人工智能' }));
  assert(industryRows.length > 0 && industryRows.every(item => item.industries.includes('人工智能')));
  page.onBriefTap();
  assert.equal(lastCall(h, 'browse').url, '/pages/brief/brief');
});

test('shared detail keeps every table cell and sizes text, amount and date columns separately', () => {
  const fixtures = require('../../miniprogram/demo-data/fixtures');
  const id = 'intel-industry-1';
  const detail = [
    '| 属性 | 说明 |',
    '| --- | --- |',
    '| 范围 | 适用于科技企业和科研服务机构 |'
  ].join('\n');
  const analysis = [
    '| 机构 | 金额 | 日期 | 投向 |',
    '| --- | --- | --- | --- |',
    '| 示例研发机构 | 12亿元 | 2026-08-14 | 科技企业成长阶段的设备及研发项目 | 补充范围 |'
  ].join('\n');
  const intel = fixtures.intel.map(row => row._id === id ? { ...row, detail, analysis } : row);
  const home = harness({ ...fixtures, intel, mode: 'SYNTHETIC' }).page('intel');
  home.openIntel(id);
  const [small] = home.data.detailParts;
  const [wide] = home.data.detailAiParts;
  assert.deepEqual(small.columnIndexes, [0, 1]);
  assert(small.tableMinWidth < 300);
  assert.deepEqual(wide.columnIndexes, [0, 1, 2, 3, 4]);
  assert.equal(wide.rows[0].cells[4], '补充范围');
  const [name, amount, date, description] = [...wide.columnTracks.matchAll(/(\d+)fr/g)].map(match => Number(match[1]));
  assert(amount < date && date < name && name < description);
});

test('home and sticky controls share the same tabs, with an unread indicator tied to visible items', () => {
  const h = harness();
  const home = h.page('intel');
  const template = read('pages/intel/intel.wxml');
  assert.equal([...template.matchAll(/<template is="intel-controls"/g)].length, 2);
  assert.equal([...template.matchAll(/<template name="intel-controls"/g)].length, 1);
  assert.match(template, /产业热点/);
  assert.doesNotMatch(template, /onThemeTap|themeIndustries/);
  assert.deepEqual(home.data.categories.map(tab => tab.label), ['最新', '要闻', '政策', '同业', '行业']);
  assert.match(template, /<text class="brief-title">每日科创金融简报<\/text>/);
  const brief = read('pages/brief/brief.wxml');
  assert.match(brief, /<text class="bf-h1">每日科创金融简报<\/text>/);
  assert.doesNotMatch(brief, /DAILY BRIEF/);
  assert.equal(home.data.hasUnreadIntel, true);
  home.onMainScroll({ detail: { scrollTop: 240 } });
  assert(home.data.filterFixed);
  home.onCategoryTap(tap({ cat: '只看重要' }));
  assert(home.data.intelList.every(row => row.importance === 'important'));
  home.onSearchInput(input('找不到的合成关键词'));
  assert.equal(home.data.intelList.length, 0);
  assert.equal(home.data.hasUnreadIntel, false);
  home.onSearchInput(input(''));
  assert.equal(home.data.hasUnreadIntel, true);
  for (const item of h.api.listIntel()) h.api.intelDetail(item._id);
  home.onShow();
  assert(!home.data.hasUnreadIntel);
  home.onMainScroll({ detail: { scrollTop: 0 } });
  assert(!home.data.filterFixed);
});

test('the hotspot backdrop keeps the visible Ask DeepBlue button actionable', () => {
  const h = harness();
  const home = h.page('intel');
  const rects = {
    '.main-scroll .ask-capsule': { left: 305, right: 375, top: 420, bottom: 460 },
    '.freeze-fixed .ask-capsule': { left: 305, right: 375, top: 112, bottom: 152 }
  };
  h.wx.createSelectorQuery = () => {
    let rect;
    const query = { in: () => query, select(selector) {
      rect = rects[selector];
      return { boundingClientRect() {} };
    }, exec(callback) { callback([rect]); } };
    return query;
  };
  home.setData({ showThemeMenu: true });
  home.onHotspotBackdropTap({ detail: { x: 180, y: 440 } });
  assert(!home.data.showThemeMenu);
  assert(!lastCall(h, 'browse'));
  for (const [filterFixed, y] of [[false, 440], [true, 132]]) {
    home.setData({ showThemeMenu: true, filterFixed });
    home.onHotspotBackdropTap({ detail: { x: 340, y } });
    assert(!home.data.showThemeMenu);
    assert.equal(lastCall(h, 'browse').url, '/pages/agent/agent');
    h.api.back();
  }
});

test('restored agent page stays unavailable without local pairing and never simulates a response', async () => {
  const h = harness();
  h.page('intel').onAgentEntry();
  assert.equal(lastCall(h, 'browse').url, '/pages/agent/agent');
  const agent = h.page('agent');
  await Promise.resolve();
  agent.onInput(input('问一个问题'));
  agent.sendMessage();
  assert.equal(agent.data.available, false);
  assert.equal(agent.data.messages.length, 0);
  assert.deepEqual(h.forbidden, []);
});

test('preset guide types locally and stays out of authorized chat, follow-up and lead state', async () => {
  const h = harness();
  h.page('intel').onAgentEntry();
  const agent = h.page('agent');
  await Promise.resolve();
  assert.equal(agent.data.available, false);
  assert.equal(agent.data.guideQuestion, '请告诉我如何使用深蓝智研？');
  agent.onPresetGuide();
  agent.onPresetGuide();
  assert.equal(h.intervals.size, 1);
  assert(agent.data.guide.typing);
  assert.equal(agent.data.guide.parts.length, 0);
  for (const tick of h.intervals) tick();
  assert(agent.data.guide.parts[0].inlines[0].text.startsWith('你好'));
  assert(agent.data.guide.typing);
  for (let count = 0; count < 150 && h.intervals.size; count++) for (const tick of h.intervals) tick();
  assert.equal(h.intervals.size, 0);
  assert.equal(agent.data.guide.typing, false);
  const table = agent.data.guide.parts.find(part => part.type === 'table');
  assert.deepEqual(table.headers.map(cell => cell.inlines[0].text), ['板块', '能帮你做什么']);
  assert.deepEqual(table.rows.map(row => row.cells[0].inlines[0].text), ['📋 情报', '⚡ 营销', '💬 智能体']);
  assert.equal(table.columnTracks, 'minmax(0, 28fr) minmax(0, 72fr)');
  assert.equal(table.tableMinWidth, 0);
  assert.deepEqual(agent.data.messages, []);
  assert.equal(agent.priorId, undefined);
  assert.deepEqual(h.forbidden, []);

  agent.setData({ available: true });
  const actions = [];
  h.transport.run = (kind, request) => {
    actions.push([kind, plain(request)]);
    return { promise: Promise.resolve({ id: 'live-turn', answer: '已核验。', sources: [],
      sections: [{ markdown: '已核验。', sources: [] }] }) };
  };
  agent.onFollowUp(tap({ id: 'offline-guide' }));
  agent.onLeadFromReply(tap({ id: 'offline-guide' }));
  assert.deepEqual(actions, []);
  agent.onInput(input('新业务问题'));
  agent.sendMessage();
  await Promise.resolve();
  assert.deepEqual(actions, [['chat', { question: '新业务问题', sourceId: '', settings: plain(h.api.settings()) }]]);
  assert.deepEqual(agent.data.messages.map(row => row.id), ['live-turn']);
});

test('accepted turns consume the composer, while a pre-acceptance rejection retains its draft and quote', async t => {
  for (const terminal of ['success', 'failure', 'cancel', 'rejected']) await t.test(terminal, async () => {
    const { dataset } = historyMarketingFixture();
    const h = harness(dataset);
    if (terminal === 'success') h.transport.profile = () => 'cvm-test';
    const sourceId = h.api.listIntel()[0]._id;
    const question = '请核对项目的资金安排和可行服务';
    const flush = () => new Promise(resolve => setImmediate(resolve));
    let probes = 0, calls = 0, cancels = 0;
    let settle, refresh, accept, preview;
    h.transport.status = () => ++probes === 1
      ? Promise.resolve({ modelReady: true, state: 'CONNECTED', knowledgeMatches: 2 })
      : new Promise(resolve => { refresh = resolve; });
    h.transport.run = (kind, request, onChunk, onAccepted) => {
      calls++;
      assert.equal(kind, 'chat');
      assert.equal(request.sourceId, sourceId);
      assert.equal(request.question, question);
      accept = onAccepted;
      preview = onChunk;
      return {
        promise: new Promise((resolve, reject) => { settle = { resolve, reject }; }),
        cancel() { cancels++; }
      };
    };
    h.api.navigate('agent', sourceId);
    const agent = h.page('agent');
    await flush();
    assert.equal(agent.data.available, true);
    agent.onInput(input(question));
    agent.sendMessage();
    assert.equal(calls, 1);
    if (terminal !== 'rejected') {
      accept({ historicalReplay: false });
      assert.equal(agent.data.draft, '');
      assert.equal(agent.data.quote, null);
      assert.equal(agent.data.pendingTurn.quote._id, sourceId);
      assert.equal(agent.data.scrollTarget, agent.data.pendingTurn.anchor);
      const { scrollTarget, scrollTop } = agent.data;
      preview('**先核实公开事实。**');
      preview('\n\n- 联系企业财务负责人。');
      assert(agent.data.previewParts.some(part => part.type === 'list-item'));
      assert.equal(agent.data.messages.length, 0);
      agent.copyReply(tap({ id: agent.data.pendingTurn.anchor }));
      assert.equal(lastCall(h, 'clipboard'), undefined);
      assert.equal(agent.data.scrollTarget, scrollTarget);
      assert.equal(agent.data.scrollTop, scrollTop);
    }
    if (terminal === 'failure' || terminal === 'rejected') settle.reject(new Error('未交付回答。'));
    if (terminal === 'cancel') {
      agent.cancel();
      assert.equal(probes, 1);
      assert.equal(cancels, 1);
      assert.equal(agent.data.available, false);
    }
    if (terminal === 'success' || terminal === 'cancel') settle.resolve({ id: 'turn-1', answer: '收到完整结果。', sources: [],
      sections: [{ markdown: '收到完整结果。', sources: [] }] });
    await flush();
    assert.equal(probes, 2);
    assert.equal(agent.data.messages.length, terminal === 'success' ? 1 : 0);
    assert.deepEqual(agent.data.previewParts, []);
    assert.equal(agent.data.available, false);
    assert.equal(agent.data.canRetry, false);
    agent.sendMessage();
    agent.retry();
    refresh({ modelReady: false, state: 'CONNECTED', knowledgeMatches: 2 });
    await flush();
    assert.equal(agent.data.available, false);
    assert.equal(agent.data.canRetry, false);
    assert.match(agent.data.notice, /授权已关闭或额度已用完/);
    assert.equal(agent.data.draft, terminal === 'rejected' ? question : '');
    assert.equal(agent.data.quote?._id, terminal === 'rejected' ? sourceId : undefined);
    if (terminal === 'success') {
      assert.equal(agent.data.messages[0].quote._id, sourceId);
      assert.equal(agent.data.messages[0].profile, 'cvm-test');
    }
    agent.sendMessage();
    agent.retry();
    assert.equal(calls, 1);
    assert.deepEqual(h.forbidden, []);
  });
  const template = read('pages/agent/agent.wxml');
  assert.match(template, /wx:if="{{available && canRetry && \(!deepSelected \|\| deepReady\)}}"[^>]*bindtap="retry"/);
  assert.match(template, /disabled="{{!\(deepSelected \? deepReady : standardReady\) \|\| !draft}}"[^>]*bindtap="sendMessage"/);
});

test('streamed Agent tables stay hidden until complete, then keep their final columns and rows', async () => {
  const { dataset } = historyMarketingFixture();
  const h = harness(dataset);
  const agent = h.page('agent');
  const chunks = [
    '先核对**', '适用条件**。\n\n## 项目', '核对\n',
    '| 项目 | 金额 | 日期 | 适用范围 |\n| --- | --- | --- | --- |\n',
    '| 研发 | 300万元 | 2026-07-20 | 部分', '公开条件 |\n',
    '| 设备 | 80万元 | 2026-07-21 | 以有效证明材料为准 |\n',
    '\n核对后再讨论下一步。'
  ];
  let push, accept, finish;
  h.transport.run = (_kind, _request, onChunk, onAccepted) => {
    push = onChunk;
    accept = onAccepted;
    return { promise: new Promise(resolve => { finish = resolve; }) };
  };
  await new Promise(resolve => setImmediate(resolve));
  agent.setData({ available: true });
  agent.onInput(input('有哪些公开条件？'));
  agent.sendMessage();
  accept({ historicalReplay: false });
  const { scrollTop, scrollTarget } = agent.data;

  for (const [idx, chunk] of chunks.entries()) {
    push(chunk);
    if (idx === chunks.length - 1) break;
    assert(!agent.data.previewParts.some(part => part.type === 'table'));
    assert.doesNotMatch(JSON.stringify(agent.data.previewParts), /\*\*|\|/);
  }
  const table = agent.data.previewParts.find(part => part.type === 'table');
  assert.equal(table.rows.length, 2);
  assert.equal(table.headers.length, 4);
  assert(table.tableMinWidth > 340);
  assert.equal(agent.data.scrollTop, scrollTop);
  assert.equal(agent.data.scrollTarget, scrollTarget);
  const answer = chunks.join('');
  finish({ id: 'table-preview', answer, sources: [], sections: [{ markdown: answer, sources: [] }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(agent.data.messages[0].parts.find(part => part.type === 'table'), table);
  assert.deepEqual(agent.data.previewParts, []);
});

test('a failed turn can only offer manual retry when an updated session still has budget', async () => {
  const { dataset } = historyMarketingFixture();
  const h = harness(dataset);
  let probes = 0, calls = 0;
  h.transport.status = async () => {
    probes++;
    return { modelReady: true, state: 'CONNECTED', knowledgeMatches: 2 };
  };
  h.transport.run = (_kind, _request, _chunk, onAccepted) => {
    calls++;
    return { promise: Promise.resolve().then(() => {
      onAccepted({ historicalReplay: false });
      throw new Error('连接失败');
    }) };
  };
  const agent = h.page('agent');
  await new Promise(resolve => setImmediate(resolve));
  agent.onInput(input('合成问题'));
  agent.sendMessage();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(probes, 2);
  assert.equal(calls, 1);
  assert.equal(agent.data.available, true);
  assert.equal(agent.data.canRetry, true);
  agent.retry();
  assert.equal(agent.data.draft, '合成问题');
  assert.equal(calls, 1);
});

test('completed Agent replies reuse native Markdown and sources; mismatched bodies never enter the transcript', async () => {
  const h = harness();
  const agent = h.page('agent');
  await Promise.resolve();
  const { renderAnswer } = require('../../scripts/agent/answer.cjs');
  const answer = '**按适用范围筛选。** "窗口"以公开细则为准。\n\n## 两类申报窗口\n| 项目 | 公告窗口 | 首个动作 |\n| --- | --- | --- |\n| **研发** | 30日 | 核对对象 |';
  const { sections } = renderAnswer(answer, { intel: [], knowledge: [
    { id: 'guide', title: '公开细则，2026-06-18', text: '核对适用对象。' },
    { id: 'FK-K-MOD-02', title: '02 科技产业研究 AI 人工智能 芯片', text: '核对行业范围。' },
    { id: 'separate-guide', title: '02 行业指南', text: '核对适用场景。' },
    { id: 'file-guide', title: 'archives/docs/企业研究指南.pdf', text: '核对文件。' },
    { id: 'partner-guide', title: 'archives/partner.pdf', text: '核对合作事项。',
      product: { name: '合作方正式资料', status: 'partner_reference' } }
  ] });
  const sources = sections[0].sources;
  let next = { id: 'policy-turn', answer, sections, sources };
  h.transport.run = () => ({ promise: Promise.resolve(next) });
  const send = async () => {
    agent.setData({ available: true });
    agent.onInput(input('怎样核对申报条件？'));
    agent.sendMessage();
    await new Promise(resolve => setImmediate(resolve));
  };
  await send();
  assert.equal(agent.data.messages.length, 1);
  const { parts, citations } = agent.data.messages[0];
  assert.equal(citations.length, sources.length);
  assert(parts.some(part => part.type === 'heading'));
  assert.deepEqual(parts[0].inlines.map(({ text, bold }) => [text, bold]),
    [['按适用范围筛选。', true], [' "窗口"以公开细则为准。', false]]);
  const table = parts.find(part => part.type === 'table');
  assert.deepEqual(table.headers.map(cell => cell.inlines[0].text), ['项目', '公告窗口', '首个动作']);
  assert.deepEqual(table.rows[0].cells[0].inlines, [{ text: '研发', bold: true, segIdx: 0 }]);
  assert.equal(agent.data.messages[0].referencesOpen, undefined);
  agent.toggleReferences(tap({ id: 'policy-turn' }));
  assert.equal(agent.data.messages[0].referencesOpen, true);
  const { bankSources, partnerSources } = agent.data.messages[0];
  assert.deepEqual(bankSources.map(row => [row.displayTitle, row.displayDate]), [
    ['公开细则', '2026-06-18'], ['科技产业研究 AI 人工智能 芯片', ''], ['02 行业指南', ''], ['企业研究指南', '']
  ]);
  assert.deepEqual(partnerSources.map(row => [row.displayTitle, row.displayDate]), [['合作方正式资料', '']]);
  assert.equal(agent.data.messages[0].citations[0].title, '公开细则，2026-06-18');
  agent.toggleReferences(tap({ id: 'policy-turn' }));
  assert.equal(agent.data.messages[0].referencesOpen, false);
  agent.openKnowledge(tap({ message: 'policy-turn', id: sections[0].sources[0].id }));
  assert.equal(lastCall(h, 'modal').content, sections[0].sources[0].excerpt);
  agent.copyReply(tap({ id: 'policy-turn' }));
  assert.equal(lastCall(h, 'clipboard').data, answer);
  next = { ...next, id: 'mismatch', answer: '独立未校验正文。' };
  await send();
  assert.equal(agent.data.messages.length, 1);
  assert.match(agent.data.error, /未收到通过校验/);
  assert.deepEqual(h.forbidden, []);
});

test('completed reply controls stay visible while replay, closed authorization and stale context prevent actions', async () => {
  const { dataset } = historyMarketingFixture();
  const h = harness(dataset);
  const sourceId = h.api.listIntel()[0]._id;
  const flush = () => new Promise(resolve => setImmediate(resolve));
  let replay = true, modelReady = true, probes = 0, chatRequests = 0;
  h.transport.status = async () => {
    probes++;
    return { modelReady, historicalReplay: replay, state: 'CONNECTED', knowledgeMatches: 2 };
  };
  h.transport.run = (kind, _input, _chunk, accepted) => {
    assert.equal(kind, 'chat');
    return { promise: Promise.resolve().then(() => {
      accepted({ historicalReplay: replay });
      return { id: 'reply-' + ++chatRequests, contextVersion: h.transport.contextVersion(),
        answer: '收到完整回答。', sections: [{ markdown: '收到完整回答。', sources: [] }], sources: [] };
    }) };
  };
  h.api.navigate('agent', sourceId);
  const agent = h.page('agent');
  await flush();
  agent.onInput(input('回放原问题'));
  agent.sendMessage();
  await flush();
  assert.equal(agent.data.messages[0].sourceId, sourceId);
  const noAction = async id => {
    const before = [probes, chatRequests, h.calls.length];
    agent.onFollowUp(tap({ id }));
    agent.onLeadFromReply(tap({ id }));
    await flush();
    assert.deepEqual([probes, chatRequests, h.calls.length], before);
    assert.equal(agent.data.quote, null);
  };
  await noAction('reply-1');
  agent.copyReply(tap({ id: 'reply-1' }));
  assert.equal(lastCall(h, 'clipboard').data, '收到完整回答。');

  replay = false;
  await agent.refreshAvailability();
  await noAction('reply-1');
  h.api.navigate('agent', sourceId);
  agent.onShow();
  await flush();
  agent.onInput(input('正常引用问题'));
  agent.sendMessage();
  await flush();
  assert.equal(agent.data.messages.at(-1).sourceId, sourceId);
  modelReady = false;
  await agent.refreshAvailability();
  await noAction('reply-2');
  modelReady = true;
  await agent.refreshAvailability();
  agent.clearQuote();
  agent.onInput(input('正常独立问题'));
  agent.sendMessage();
  await flush();
  assert.equal(agent.data.messages.at(-1).sourceId, '');
  h.api.setOperatorMode(true);
  submitReview(h, sourceId, 'rejected', ['LOW_QUALITY']);
  await flush();
  assert.deepEqual(agent.data.messages.map(message => message.id), ['reply-3']);
  assert.notEqual(agent.data.messages[0].contextVersion, agent.data.contextVersion);
  await noAction('reply-3');

  const markup = read('pages/agent/agent.wxml');
  const follow = markup.match(/<button[^>]+bindtap="onFollowUp"[^>]+>/)[0];
  const lead = markup.match(/<button[^>]+bindtap="onLeadFromReply"[^>]+>/)[0];
  assert.doesNotMatch(follow, /wx:if/);
  assert.match(lead, /wx:if="{{item.sourceId}}"/);
  for (const control of [follow, lead]) {
    assert(control.includes('|| replayMode || item.historicalReplay || item.contextVersion !== contextVersion'));
  }
  assert(lead.includes('dailyQuota ? leadReady'));
});

test('ordinary sends resume the last turn, explicit quotes take priority, and clearing starts fresh', async () => {
  const { dataset } = historyMarketingFixture();
  const h = harness(dataset);
  const sourceId = h.api.listIntel()[0]._id;
  const flush = () => new Promise(resolve => setImmediate(resolve));
  let historicalReplay = false, rejectNext = false;
  const requests = [];
  h.transport.status = async () => ({ modelReady: true, state: 'CONNECTED', knowledgeMatches: 2, historicalReplay });
  h.transport.run = (_kind, input, _chunk, accepted) => {
    requests.push(input);
    const id = 'round-' + requests.length;
    return { promise: Promise.resolve().then(() => {
      if (rejectNext) throw Object.assign(new Error('旧会话已失效'), { code: 'SESSION_EXPIRED' });
      accepted({ historicalReplay });
      return { id, contextVersion: h.transport.contextVersion(), answer: '已有依据的回答。',
        sections: [{ markdown: '已有依据的回答。', sources: [] }], sources: [] };
    }) };
  };
  h.api.navigate('agent', sourceId);
  const agent = h.page('agent');
  await flush();
  agent.onInput(input('原问题'));
  agent.selectDeep();
  agent.sendMessage();
  assert.equal(requests.length, 0);
  assert.equal(agent.data.draft, '原问题');
  agent.selectStandard();
  agent.sendMessage();
  await flush();
  const send = async (page, question) => {
    page.onInput(input(question));
    page.sendMessage();
    await flush();
    return requests.at(-1);
  };
  assert.equal(agent.data.quote, null);
  await send(agent, '不点击追问的第二轮');
  assert.equal(requests[1].priorId, 'round-1');
  assert.equal(requests[1].sourceId, '');
  assert.equal(requests[1].replyToPrior, undefined);
  assert.equal(agent.data.messages[1].quote, null);
  agent.onFollowUp(tap({ id: 'round-1' }));
  assert.equal(agent.data.quote.title, '已有依据的回答。');
  const explicit = await send(agent, '显式追问第一轮');
  assert.equal(explicit.priorId, 'round-1');
  assert.equal(explicit.replyToPrior, true);
  assert.equal(explicit.sourceId, '');
  assert.equal(agent.data.messages[2].quote.priorId, 'round-1');
  agent.onFollowUp(tap({ id: 'round-1' }));
  agent.clearQuote();
  const afterCancel = await send(agent, '取消引用后独立提问');
  assert.equal(afterCancel.priorId, undefined);
  assert.equal(afterCancel.sourceId, '');
  historicalReplay = true;
  await agent.refreshAvailability();
  assert.equal((await send(agent, '历史原问题')).priorId, undefined);
  agent.onFollowUp(tap({ id: 'round-5' }));
  agent.onLeadFromReply(tap({ id: 'round-5' }));
  assert.equal(agent.data.quote, null);
  assert.equal(agent.data.messages.at(-1).historicalReplay, true);
  assert.equal(agent.data.messages.at(-1).question, '历史原问题');
  assert.equal(requests.length, 5);
  agent.onUnload();
  historicalReplay = false;
  const reopened = h.page('agent');
  await flush();
  assert.deepEqual(reopened.data.messages.map(message => message.id), ['round-1', 'round-2', 'round-3', 'round-4']);
  rejectNext = true;
  assert.equal((await send(reopened, '本地会话刚过期')).priorId, 'round-4');
  assert.equal(reopened.data.draft, '本地会话刚过期');
  assert.equal(requests.length, 6);
  rejectNext = false;
  assert.equal((await send(reopened, '手动再次发送')).priorId, undefined);
  h.transport.setReview([sourceId]);
  await flush();
  reopened.onFollowUp(tap({ id: 'round-7' }));
  assert.equal(reopened.data.quote, null);
  assert.equal((await send(reopened, '复核改变后提问')).priorId, undefined);
  const oldContext = h.transport.contextVersion();
  reopened.clearChat();
  assert.ok(h.transport.contextVersion() > oldContext);
  assert.deepEqual(reopened.data.messages, []);
  assert.equal((await send(reopened, '清空后的新对话')).priorId, undefined);
});

test('clear, hide, back and unload settle the guide timer without carrying draft text into a new welcome', () => {
  const h = harness();
  h.page('intel').onAgentEntry();
  const agent = h.page('agent');
  agent.onPresetGuide();
  agent.clearChat();
  assert.equal(h.intervals.size, 0);
  assert.equal(agent.data.guide, null);
  agent.onPresetGuide();
  agent.onHide();
  assert.equal(h.intervals.size, 0);
  assert.equal(agent.data.guide.typing, false);
  agent.clearChat();
  agent.onPresetGuide();
  agent.onBack();
  assert.equal(h.intervals.size, 0);
  assert.equal(lastCall(h, 'back').url, '/pages/intel/intel');
  agent.clearChat();
  agent.onPresetGuide();
  agent.onUnload();
  assert.equal(h.intervals.size, 0);
  assert.deepEqual(agent.data.messages, []);
});

test('brief shows three synthetic categories and switches the role analysis in the same card', () => {
  const fixtures = require('../../miniprogram/demo-data/fixtures');
  const brief = plain(fixtures.brief);
  brief.synthCards.政策.detail += '\n\n| 项目 | 金额 |\n| --- | --- |\n| 合成计划 | 120万元 |';
  const h = harness({ ...fixtures, brief, mode: 'SYNTHETIC' });
  h.page('intel').onBriefTap();
  const page = h.page('brief');
  assert.deepEqual(page.data.vm.cards.map(card => card.cat), ['政策', '同业', '行业']);
  page.onSynthTap(tap({ cat: '政策' }));
  const first = partText(page.data.dpAiParts);
  assert.equal(page.data.showDetail, true);
  assert.match(page.data.dpRoleNote, /总行管理层/);
  assert.equal(page.data.detailCategory, '政策');
  const table = page.data.dpParts.find(part => part.type === 'table');
  assert.deepEqual(plain(table.columnIndexes), [0, 1]);
  assert.deepEqual(plain(table.rows[0].cells), ['合成计划', '120万元']);
  assert(table.tableMinWidth > 0);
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

test('brief topics use only supported tags from that card’s featured sources and leave other brief fields intact', () => {
  const fixtures = require('../../miniprogram/demo-data/fixtures');
  const brief = plain(fixtures.brief);
  const policy = brief.synthCards.政策;
  policy.summary = '人工智能试点涉及关键领域。';
  const labels = {
    'intel-policy-1': ['集成电路', '人工智能', '高端装备制造', '高端装备制造', '生物医药', '其他', '政策'],
    'intel-policy-2': ['集成电路', '生物医药', '其他', '政策']
  };
  const intel = fixtures.intel.map(item => labels[item._id] ? { ...item, industries: labels[item._id] } : item);
  const h = harness({ ...fixtures, brief, intel, mode: 'SYNTHETIC' });
  h.page('intel').onBriefTap();
  const page = h.page('brief');
  const card = page.data.vm.cards.find(item => item.cat === '政策');
  assert.deepEqual(card.topics, ['人工智能', '集成电路', '生物医药']);
  assert.equal(card.summary, policy.summary);
  assert.equal(card.count, brief.featured.政策.length);
  assert.equal(page.data.vm.cards.find(item => item.cat === '同业').topics.length, 0);
  assert(!Object.hasOwn(h.page('intel').data.briefVM.cards[0], 'topics'));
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
  assert.equal(h.api.settings().city, '上海');
  assert.equal(page.data.locationPicker, '');
  page.openRole();
  page.selectRole(tap({ v: '研究员' }));
  page.openIndustry();
  page.toggleIndustry(tap({ v: '高端装备制造' }));
  page.saveIndustry();
  assert.deepEqual(plain(h.api.settings()), { city: '上海', district: '', parks: [], role: '研究员', industries: ['高端装备制造'], nickname: '' });
  const intel = h.page('intel');
  assert(intel.data.intelList.every(item => ['上海', '全国'].includes(item.city)));
  assert.deepEqual(plain(intel.data.categories).map(tab => tab.label), ['最新', '要闻', '政策', '同业', '行业']);
  assert(h.api.industryTags.includes('高端装备制造'));
  assert.equal(h.page('brief').data.role, '研究员');
  page.openIndustry();
  page.toggleIndustry(tap({ v: '人工智能' }));
  page.closePicker();
  assert.deepEqual(page.data.selectedIndustries, ['高端装备制造']);
  assert.equal(page.data.showIndustryPicker, false);
});

test('the three product groups and both preference validators use 19 preferences and retain 21 professional industries', () => {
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
  assert.deepEqual([...frontend.industries, '养老科技', '碳中和与绿色金融'].sort(), [...dictionary.INDUSTRIES].sort());
  assert.deepEqual([...schema.INDUSTRIES].sort(), [...frontend.industries].sort());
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
  assert.deepEqual(baseline.slice(0, 3), ['intel-policy-1', 'intel-peer-1', 'intel-peer-2']);
  profile.openIndustry();
  profile.toggleIndustry(tap({ v: '集成电路' }));
  profile.saveIndustry();
  home.onShow();
  assert.equal(home.data.currentPage, 1);
  assert.equal(ids()[0], 'intel-policy-1');
  profile.openIndustry();
  profile.clearIndustries();
  profile.toggleIndustry(tap({ v: '人工智能' }));
  profile.saveIndustry();
  home.onShow();
  assert.equal(ids()[0], 'intel-peer-2');
  profile.openIndustry();
  profile.clearIndustries();
  profile.saveIndustry();
  home.onShow();
  assert.deepEqual(ids(), baseline);
  home.onNextPage();
  home.onRoleSelect(tap({ role: '研究员' }));
  assert.equal(home.data.currentPage, 1);
  assert.deepEqual(ids().slice(0, 3), ['intel-industry-1', 'intel-policy-1', 'intel-industry-2']);
  home.onRoleSelect(tap({ role: '营销团队' }));
  assert.deepEqual(ids().slice(0, 3), ['intel-industry-1', 'intel-policy-1', 'intel-industry-2']);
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
    ['nationwide-2', 'day-3', 'latest', 'same-date-a', 'same-date-z', 'day-1', 'day-7',
      'fallback-8', 'important', 'no-date-a', 'no-date-z']);
  assert.deepEqual(rows, original);

  const tags = ['人工智能', '集成电路', '生物医药'];
  const withTags = [
    row('z-three', '全国', '', { industries: tags }), row('a-two', '全国', '', { industries: tags.slice(0, 2) }),
    row('0-duplicate', '全国', '', { industries: [tags[0], tags[0]] }), row('b-none', '全国', '')
  ];
  assert.deepEqual(rankIntel(withTags, { industries: tags, city: '全国', role: '总行管理层' }, null).map(item => item._id),
    ['z-three', 'a-two', '0-duplicate', 'b-none']);
});

test('home filters city and search before paging, and the data API still filters category and industry', () => {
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
  home.onSearchInput(input('分页'));
  assert.equal(home.data.totalPages, 1);
  const pageOne = home.data.intelList.map(row => row._id);
  const ids = Array.from(pageOne);
  assert.deepEqual(ids.filter(id => id !== 'bad-topic'), ['bad-category', 'rank-7', 'rank-9', 'rank-8', 'rank-1', 'rank-2', 'rank-3', 'rank-4', 'rank-5', 'rank-6']);
  assert(ids.includes('bad-topic'));
  assert.equal(new Set(ids).size, 11);
  const filtered = h.api.listIntel(h.input({ category: '行业', industry: '集成电路', search: '分页' }));
  assert.deepEqual(Array.from(filtered, row => row._id), ids.filter(id => !['bad-category', 'bad-topic'].includes(id)));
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

test('legacy marketing todo copy is shown and searchable without rewriting the original title', () => {
  const h = harness();
  const previousTitle = '跟进营销线索';
  const { todoId: id } = h.api.adoptLead('lead-chip');
  h.api.saveTodo(h.input({ id, title: previousTitle }));
  const page = h.page('marketing');

  page.onTodoSearchInput(input('跟进营销商机'));
  assert.deepEqual(page.data.pagedTodos.map(item => item._id), [id]);
  assert.equal(page.data.pagedTodos[0].displayTitle, '跟进营销商机');
  page.onTodoSearchInput(input(previousTitle));
  assert.deepEqual(page.data.pagedTodos.map(item => item._id), [id]);
  page.onEditTodo(tap({ id }));
  assert.equal(page.data.todoTitleDisplay, '跟进营销商机');
  page.onFormInput(input('合成会议室', { f: 'location' }));
  page.onSaveTodo();
  assert.equal(h.api.getTodo(id).title, previousTitle);
  assert.equal(h.api.getTodo(id).location, '合成会议室');

  page.onEditTodo(tap({ id }));
  page.onFormInput(input('自定义商机标题', { f: 'title' }));
  page.onSaveTodo();
  assert.equal(h.api.getTodo(id).title, '自定义商机标题');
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

test('lightning reuses pending leads by visible historical intel ID and rejects unauthorized or stale input', async () => {
  const { dataset, marketing } = historyMarketingFixture();
  const h = harness(dataset, marketing);
  const home = h.page('intel');
  const market = h.page('marketing');
  const lead = marketing.leads[0];
  const sourceId = lead.sourceIntelId;
  home.onSearchInput(input(dataset.intel.find(item => item._id === sourceId).title));
  assert(home.data.intelList.some(item => item._id === sourceId && item.hasLinkedLead));
  assert.throws(() => h.api.navigate('marketing', 'rejected'), /暂无/);
  market.onTabSwitch(tap({ tab: 'todos' }));
  home.onLinkedLeadTap(tap({ id: sourceId }));
  assert.equal(h.api.listLeads().length, 3);
  assert.equal(lastCall(h, 'tab').url, '/pages/marketing/marketing');
  market.onShow();
  assert.equal(market.data.activeTab, 'leads');
  assert.equal(market.data.leadScrollTarget, 'lead-' + lead._id);
  assert.equal(market.data.displayLeads.length, 3);
  assert(market.data.displayLeads.some(item => item.sourceIntelId !== sourceId));
  assert.equal(h.api.listLeads().length, 3);
  assert.equal(h.api.listTodos().length, 0);
  home.onLinkedLeadTap(tap({ id: sourceId }));
  h.api.setOperatorMode(true);
  submitReview(h, sourceId, 'rejected');
  market.onShow();
  assert.equal(market.data.leadScrollTarget, '');
  assert.throws(() => h.api.navigate('marketing', sourceId), /暂无/);
  home.onShow();
  assert(!home.data.intelList.some(item => item._id === sourceId));
  await home.onLinkedLeadTap(tap({ id: sourceId }));
  assert.equal(lastCall(h, 'toast').title, '该情报已不可查看');
  const synth = harness();
  assert.deepEqual(plain(synth.api.pendingLeadIntelIds()), []);
  assert(!synth.page('intel').data.intelList.some(item => item.hasLinkedLead));
  const unpaired = harness(dataset, marketing);
  const withoutLead = dataset.intel.find(item => unpaired.api.intelAvailable(item._id) &&
    !unpaired.api.pendingLeadIntelIds().includes(item._id));
  assert(withoutLead);
  await unpaired.page('intel').onLinkedLeadTap(tap({ id: withoutLead._id }));
  assert.equal(lastCall(unpaired, 'toast').title, '即时发现新商机暂未开放');
  assert.equal(unpaired.api.listLeads().length, 3);
  assert.deepEqual(unpaired.forbidden, []);
});

test('a saved lightning lead opens marketing without asking for candidate confirmation', async () => {
  const { dataset } = historyMarketingFixture();
  const h = harness(dataset);
  const sourceId = h.api.listIntel()[0]._id;
  const home = h.page('intel');
  let requests = 0;
  const lead = h.input({ _id: 'live-' + 'a'.repeat(64), sourceIntelId: sourceId,
    title: '合成沟通方向', description: '原情报提供线索', products: [], actionSuggestion: '先核实需求',
    knowledge: { package_id: 'shanghai-tech-bank', knowledge_version: 'synthetic', manifest_sha256: 'b'.repeat(64) } });
  h.transport.takeConfirmation = receipt => receipt === lead;
  h.transport.status = async () => ({ leadReady: true });
  h.transport.run = (kind, input) => {
    assert.equal(kind, 'lead');
    assert.equal(input.sourceId, sourceId);
    assert.equal(input.priorId, undefined);
    requests++;
    return { promise: Promise.resolve({
      lead, leadSaved: true,
      leadReview: { status: 'direction_only' },
      confirm() { assert.fail('Already saved lead must not call confirm'); }
    }) };
  };
  h.wx.showModal = () => assert.fail('Saved lead must not ask the user to confirm');
  await home.onLinkedLeadTap(tap({ id: sourceId }));
  assert.equal(requests, 1);
  assert.equal(lastCall(h, 'tab').url, '/pages/marketing/marketing');
  assert.deepEqual(plain(h.api.pendingLeadIntelIds()), [sourceId]);
});

test('list, source and favorite views show stable-ID lightning in the card and shared detail without a visibility condition', () => {
  for (const page of ['intel', 'source', 'favorites']) {
    const list = read('pages/' + page + '/' + page + '.wxml');
    const buttons = list.match(/<(?:view|text)\b[^>]*\bcatchtap="on(?:FavoriteTap|LinkedLeadTap)"[^>]*>/g) || [];
    assert.equal(buttons.length, 2);
    const [favorite, lightning] = buttons;
    assert.match(favorite, /class="favorite-control(?:[ "\t])[^>]*data-id="\{\{item\._id\}\}"/);
    assert.match(favorite, /catchtap="onFavoriteTap"/);
    assert.match(lightning, /class="lightning"[^>]*data-id="\{\{item\._id\}\}"/);
    assert.match(lightning, /catchtap="onLinkedLeadTap"/);
    assert.doesNotMatch(lightning, /wx:if/);
    assert.match(list, /<include src="\.\.\/\.\.\/templates\/intel-detail\.wxml"/);
  }
  const detail = read('templates/intel-detail.wxml');
  const header = detail.split('class="detail-scroll')[0];
  const detailButtons = header.match(/<view\b[^>]*\bcatchtap="on(?:FavoriteTap|LinkedLeadTap)"[^>]*>/g) || [];
  assert.equal(detailButtons.length, 2);
  assert.match(detailButtons[0], /class="favorite-control"[^>]*data-id="\{\{detailItem\._id\}\}"[^>]*catchtap="onFavoriteTap"/);
  assert.match(detailButtons[1], /class="lightning"[^>]*data-id="\{\{detailItem\._id\}\}"[^>]*catchtap="onLinkedLeadTap"/);
  assert(detailButtons.every(button => !button.includes('wx:if')));
  assert.doesNotMatch(header, /onDetailAsk|onCopyIntel/);
  assert.match(detail, /<\/scroll-view>\s*<view class="detail-tools">[\s\S]+复制全文[\s\S]+data-id="{{detailItem\._id}}" bindtap="onDetailAsk"[\s\S]+向深蓝提问[\s\S]+复制原文链接/);
  const guideMarkup = read('pages/agent/agent.wxml').split('class="offline-guide"')[1].split('wx:for="{{messages}}"')[0];
  assert.match(guideMarkup, /离线使用指南/);
  assert.match(guideMarkup, /is="reply-markdown" data="{{parts: guide\.parts/);
  assert.match(read('pages/agent/agent.wxml'), /scroll-x class="md-table-scroll"/);
  assert.doesNotMatch(guideMarkup, /onFollowUp|onLeadFromReply|retry/);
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
  for (const page of ['about', 'webview', 'feedback', 'approval', 'https://example.invalid', '__proto__']) {
    assert.throws(() => h.api.navigate(page), /不在本地演示范围/);
  }
  assert.throws(() => h.api.navigate('source', '同业?external=1'), /不在本地演示范围/);
  assert.throws(() => h.api.navigate('intel', 'missing-id'), /不存在/);
  assert.throws(() => h.api.navigate('agent', 'intel-policy-1'), /不可引用/);
  assert.throws(() => h.api.storeAgentLead(h.input({ origin: 'agent' })), /未通过本地确认/);
  assert.throws(() => h.api.saveSettings(h.input({ isAdmin: true })), /不可修改/);
  assert.deepEqual(h.calls, []);
});

test('workspace code allows only the bounded local and phone transports and excludes private runtime configuration', () => {
  const forbidden = /\b(?:https?|wss?):\/\/|\bwx[a-f\d]{16}\b|REAL_INTEL_READONLY|INTEL_CLOUD_ENV|recovery-(?:transport|session)|\b(?:wsToken|wsUrl|envId|apiKey|secretId|cloudfunctionRoot)\b|上海银行|上银|Bank of Shanghai|bosc\.(?:cn|com)|本行|我行|行内|深蓝|内部体验|申请体验|科创投联贷|选择权贷款|远期共赢利息贷款|安企贷|孵化贷|@import\s+['"]https?/i;
  const unconnected = /\/pages\/(?:approval|webview|feedback|about)\/|\b(?:onAskAgent|onAskDeepblue|onSaveTap|onDemoShare|onApplyAccess|onReApply)\b|管理员|真实模型配额|重算简报|生成新商机/;
  const code = fs.readdirSync(mini, { recursive: true }).filter(rel =>
    ![activeDataset, activeMarketing, activeEnrichment, legacyMarketing, productDetails, agentAccess].includes(path.join(mini, rel)) && /\.(?:js|json|wxml|wxss)$/.test(rel));
  assert.equal(code.length, 65);
  assert(code.includes('pages/intel/intel-detail.wxss'));
  assert(code.includes('demo-data/dataset.js'));
  assert(code.includes('utils/intel-ranking.js'));
  assert(code.includes('utils/business-state.js'));
  for (const rel of code) {
    const value = read(rel);
    const isTransport = rel === 'utils/agent-transport.js';
    const isMobile = rel === 'utils/mobile-transport.js';
    if (isTransport) assert.match(value, /const loopback = 'http:\/\/127\.0\.0\.1:17841'/);
    if (isMobile) assert.match(value, /const enabled = isMobileOrigin\(endpoint\)/);
    if (rel === 'utils/mobile-endpoint.js') assert.match(value, /module\.exports = '';/);
    const withoutApprovedEndpoint = isTransport
      ? value.replace('http://127.0.0.1:17841', '').replace('http://127.0.0.1:17843', '')
      : value;
    const knownBrand = rel.startsWith('pages/agent/') ? /深蓝智研|问深蓝|我是深蓝(?=[ ，])/g : /深蓝智研|问深蓝/g;
    const approvedSource = rel === 'pages/welcome/welcome.wxss'
      ? withoutApprovedEndpoint.replace('深蓝渐变背景', '渐变背景')
      : rel === 'templates/intel-detail.wxml' ? withoutApprovedEndpoint.replace('向深蓝提问', '') : withoutApprovedEndpoint;
    assert.doesNotMatch(approvedSource.replace(knownBrand, ''), forbidden, rel);
    if (rel !== 'utils/business-state.js') assert.doesNotMatch(value, /\/pages\/agent\//, rel);
    assert.doesNotMatch(value, unconnected, rel);
    if (rel !== 'utils/business-state.js') assert.doesNotMatch(value, /\/pages\/(?:review|favorites)\//, rel);
    if (!rel.endsWith('.js')) continue;
    assert.doesNotMatch(value, /\beval\s*\(|\bnew\s+Function\b|\bimport\s*\(|\bglobalThis\b|\bprocess\b|\bXMLHttpRequest\b|\bWebSocket\b|\bfetch\s*\(/, rel);
    const uses = [...value.matchAll(/\bwx\b/g)].map(match => value.slice(match.index).match(/^wx\s*\.\s*([a-zA-Z]\w*)/)?.[1]);
    const isGeography = rel === 'utils/intel-geography.js';
    if (isGeography) {
      assert.match(value, /platform !== 'devtools'/);
      assert.equal((value.match(/wx\.getStorageSync\('/g) || []).length, 1);
      assert.match(value, /getStorageSync\('deepblue:city-parks:2026-08-14'\)/);
    }
    if (isTransport) {
      assert.match(value, /platform !== 'devtools'/);
      assert.match(value, /wx.getStorageSync\('deepblue:cvm-preview'\)/);
      assert.match(value, /const contextStorage = mode => 'deepblue:agent-context:' \+ mode/);
    }
    assert(uses.every(method => nativeMethods.includes(method) || (rel === 'app.js' && method === 'reLaunch') ||
      (rel === 'pages/welcome/welcome.js' && method === 'setStorageSync' && /setStorageSync\('deepblue_welcomed', true\)/.test(value)) ||
      isTransport && ['request', 'getDeviceInfo', 'getStorageSync', 'setStorageSync'].includes(method) ||
      isMobile && ['request', 'login'].includes(method) ||
      isGeography && ['getDeviceInfo', 'getStorageSync'].includes(method)), 'Nonlocal native call in ' + rel);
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
    assert.equal(home.data.homeBriefBackground, '/images/legacy-local/bg-1.jpg');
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

test('reading uses the collection page and can open and save an unfavorited record', async () => {
  const h = harness();
  const [item] = h.api.listIntel();
  h.api.intelDetail(item._id);
  const profile = h.page('profile');
  await profile.loadStats();
  assert.equal(profile.data.weekRead, 1);
  assert.equal(profile.data.favoriteCount, 0);
  profile.openReading();
  assert.equal(lastCall(h, 'browse').url, '/pages/favorites/favorites?mode=reading');
  const records = h.page('favorites', { mode: 'reading' });
  assert(records.data.reading);
  records.onSearchInput(input('未匹配'));
  assert.equal(records.data.favList.length, 0);
  records.onSearchInput(input(item.source));
  assert.deepEqual(records.data.favList.map(row => row._id), [item._id]);
  records.onIntelTap(tap({ id: item._id }));
  assert.equal(records.data.detailItem._id, item._id);
  assert.equal(records.data.detailItem.isFavorited, false);
  records.onFavoriteTap(tap({ id: item._id }));
  assert.equal(records.data.detailItem.isFavorited, true);
  records.onFavoriteTap(tap({ id: item._id }));
  assert(records.data.showDetail);
  assert.equal(records.data.detailItem.isFavorited, false);
  assert.equal(records.data.favList.length, 1);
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

test('profile explains the archive and the separate operator panel preserves review guards', () => {
  const { dataset, marketing } = historyMarketingFixture();
  const h = harness(dataset, marketing);
  const profile = h.page('profile'), home = h.page('intel');
  assert(profile.data.historical);
  assert.equal(profile.data.aboutCloud, false);
  const profileMarkup = read('pages/profile/profile.wxml');
  assert.match(profileMarkup, /个性化设置[\s\S]*浏览记录[\s\S]*关于说明/);
  assert.match(profileMarkup, /历史存档.*合成示例/);
  assert.match(profileMarkup, /仅在本次本地体验期间保留/);
  assert.match(profileMarkup, /保存在已授权的云端账户中/);
  assert.doesNotMatch(profileMarkup, /openAbout|收藏列表|今日剩余问答/);
  assert.match(profileMarkup, /上海科技银行（模拟）为虚构银行/);
  assert.doesNotMatch(profileMarkup, /运营演示/);
  const reviewPage = h.page('review', { id: 'policy-one' });
  assert.equal(reviewPage.data.operator, false);
  assert.deepEqual(reviewPage.data.items, []);
  assert.equal(reviewPage.data.detail, null);
  h.api.saveSettings(h.input({ role: '总行管理层' }));
  assert.throws(() => h.api.saveSettings(h.input({ operator: true })), /不可修改/);
  assert.throws(() => h.api.setOperatorMode('true'), /无效/);
  for (const work of [() => h.api.navigate('review'), () => h.api.reviewList(), () => h.api.reviewDetail('policy-one'),
    () => h.api.submitReview(h.input({ id: 'policy-one', transition: 'rejected' }))]) {
    assert.throws(work, /启用运营管理/);
  }
  profile.openNickname();
  profile.onNicknameInput(input('  新昵称  '));
  profile.saveNickname();
  assert.equal(profile.data.nickname, '新昵称');
  assert.equal(h.api.settings().nickname, '新昵称');
  profile.openOperatorPanel();
  assert(profile.data.showOperatorPanel);
  profile.toggleOperator();
  home.onShow();
  profile.onShow();
  assert(home.data.operator && profile.data.operator);
  assert(h.api.reviewList().counts.pending > 0);
  reviewPage.onShow();
  reviewPage.onDetail(tap({ id: 'policy-one' }));
  assert(reviewPage.data.detail);
  const { session } = h.api.reviewDetail('policy-one');
  profile.openOperatorPanel();
  assert(profile.data.showOperatorPanel);
  profile.toggleOperator();
  reviewPage.onShow();
  assert(!reviewPage.data.operator && reviewPage.data.detail === null);
  assert.deepEqual(reviewPage.data.items, []);
  profile.openOperatorPanel();
  assert(profile.data.showOperatorPanel);
  profile.toggleOperator();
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
    [profile, ['brandLogo', 'headerPhoto']], [h.page('favorites'), ['emptyImage']]]) {
    for (const key of keys) assert.equal(page.data[key], '');
  }
  assert.equal(intel.data.briefVM.background, '');
  assert.equal(intel.data.homeBriefBackground, '');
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
  assert(h.api.industryTags.includes('养老科技'));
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
  page.toggleHotspotMenu(tap());
  page.onHotspotTap(tap({ industry: '大模型' }));
  assert.equal(page.data.activeHotspot, '大模型');
  page.onCategoryTap(tap({ cat: '只看重要' }));
  assert.equal(page.data.activeHotspot, '');
  assert.equal(page.data.showThemeMenu, false);
  assert.equal(page.data.currentPage, 1);
  assert.throws(() => h.api.priorityIndustries(), /启用运营管理/);
  h.api.setOperatorMode(true);
  assert.deepEqual(plain(h.api.priorityIndustries()), [{ industry: '养老科技', weight: 7 }, { industry: '大模型', weight: 7 }]);
});

test('independent location pickers save single choices and discard unsaved park changes', () => {
  const { enrichmentFixture } = require('../history-preview/enrichment-fixture.cjs');
  const { dataset, data } = enrichmentFixture();
  const cityParks = { 上海: { 示例西区: ['同名园'], 示例东区: ['同名园', '另一园', '无情报园'], 示例空区: [] },
    北京: { 示例北区: ['同名园'] }, 天津: { 示例区: [] } };
  const h = harness(dataset, undefined, Date, data, undefined, { cityParks });
  const ids = () => Array.from(h.api.listIntel(), row => row._id);
  const profile = h.page('profile');
  const home = h.page('intel');

  assert.deepEqual(profile.data.cities.slice(0, 4), ['全国', '上海', '北京', '天津']);
  profile.openDistrict();
  assert.equal(profile.data.locationPicker, '');
  assert.equal(lastCall(h, 'toast').title, '请先选择所在城市');
  profile.openPark();
  assert.equal(lastCall(h, 'toast').title, '请先选择所在城市');
  profile.openCity();
  assert.equal(profile.data.locationPicker, 'city');
  assert.equal(h.api.settings().city, '全国');
  profile.selectCity(tap({ v: '上海' }));
  assert.equal(profile.data.locationPicker, '');
  assert.equal(h.api.settings().city, '上海');
  profile.openPark();
  assert.equal(profile.data.locationPicker, '');
  assert.equal(lastCall(h, 'toast').title, '请先选择所在区域');
  profile.openDistrict();
  assert.equal(profile.data.locationPicker, 'district');
  assert.deepEqual(profile.data.districts, ['示例西区', '示例东区', '示例空区']);
  profile.selectDistrict(tap({ v: '示例空区' }));
  assert.equal(h.api.settings().district, '示例空区');
  profile.openPark();
  assert.equal(profile.data.locationPicker, '');
  assert.equal(lastCall(h, 'toast').title, '所在区域暂无可选园区');

  profile.openDistrict();
  profile.selectDistrict(tap({ v: '示例东区' }));
  profile.openPark();
  assert.equal(profile.data.locationPicker, 'park');
  assert.deepEqual(profile.data.parkOptions, ['同名园', '另一园', '无情报园']);
  profile.togglePark(tap({ v: '同名园' }));
  profile.togglePark(tap({ v: '另一园' }));
  assert.deepEqual(profile.data.draftParks, ['同名园', '另一园']);
  assert.deepEqual(plain(h.api.settings().parks), []);
  profile.closePicker();
  profile.openPark();
  assert.deepEqual(profile.data.draftParks, []);
  profile.togglePark(tap({ v: '另一园' }));
  profile.onHide();
  profile.openPark();
  assert.deepEqual(profile.data.draftParks, []);
  profile.togglePark(tap({ v: '无情报园' }));
  profile.savePark();
  assert.deepEqual(profile.data.selectedParks, ['无情报园']);
  home.onShow();
  assert.equal(Object.hasOwn(home.data, 'regionNote'), false);
  assert(['policy-one', 'policy-two', 'pending-pool'].every(id => ids().includes(id)));
  assert(h.api.listIntel().some(item => item.city === '全国'));

  profile.openPark();
  profile.clearParks();
  assert.deepEqual(profile.data.draftParks, []);
  profile.togglePark(tap({ v: '同名园' }));
  profile.savePark();
  assert.deepEqual(profile.data.selectedParks, ['同名园']);
  assert(['policy-one', 'policy-two', 'pending-pool'].every(id => ids().includes(id)));
  home.setData({ currentPage: 2 });
  home.onShow();
  assert.equal(home.data.currentPage, 1);
  assert.doesNotMatch(read('pages/intel/intel.wxml'), /regionNote|region-result-note/);
  profile.openDistrict();
  profile.selectDistrict(tap({ v: '示例西区' }));
  assert.deepEqual(plain(h.api.settings().parks), []);
  assert(ids().includes('pending-pool') && ids().includes('policy-two'));
  assert(h.api.listIntel().some(item => item.city === '全国'));
  profile.openPark();
  profile.togglePark(tap({ v: '同名园' }));
  profile.savePark();
  profile.openDistrict();
  profile.selectDistrict(tap({ v: '示例西区' }));
  assert.equal(h.api.settings().district, '');
  assert.deepEqual(plain(h.api.settings().parks), []);
  profile.openCity();
  profile.selectCity(tap({ v: '北京' }));
  assert.equal(h.api.settings().district, '');
  assert(ids().includes('combined-city'));
  assert.throws(() => h.api.saveSettings(h.input({ district: '示例西区' })), /范围/);
  assert.deepEqual(Array.from(h.api.listIntel(h.input({ search: '示例器件公司' }))), []);
  profile.openCity();
  profile.selectCity(tap({ v: '全国' }));
  for (const search of ['示例器件公司', '同名园', '合成发布者']) {
    assert(Array.from(h.api.listIntel(h.input({ search })), row => row._id).includes('policy-one'));
  }
});

test('historical lookups never infer area options from articles and synthetic mode ignores the private projection', () => {
  const { enrichmentFixture } = require('../history-preview/enrichment-fixture.cjs');
  const { dataset, data } = enrichmentFixture();
  const historical = harness(dataset, undefined, Date, data);
  historical.api.saveSettings(historical.input({ city: '上海' }));
  assert.deepEqual(plain(historical.api.regionChoices().districts), []);
  assert(historical.api.listIntel().some(item => item.district === '示例东区'));
  const synthetic = harness(undefined, undefined, Date, undefined, undefined, { cityParks: { 字典测试市: { 示例区: ['仅私有园区'] } } });
  assert.equal(synthetic.api.mode, 'SYNTHETIC');
  assert(!synthetic.api.regionChoices().cities.includes('字典测试市'));
  assert.equal(lastCall(synthetic, 'city-parks-read'), undefined);
  assert.deepEqual(synthetic.forbidden, []);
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
  assert.equal(h.api.listLeads('adopted')[0]._id, rows[2]._id);
  assert(!page.data.displayLeads.some(lead => lead._id === rows[2]._id));
  assert.throws(() => h.api.getLead(rows[2]._id), /已处理/);
  assert.throws(() => h.api.adoptLead(rows[2]._id), /已处理/);
  assert.equal(h.api.listLeads('ignored')[0]._id, rows[3]._id);
  assert(!page.data.displayLeads.some(lead => lead._id === rows[3]._id));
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

test('marketing searches remain in the header and region entries guide users through city and district', () => {
  const market = read('pages/marketing/marketing.wxml');
  assert(market.indexOf('搜索商机') < market.indexOf('class="sub-tabs"'));
  assert(market.indexOf('搜索待办') < market.indexOf('class="sub-tabs"'));
  assert.doesNotMatch(market.slice(0, market.indexOf('class="lead-list"')), /历史已采纳|历史已忽略|onLeadView/);
  const h = harness();
  const profile = h.page('profile');
  profile.openPark();
  assert.equal(profile.data.locationPicker, '');
  assert.equal(lastCall(h, 'toast').title, '请先选择所在城市');
  profile.openDistrict();
  assert.equal(profile.data.locationPicker, '');
  assert.equal(lastCall(h, 'toast').title, '请先选择所在城市');
  const profileMarkup = read('pages/profile/profile.wxml');
  const settings = profileMarkup.slice(profileMarkup.indexOf('>个性化设置</view>'), profileMarkup.indexOf('>浏览记录</view>'));
  const rows = Array.from(settings.matchAll(/<text class="sr-label">(.*?)<\/text>/g), match => match[1]);
  assert.deepEqual(rows, ['昵称', '我的角色', '所在城市', '所在区域', '关注行业', '关注园区']);
  assert.equal((profileMarkup.match(/class="industry-tags"/g) || []).length, 2);
  assert.deepEqual(Array.from(profileMarkup.matchAll(/locationPicker === '([^']+)'/g), m => m[1]), ['city', 'district', 'park']);
  assert.doesNotMatch(profileMarkup, /关注区域|regionDraft|saveRegion/);
});

test('marketing cards render three business sections while retaining official evidence internally', () => {
  const market = read('pages/marketing/marketing.wxml');
  assert.deepEqual(Array.from(market.matchAll(/class="lc-label">([^<]+)/g), match => match[1]), ['商机', '产品', '推进']);
  assert.doesNotMatch(market, /SimBank|旧版档案|历史字典命中|verify|ruleText|knowledgeVersion|statusText/);
  const { dataset, marketing } = historyMarketingFixture();
  const h = harness(dataset, marketing);
  const page = h.page('marketing');
  assert(page.data.displayLeads.every(row => row.heading.includes('关注') && row.heading !== row.subjectCompany));
  assert.equal(page.data.displayLeads.flatMap(row => row.official).length, 4);
  assert(page.data.displayLeads.some(row => row.official.some(match => match.label.includes('合作机构咨询'))));
  const legacy = legacyWorkspace(), older = harness(legacy.dataset, legacy.marketing, Date, undefined, legacy.projection).page('marketing');
  const independent = older.data.displayLeads.find(row => row._id === legacy.rows[1]._id);
  assert.deepEqual(independent.official, []);
  assert.deepEqual(independent.directions, ['历史产品方向']);
  assert.deepEqual(independent.actions, ['核对披露依据']);
});

test('marketing discovers overflow from rendered lines and expands each original section independently', () => {
  const h = harness();
  const [lead] = h.api.listLeads();
  const descriptionKey = lead._id + ':description';
  const actionKey = lead._id + ':actions';
  const row = (key, height) => ({ dataset: { key }, height, lineHeight: '16px' });
  let rows = [row(descriptionKey, 65), row(actionKey, 48)];
  h.wx.createSelectorQuery = () => {
    const query = { in: () => query, selectAll: () => ({ fields() {} }), exec: callback => callback([rows]) };
    return query;
  };
  const page = h.page('marketing');
  assert.deepEqual(page.data.clippedLeadText, { [descriptionKey]: true });
  assert.equal(page.data.displayLeads[0].description, lead.description);
  page.onToggleLeadText(tap({ key: actionKey }));
  assert.deepEqual(page.data.expandedLeadText, {});
  page.onToggleLeadText(tap({ key: descriptionKey }));
  assert.deepEqual(page.data.expandedLeadText, { [descriptionKey]: true });
  rows = [row(descriptionKey, 65), row(actionKey, 81)];
  page.onResize();
  page.onToggleLeadText(tap({ key: actionKey }));
  page.onToggleLeadText(tap({ key: descriptionKey }));
  assert.deepEqual(page.data.expandedLeadText, { [actionKey]: true });
  assert.equal(page.data.displayLeads[0].description, lead.description);
});

test('profile restores current-account data without hard-coded quota or an unpaired monitor', async () => {
  const h = harness();
  h.api.intelDetail('intel-policy-1');
  h.api.toggleFavorite('intel-policy-1');
  const profile = h.page('profile');
  await profile.onShow();
  assert.equal(profile.data.weekRead, 1);
  assert.equal(profile.data.favoriteCount, 1);
  assert.equal(Object.hasOwn(profile.data, 'quota'), false);
  assert.equal(profile.data.monitorAvailable, false);
  h.api.setOperatorMode(true);
  assert.throws(() => h.api.navigate('monitor'), /当前运营监控不可用/);
  const monitor = h.page('monitor');
  await monitor.onShow();
  assert.equal(monitor.data.error, '当前运营监控不可用');
  assert.deepEqual(h.forbidden, []);
});
