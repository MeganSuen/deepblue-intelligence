'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const vm = require('node:vm');
const fs = require('node:fs');
const { test } = require('node:test');
const { hash } = require('../../scripts/simbank/release.cjs');
const { createMobileAccess, exchangeWeChat } = require('../../scripts/agent/wechat-mobile.cjs');
const { createAgentServer } = require('../../scripts/agent/server.cjs');

const owner = 'a'.repeat(64), tester = 'b'.repeat(64);
const appId = 'wx' + 'a'.repeat(16), ownerId = 'synthetic-wechat-owner';
const credentials = { appSecret: 'c'.repeat(32), signingKey: 'd'.repeat(64) };

test('WeChat exchange only uses TLS on the configured official host and discards session_key and redirects', async () => {
  const proof = { appId, appSecret: credentials.appSecret, ip: '192.0.2.23', code: 'synthetic-code' };
  function request(status, authorized = true, payload = { openid: ownerId, session_key: 'fixture-only' }) {
    return (options, receive) => {
      assert.equal(options.hostname, 'api.weixin.qq.com');
      assert.equal(options.servername, options.hostname);
      assert.equal(options.rejectUnauthorized, true);
      assert.equal(options.port, 443);
      const url = new URL(options.path, 'https://api.weixin.qq.com');
      assert.equal(url.pathname, '/sns/jscode2session');
      assert.equal(url.searchParams.get('js_code'), proof.code);
      options.lookup(options.hostname, {}, (error, ip) => { assert.equal(error, null); assert.equal(ip, proof.ip); });
      const handle = new EventEmitter();
      handle.end = () => {
        const response = Readable.from([Buffer.from(JSON.stringify(payload))]);
        Object.assign(response, { statusCode: status, socket: { authorized, remoteAddress: proof.ip } });
        receive(response);
      };
      return handle;
    };
  }
  assert.equal(await exchangeWeChat(proof, request(200)), ownerId);
  await assert.rejects(exchangeWeChat(proof, request(301)), /MOBILE_LOGIN_UNAVAILABLE/);
  await assert.rejects(exchangeWeChat(proof, request(200, false)), /MOBILE_LOGIN_UNAVAILABLE/);
  const signals = [];
  await assert.rejects(exchangeWeChat({ ...proof, observe: (...values) => signals.push(values) },
    request(200, true, { errcode: 40125, errmsg: 'fixture details must stay private' })), /MOBILE_LOGIN_UNAVAILABLE/);
  assert.deepEqual(signals, [['exchange_rejected', 40125]]);
});

test('mobile Owner identity renews without losing the session, then expires or revokes without allowing local credentials', async t => {
  let time = 1796600000000, enabled = true, marker = 0;
  const until = time + 7200000;
  const readPermit = () => Buffer.from(JSON.stringify({ appId, ownerOpenIdSha256: hash(ownerId),
    issuedAt: 1796600000000, expiresAt: until + marker, ip: '192.0.2.23' }));
  const mobile = createMobileAccess({ ...credentials, readPermit: () => enabled ? readPermit() : Buffer.from(''),
    now: () => time, exchange: async ({ code }) => code === 'owner-code' ? ownerId : 'wrong-wechat-user' });
  const reads = [];
  const business = { owner: { rejected: () => [], dispatch(input) { reads.push(input.operation); return { owner: true }; } },
    test: { rejected: () => [], dispatch() { assert.fail('mobile must not reach the test store'); } } };
  const workflow = { byId: new Map(), run() { assert.fail('paid model called'); }, searchKnowledge: () => [{}] };
  const preview = 'e'.repeat(64);
  const server = createAgentServer({ access: owner, testAccess: tester, business, mobile, ready: false, workflow,
    previewActor: 'owner', previewAccess: value => value === preview });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  async function call(route, input = {}, token) {
    const res = await fetch(base + route, { method: 'POST', headers: { 'content-type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(input) });
    return { status: res.status, ...await res.json() };
  }
  assert.equal((await call('/mobile/login', { code: 'other-code' })).status, 403);
  assert.equal((await call('/mobile/login', { code: 'owner-code', openid: ownerId })).status, 403);
  assert.equal((await call('/mobile/session', {}, owner)).status, 401);
  assert.equal((await call('/mobile/session', {}, tester)).status, 401);
  const first = await call('/mobile/login', { code: 'owner-code' });
  assert.equal(first.status, 200);
  assert.deepEqual(Object.keys(first).sort(), ['access', 'expiresAt', 'status']);
  const { session } = await call('/mobile/session', {}, first.access);
  assert.equal((await call('/mobile/business', { session, operation: 'bootstrap' }, first.access)).result.owner, true);
  assert.deepEqual((await call('/mobile/business', { session, operation: 'bootstrapPaged' }, first.access)).result,
    { owner: true, canOperate: true });
  assert.equal((await call('/mobile/business', { session, operation: 'mobileBootstrap' }, first.access)).status, 403);
  assert.equal((await call('/mobile/business', { session, operation: 'intelPage', input: { page: 2 } }, first.access)).result.owner, true);
  assert.equal((await call('/mobile/business', { session, operation: 'completeWelcome', input: {} }, first.access)).result.owner, true);
  assert.equal((await call('/mobile/business', { session, operation: 'previewBootstrap' }, first.access)).status, 403);
  for (const operation of ['reviewList', 'reviewDetail', 'submitReview']) {
    assert.equal((await call('/mobile/business', { session, operation })).status, 401);
    assert.equal((await call('/mobile/business', { session, operation }, tester)).status, 401);
    assert.equal((await call('/mobile/business', { session, operation }, first.access)).status, 200);
  }
  const ordinarySession = (await call('/session', {}, preview)).session;
  assert.equal((await call('/business', { session: ordinarySession, operation: 'previewBootstrap' }, preview)).result.canOperate, false);
  for (const operation of ['reviewList', 'reviewDetail', 'submitReview']) {
    assert.equal((await call('/business', { session: ordinarySession, operation, input: { role: '总行管理层' } }, preview)).error,
      'OPERATOR_ACCESS_REQUIRED');
  }
  assert.equal((await call('/mobile/health', {}, first.access)).status, 404);
  assert.equal((await call('/session', {}, first.access)).status, 403);
  assert.equal((await call('/business', { session, operation: 'previewBootstrap' }, owner)).status, 401);
  assert.equal((await call('/mobile/probe', { session }, first.access)).modelReady, false);
  assert.equal((await call('/mobile/start', { session, kind: 'chat', question: '合成验收' }, first.access)).error, 'MODEL_NOT_AUTHORIZED');
  time = first.expiresAt;
  assert.equal((await call('/mobile/business', { session, operation: 'events' }, first.access)).status, 401);
  const fresh = await call('/mobile/login', { code: 'owner-code' });
  assert.equal((await call('/mobile/business', { session, operation: 'events' }, fresh.access)).result.owner, true);
  marker = 1;
  assert.equal((await call('/mobile/business', { session, operation: 'events' }, fresh.access)).status, 401);
  enabled = false;
  assert.equal((await call('/mobile/login', { code: 'owner-code' })).status, 403);
  assert.deepEqual(reads, ['previewBootstrap', 'mobileBootstrap', 'intelPage', 'completeWelcome',
    'reviewList', 'reviewDetail', 'submitReview', 'previewBootstrap', 'previewEvents']);
});

test('the phone transport refreshes credentials in memory and routes only to the approved HTTPS host', async () => {
  const calls = [];
  let time = 1796600000000, logins = 0;
  const module = { exports: {} };
  const source = fs.readFileSync(require.resolve('../../miniprogram/utils/mobile-transport.js'), 'utf8');
  vm.runInNewContext(source, { module, require: () => 'https://mobile.example.org', Date: { now: () => time }, wx: {
    login({ success }) { success({ code: 'mock-wechat-' + ++logins }); },
    request(options) {
      calls.push(options);
      if (options.url.endsWith('/login')) {
        assert.equal(options.header.Authorization, undefined);
        options.success({ statusCode: 200, data: { access: time + '.' + '0'.repeat(32) + '.' + 'a'.repeat(64), expiresAt: time + 60000 } });
      } else options.success({ statusCode: 200, data: { result: true } });
    }
  } });
  const mobile = module.exports;
  await Promise.all([mobile.call('/session', {}), mobile.call('/business', { operation: 'bootstrap' })]);
  assert.equal(logins, 1);
  time += 60001;
  await mobile.call('/business', { operation: 'events' });
  assert.equal(logins, 2);
  assert.ok(calls.every(call => call.url.startsWith('https://mobile.example.org/mobile/')));
});

test('normal Owner eligibility survives seven days and credential renewal without resetting quota identity', async () => {
  const issuedAt = 1796600000000;
  let now = issuedAt;
  let permit = { appId, ownerOpenIdSha256: hash(ownerId), issuedAt, ip: '192.0.2.23' };
  const mobile = createMobileAccess({ ...credentials, persistent: true, now: () => now,
    readPermit: () => Buffer.from(JSON.stringify(permit)),
    exchange: async ({ code }) => code === 'owner-code' ? ownerId : 'wrong-wechat-user' });
  const first = await mobile.login({ code: 'owner-code' });
  const proof = mobile.authenticate('Bearer ' + first.access);
  assert.equal(mobile.modelSubject(proof), hash(appId + ':' + hash(ownerId)));
  now += 8 * 86400000;
  assert.equal(mobile.authenticate('Bearer ' + first.access), null);
  assert.equal(await mobile.login({ code: 'other-code' }), null);
  const renewed = await mobile.login({ code: 'owner-code' });
  assert.equal(mobile.modelSubject(mobile.authenticate('Bearer ' + renewed.access)), mobile.modelSubject(proof));
  permit = null;
  assert.equal(mobile.authenticate('Bearer ' + renewed.access), null);
  assert.equal(mobile.modelSubject(proof), null);
  assert.equal(await mobile.login({ code: 'owner-code' }), null);
});

test('phone bootstrap reports identity and data failures and blocks unconnected local writes', async () => {
  const source = fs.readFileSync(require.resolve('../../miniprogram/utils/api.js'), 'utf8');
  const module = { exports: {} };
  let connectionError, writes = 0;
  vm.runInNewContext(source, {
    module,
    require(name) {
      if (name === './agent-transport') return {
        mobileEnabled: true,
        business: async () => { if (connectionError) throw connectionError; return { dataset: { mode: 'HISTORICAL' }, events: [] }; }
      };
      if (name === './restore-demo-adapter') return { request() { writes++; } };
      return {};
    }
  });
  const api = module.exports;
  assert.match(api.mobileDataMessage(), /正在验证/);
  await assert.rejects(api.saveSettings({ city: '北京' }), /正在验证/);
  connectionError = Object.assign(new Error('login failed'), { code: 'MOBILE_LOGIN_UNAVAILABLE' });
  await assert.rejects(api.connectMobile(), /login failed/);
  assert.match(api.mobileDataMessage(), /微信身份验证暂不可用/);
  connectionError = undefined;
  await assert.rejects(api.connectMobile(), /云端情报暂不可用/);
  assert.match(api.mobileDataMessage(), /云端资料加载失败/);
  await assert.rejects(api.toggleFavorite('id'), /云端资料加载失败/);
  assert.equal(writes, 0);
});

test('cold startup always shows the original form and saves only confirmed nickname and role changes', async () => {
  const entry = require('../../miniprogram/app.json');
  assert.equal(entry.pages[0], 'pages/welcome/welcome');
  const source = fs.readFileSync(require.resolve('../../miniprogram/pages/welcome/welcome.js'), 'utf8');
  const markup = fs.readFileSync(require.resolve('../../miniprogram/pages/welcome/welcome.wxml'), 'utf8');
  assert.match(markup, /你的昵称[\s\S]+选择角色[\s\S]+后续可在「我的」中更改[\s\S]+开始使用/);
  assert.doesNotMatch(markup, /needsSetup|bindanimationend/);
  let page, connected = false, completed = true, currentPage, app;
  let settings = { nickname: '旧昵称', role: '研究员', city: '上海', parks: ['原园区'] };
  const routes = [], saves = [];
  const api = { mobileEnabled: true, cloudConnected: () => connected, welcomeCompleted: () => completed,
    settings: () => settings, connectMobile: async () => { connected = true; },
    completeWelcome: async patch => saves.push({ operation: 'complete', ...patch }),
    saveSettings: async patch => saves.push({ operation: 'edit', ...patch }) };
  const wx = { switchTab: ({ url }) => { currentPage = { route: 'pages/intel/intel' }; routes.push(url); },
    reLaunch: ({ url }) => routes.push(url) };
  const coldPage = () => {
    connected = false;
    vm.runInNewContext(source, { require: name => name.endsWith('/api') ? api : name.endsWith('/config') ?
      { roles: ['总行管理层', '研究员', '营销团队'] } : { legacyImage() {} }, Page: definition => { page = definition; }, wx });
    page.setData = patch => Object.assign(page.data, patch);
    page.route = 'pages/welcome/welcome';
    currentPage = page;
    page.onLoad();
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../../miniprogram/app.js'), 'utf8'), {
    require: () => api, App: def => { app = def; }, getCurrentPages: () => [currentPage], wx
  });

  coldPage();
  assert.equal(page.data.ready, false);
  await app.onShow();
  assert.equal(page.data.nickname, '旧昵称');
  assert.equal(page.data.selectedRole, '研究员');
  assert.equal(page.data.canStart, true);
  assert.deepEqual(routes, []);
  await page.onStart();
  await app.onShow();
  assert.deepEqual(routes, ['/pages/intel/intel']);
  assert.deepEqual(saves, []);

  coldPage();
  await app.onShow();
  page.onNicknameInput({ detail: { value: '新昵称' } });
  page.onRoleSelect({ currentTarget: { dataset: { role: '营销团队' } } });
  await app.onShow();
  await page.onStart();
  assert.deepEqual(saves, [{ operation: 'edit', nickname: '新昵称', role: '营销团队' }]);

  completed = false;
  settings = { nickname: '', role: '总行管理层', city: '全国' };
  coldPage();
  await app.onShow();
  assert.match(page.data.nickname, /^DeepBlue[1-9]\d{3}$/);
  assert.equal(page.data.selectedRole, '总行管理层');
  await page.onStart();
  assert.deepEqual(saves[1], { operation: 'complete', nickname: page.data.nickname });
  assert.equal(routes.length, 3);
});

test('profile refresh keeps confirmed figures, clears the previous identity and never writes zero on failure', async () => {
  const source = fs.readFileSync(require.resolve('../../miniprogram/pages/profile/profile.js'), 'utf8');
  let page, scope = 1, fail = false, finishRead;
  const api = { mobileDataMessage: () => '', profileScope: () => scope,
    browsingStats: () => fail ? Promise.reject(Error('network')) : new Promise(resolve => { finishRead = resolve; }) };
  vm.runInNewContext(source, { require: name => name.endsWith('/api') ? api : name.endsWith('/util')
    ? { legacyImage() {} } : { roles: [] }, Page: definition => { page = definition; } });
  page.setData = patch => Object.assign(page.data, patch);
  const first = page.loadStats();
  assert.equal(page.data.weekRead, null);
  finishRead({ readCount: 3, favCount: 1 });
  await first;
  assert.equal(page.data.weekRead, 3);
  fail = true;
  const failure = page.loadStats();
  assert.equal(page.data.weekRead, 3);
  await failure;
  assert.equal(page.data.weekRead, null);
  assert.equal(page.data.statsPlaceholder, '暂不可用');
  fail = false;
  const stale = page.loadStats();
  scope = 2;
  fail = true;
  finishRead({ readCount: 99, favCount: 99 });
  await stale;
  assert.equal(page.data.weekRead, null);
  await page.loadStats();
  assert.equal(page.data.weekRead, null);
  assert.equal(page.data.favoriteCount, null);
});

test('lost mobile lead start response reads a receipt by request ID and does not send a second start', async () => {
  const source = fs.readFileSync(require.resolve('../../miniprogram/utils/agent-transport.js'), 'utf8');
  const routes = [];
  const module = { exports: {} };
  let requestId;
  vm.runInNewContext(source, { module, require: name => {
    if (name !== './mobile-transport') return null;
    return { enabled: true, async call(route, input) {
      routes.push(route);
      if (route === '/session') return { statusCode: 200, data: { session: 'synthetic-session' } };
      if (route === '/start') {
        requestId = input.requestId;
        throw Object.assign(Error('lost response'), { code: 'SERVICE_UNAVAILABLE' });
      }
      assert.equal(route, '/business');
      assert.equal(input.operation, 'leadReceipt');
      assert.equal(input.input.sourceId, 'source-intel');
      assert.equal(input.input.requestId, requestId);
      return { statusCode: 200, data: { result: { state: 'done', leadSaved: true, leadId: 'saved' } } };
    } };
  } });
  const result = await module.exports.run('lead', { sourceId: 'source-intel' }).promise;
  assert.equal(result.leadSaved, true);
  assert.deepEqual(routes, ['/session', '/start', '/business']);
});

test('cloud operations mode starts off and only an authorized identity can activate it', async () => {
  const source = fs.readFileSync(require.resolve('../../miniprogram/utils/api.js'), 'utf8');
  const profileSource = fs.readFileSync(require.resolve('../../miniprogram/pages/profile/profile.js'), 'utf8');
  const module = { exports: {} };
  const requests = [];
  let canOperate = false;
  const core = { request(operation) {
    if (operation === 'settings') return { role: '总行管理层' };
    if (operation === 'regionChoices') return {};
    if (operation === 'priorityIndustries') return ['fixture'];
    assert.fail('unexpected core operation ' + operation);
  }, rejected: () => [], navigate() { requests.push('navigate'); } };
  vm.runInNewContext(source, { module, require(name) {
    if (name === './agent-transport') return { mobileEnabled: true, reset() {},
      business: async operation => {
        requests.push(operation);
        if (operation === 'bootstrapPaged') return { dataset: { mode: 'HISTORICAL' }, cityParks: {}, events: [], canOperate };
        return [];
      } };
    if (name === './business-state') return { replayBusiness: () => ({ core }) };
    return core;
  } });
  const api = module.exports;
  let profile;
  vm.runInNewContext(profileSource, { require: name => name.endsWith('/api') ? api : name.endsWith('/util')
    ? { legacyImage() {}, metrics: () => ({}) } : { roles: ['总行管理层'] }, Page: definition => { profile = definition; } });
  profile.setData = patch => Object.assign(profile.data, patch);

  await api.connectMobile();
  profile.onShow();
  profile.openOperatorPanel();
  profile.toggleOperator();
  assert.equal(profile.data.showOperatorPanel, false);
  assert.equal(profile.data.operator, false);
  assert.throws(() => api.reviewList(), /启用运营管理/);
  assert.throws(() => api.navigate('review'), /启用运营管理/);
  assert.deepEqual(requests, ['bootstrapPaged']);

  api.disconnectMobile();
  canOperate = true;
  await api.connectMobile();
  profile.onShow();
  assert.equal(profile.data.operator, false);
  profile.openOperatorPanel();
  assert.equal(profile.data.showOperatorPanel, true);
  profile.toggleOperator();
  assert.equal(profile.data.operator, true);
  assert.equal(profile.data.priorityIndustries.length, 1);
  await api.reviewList();
  assert.equal(requests.at(-1), 'reviewList');
  profile.openOperatorPanel();
  profile.toggleOperator();
  assert.equal(profile.data.operator, false);
  assert.throws(() => api.submitReview({}), /启用运营管理/);
  api.setOperatorMode(true);
  api.disconnectMobile();
  await api.connectMobile();
  assert.equal(api.operatorMode(), false);
});

test('mobile startup bypasses the conversation pool, reuse is scoped and release protects in-flight and terminal results', async t => {
  let time = 1796600000000;
  let finish;
  const barrier = new Promise(resolve => { finish = resolve; });
  let runs = 0;
  const store = { rejected: () => [], dispatch: input => ({ operation: input.operation }), hasOpportunity: () => false };
  const mobile = { authenticate: value => ({ 'Bearer owner': 'owner-proof', 'Bearer other': 'other-proof' })[value] };
  const server = createAgentServer({ access: owner, testAccess: tester, business: { owner: store }, mobile, ready: true,
    allowDeep: true, now: () => time, workflow: { byId: new Map([['news', {}]]), searchKnowledge: () => [{}],
      async run({ kind, signal }) {
        if (++runs === 2) await barrier;
        signal.throwIfAborted();
        return kind === 'lead' ? { lead: null, leadReview: { status: 'no_value' }, sources: [] } : { answer: '隔离答复', sources: [] };
      }
    } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { finish(); server.close(); server.closeAllConnections(); });
  async function call(route, data = {}, identity = 'owner') {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/mobile' + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + identity },
      body: JSON.stringify(data)
    });
    return { status: response.status, ...await response.json() };
  }
  const startUp = async () => {
    assert.equal((await call('/business', { operation: 'bootstrapPaged' })).result.operation, 'mobileBootstrap');
    assert.equal((await call('/probe')).knowledgeMatches, 1);
  };
  for (let i = 0; i < 12; i++) await startUp();
  const key = client => ({ clientKey: 'isolated-client-' + client, context: client === 'deep' ? 'deep' : 'standard' });
  const open = async (client, identity) => (await call('/session', key(client), identity)).session;
  const { session: standard } = await call('/session', key('standard'));
  assert.equal(await open('standard'), standard);
  const deep = await open('deep');
  assert.notEqual(deep, standard);
  assert.equal((await call('/start', { session: standard, mode: 'deep', kind: 'chat', question: '模式隔离' })).error,
    'MODEL_SCOPE_DENIED');
  const other = await open('standard', 'other');
  assert.notEqual(other, standard);
  assert.equal((await call('/sync', { session: standard, release: true }, 'other')).error, 'SESSION_EXPIRED');
  const { id: first } = await call('/start', { session: standard, kind: 'chat', sourceId: 'news', question: '隔离样本' });
  const poll = (session, id) => call('/poll', { session, id, cursor: 0 });
  const firstResult = await poll(standard, first);
  assert.equal(firstResult.state, 'done');
  assert.equal((await call('/start', { session: deep, mode: 'deep', kind: 'chat', question: '跨上下文', priorId: first })).error,
    'CONTEXT_EXPIRED');
  const follow = await call('/start', { session: standard, kind: 'chat', question: '续问', priorId: first });
  assert.equal(follow.status, 200);
  time += 3600001;
  assert.equal((await poll(standard, follow.id)).state, 'running');
  assert.equal((await call('/sync', { session: standard, release: true })).status, 200);
  finish();
  assert.equal((await poll(standard, follow.id)).state, 'done');
  assert.equal((await poll(standard, follow.id)).state, 'done');
  time += 120001;
  assert.equal((await poll(standard, follow.id)).error, 'SESSION_EXPIRED');
  for (let i = 0; i < 12; i++) {
    const session = await open('closed-' + i);
    assert.ok(session);
    await call('/sync', { session, release: true });
  }
  const active = [];
  for (let i = 0; i < 8; i++) active.push(await open('abandoned-' + i));
  assert.equal(new Set(active).size, 8);
  assert.deepEqual(await call('/session', key('full')), { status: 503, error: 'SESSION_BUDGET_EXHAUSTED' });
  await startUp();
  assert.equal((await call('/start', { session: active[0] })).error, 'INVALID_REQUEST');
  time += 120001;
  assert.ok(await open('recovered'));
  assert.equal(runs, 2);
});

test('fresh mobile instances reuse their own standard and deep slots and clearing rotates their stored keys', async () => {
  const code = fs.readFileSync(require.resolve('../../miniprogram/utils/agent-transport.js'), 'utf8');
  const opened = [];
  function instance(storage) {
    const module = { exports: {} };
    const mobile = { enabled: true, async call(route, input) {
      if (route === '/session') {
        opened.push(input);
        return { statusCode: 200, data: { session: input.clientKey } };
      }
      if (route === '/start') return { statusCode: 200, data: { id: 'local-test' } };
      if (route === '/poll') return { statusCode: 200, data: { state: 'done', chunks: [], answer: '合成回复' } };
      if (route === '/sync') {
        assert.equal(input.release, true);
        return { statusCode: 200, data: {} };
      }
      assert.fail(route);
    } };
    vm.runInNewContext(code, { module,
      require(name) { if (name === './mobile-transport') return mobile; throw Error('No fixture pairing'); },
      wx: { getStorageSync: key => storage.get(key), setStorageSync: (key, value) => storage.set(key, value) } });
    return module.exports;
  }
  const firstStore = new Map();
  const chat = (transport, mode = 'standard') => transport.run('chat', { question: '隔离测试', mode }).promise;
  const first = instance(firstStore);
  await chat(first);
  await chat(first, 'deep');
  assert.notEqual(opened[0].clientKey, opened[1].clientKey);
  const rebooted = instance(firstStore);
  await chat(rebooted);
  assert.equal(opened[2].clientKey, opened[0].clientKey);
  await chat(rebooted, 'deep');
  assert.equal(opened[3].clientKey, opened[1].clientKey);
  await chat(instance(new Map()));
  assert.notEqual(opened[4].clientKey, opened[0].clientKey);
  rebooted.clearContext();
  await chat(instance(firstStore));
  assert.notEqual(opened[5].clientKey, opened[0].clientKey);
  assert.deepEqual([...firstStore.keys()].sort(), ['deepblue:agent-context:deep', 'deepblue:agent-context:standard']);
});
