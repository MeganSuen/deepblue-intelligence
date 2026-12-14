'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { openBusiness, openIntelAnalysis } = require('../../scripts/agent/cvm-business.cjs');
const { hash } = require('../../scripts/simbank/release.cjs');
const { createAgentServer } = require('../../scripts/agent/server.cjs');
const { replayBusiness } = require('../../miniprogram/utils/business-state');

test('ordinary mobile generation saves one pending lead and adoption persists the action through reopen', async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'cvm-business-test-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'business.sqlite');
  const history = { digest: 'a'.repeat(64), data: { dataset: { mode: 'HISTORICAL', version: 'synthetic-test',
    date: '2026-01-01', industryTags: [], briefs: {}, intel: [{
      _id: 'synthetic-intel-1', admission: 'APPROVED_PRIVATE', title: '合成回归资料',
      city: '全国', publishDate: '2026-01-01', industries: [], sources: []
    }] }, operations: { priority: {}, themes: [] } } };
  const lead = { _id: 'live-' + 'b'.repeat(64), origin: 'agent', sourceIntelId: 'synthetic-intel-1',
    title: '合成验收线索', subjectCompany: '合成主体', intelTitle: '合成回归资料', infoDate: '2026-01-01',
    workflowVersion: 'two-stage-v2', todoTitle: '核对项目付款权限', actionSuggestion: '先核对付款权限。', deadlineHint: '2026-01-06',
    products: [], matches: [], knowledge: { package_id: 'shanghai-tech-bank', knowledge_version: 'synthetic',
      manifest_sha256: 'c'.repeat(64) } };
  let store = openBusiness(file, history);
  const request = (operation, input = {}, command) => store.dispatch({ operation, input, command }, 'fake-session');
  assert.throws(() => request('storeAgentLead', lead, 'request-attempt-123'), /INVALID_BUSINESS_OPERATION/);
  assert.deepEqual(request('listLeads'), []);

  const server = createAgentServer({ access: 'a'.repeat(64), testAccess: 'b'.repeat(64),
    mobile: { authenticate: token => token === 'Bearer fixture' ? 'owner-fixture' : null },
    business: { owner: store }, ready: true, live: { available: () => true, authorize() {}, terminal() {} },
    workflow: { autoSaveLead: true, byId: new Map([[lead.sourceIntelId, {}]]), run: async () => ({ lead, snapshotDigest: 'd'.repeat(64) }) } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  async function mobile(route, input = {}) {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/mobile/' + route, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer fixture' }, body: JSON.stringify(input)
    });
    return { status: response.status, ...await response.json() };
  }
  const { session } = await mobile('session');
  const start = { session, sourceId: lead.sourceIntelId, kind: 'lead', requestId: 'mobile-test-original-request' };
  const { id } = await mobile('start', start);
  const finished = await mobile('poll', { session, id, cursor: 0 });
  assert.equal(finished.state, 'done');
  assert.equal(finished.leadSaved, true);
  const read = (sourceId, requestId = start.requestId) => mobile('business',
    { session, operation: 'leadReceipt', input: { sourceId, requestId } });
  assert.deepEqual((await read(lead.sourceIntelId)).result, { state: 'done', leadSaved: true, leadId: lead._id });
  assert.deepEqual((await read(lead.sourceIntelId, 'missing-request-id')).result, { state: 'unknown' });
  assert.equal((await read('other-source-id')).error, 'SOURCE_UNAVAILABLE');
  const savedEvent = request('previewEvents').find(event => event.operation === 'storeAgentLead');
  assert.equal(request('listLeads')[0].createdAt, savedEvent.at);
  assert.equal(savedEvent.input.snapshotDigest, undefined);
  const { DatabaseSync } = require('node:sqlite');
  const audit = new DatabaseSync(file, { readOnly: true });
  try {
    const row = audit.prepare("SELECT result FROM event WHERE operation='storeAgentLead'").get();
    assert.equal(JSON.parse(row.result).snapshotDigest, 'd'.repeat(64));
  } finally { audit.close(); }

  assert.deepEqual(request('listLeads').map(row => row._id), [lead._id]);
  assert.deepEqual(request('listTodos'), []);
  assert.deepEqual(await mobile('confirm', { session, id }), { status: 200, lead });
  assert.deepEqual(await mobile('confirm', { session, id }), { status: 200, lead });
  assert.equal(request('previewEvents').filter(event => event.operation === 'storeAgentLead').length, 1);
  assert(store.hasOpportunity(lead.sourceIntelId));
  assert.equal((await mobile('start', start)).error, 'DUPLICATE_OPPORTUNITY');
  const { result: adopted } = await mobile('business', { session, operation: 'adoptLead', input: { id: lead._id },
    command: 'acceptance-operation-123' });
  assert.equal(adopted.outcome, 'ADOPTED');
  request('saveTodo', { id: adopted.todoId, targetContact: '合成联系人' }, 'edit-synthetic-contact');
  store.close();
  store = openBusiness(file, history);
  assert.deepEqual(store.leadReceipt(lead.sourceIntelId, start.requestId), { state: 'done', leadSaved: true, leadId: lead._id });
  assert.deepEqual(request('adoptLead', { id: lead._id }, 'acceptance-operation-123'), adopted);
  assert.equal(request('adoptLead', { id: lead._id }, 'acceptance-operation-456').outcome, 'ALREADY_ADOPTED');
  assert.deepEqual(request('listTodos').map(todo => todo._id), [adopted.todoId]);
  const [todo] = request('listTodos');
  assert.equal(todo.title, lead.todoTitle);
  assert.equal(todo.remark, lead.actionSuggestion);
  assert.equal(todo.deadline, lead.deadlineHint);
  assert.equal(todo.targetContact, '合成联系人');
  store.close();
});

test('adoption replay preserves earlier tasks and resolves new titles and Beijing deadlines', () => {
  const info = { _id: 'news', admission: 'APPROVED_PRIVATE', title: '合成回归资料', city: '全国',
    publishDate: '2026-01-01', industries: [], sources: [] };
  const dataset = { mode: 'HISTORICAL', version: 'synthetic-test', date: '2026-01-01', industryTags: [], briefs: {}, intel: [info] };
  const snapshot = { dataset, operations: { priority: {}, themes: [] } };
  const id = 'live-' + 'a'.repeat(64);
  const at = '2028-01-30T17:00:00.000Z'; // January 31 in Beijing.
  const lead = { _id: id, sourceIntelId: info._id, title: '原营销标题', todoTitle: '核对项目付款权限',
    actionSuggestion: '按建议处理', workflowVersion: 'two-stage-v2', products: [], matches: [],
    knowledge: { package_id: 'shanghai-tech-bank', knowledge_version: 'synthetic', manifest_sha256: 'c'.repeat(64) } };
  function replay(hint, options = {}) {
    return replayBusiness(snapshot, [
      { operation: 'storeAgentLead', input: { ...lead, deadlineHint: hint, ...options.lead }, at },
      ...(options.followUp ? [{ operation: 'editLead', input: { id, ...options.followUp }, at }] : []),
      { operation: 'adoptLead', input: { id, ...(options.legacy ? {} : { todoPolicy: 2 }) }, at }
    ]).core.request('listTodos')[0];
  }
  assert.equal(replay('本周内').deadline, '2028-02-07');
  assert.equal(replay('本月内').deadline, '2028-02-29');
  assert.equal(replay('三个月内').deadline, '2028-04-30');
  assert.equal(replay('本季度内').deadline, '');
  assert.equal(replay(null).deadline, '');
  assert.equal(replay('2028-03-07').deadline, '2028-03-07');
  assert.equal(replay(null).title, lead.todoTitle);
  assert.equal(replay(null, { lead: { todoTitle: undefined, workflowVersion: 'two-stage-v1' } }).title, lead.title);
  const manual = replay('本周', { followUp: { title: '人工标题', remark: '人工备注', actionPlan: '', urgency: 'normal' } });
  assert.equal(manual.title, '人工标题');
  assert.equal(manual.remark, '人工备注');
  const old = replay('2026-01-08', { legacy: true, lead: { workflowVersion: 'two-stage-v1' } });
  assert.equal(old.title, '核实跟进');
  assert.equal(old.deadline, '2026-01-08');
  assert.equal(old.remark, lead.actionSuggestion);
});

test('phone snapshot keeps references while the feed reads 30 cards and welcome is saved once', t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'cvm-phone-test-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'business.sqlite');
  const intel = Array.from({ length: 738 }, (_, i) => ({
    _id: 'sample-' + i.toString().padStart(3, '0'), admission: 'APPROVED_PRIVATE', title: '样例 ' + i,
    summary: '样例摘要 ' + i, detail: '样例正文 ' + i, sources: [], city: '全国',
    category: '政策', industries: [], publishDate: '2026-01-01'
  }));
  const history = { digest: 'a'.repeat(64), data: { dataset: {
    mode: 'HISTORICAL', version: 'sample', date: '2026-01-01', industryTags: [], intel, briefs: {}
  }, operations: { priority: {}, themes: [] } } };
  const id = intel[734]._id;
  const analysis = '独立合成历史分析。';
  const bytes = Buffer.from(JSON.stringify({ schema: 1, baselineSha256: history.digest, entries: [{ id, analysis }] }));
  const digest = hash(bytes);
  fs.writeFileSync(path.join(folder, 'intel-analysis-' + digest + '.json'), bytes);
  const overlay = openIntelAnalysis(folder, digest, history);
  assert.throws(() => openIntelAnalysis(folder, digest, { ...history, digest: 'b'.repeat(64) }), /ANALYSIS_BASELINE_MISMATCH/);
  let store = openBusiness(file, history, undefined, overlay);
  const op = (operation, input = {}, command) => store.dispatch({ operation, input, command }, 'session');
  op('saveSettings', { nickname: '原有偏好', city: '上海' }, 'request-existing-settings');
  assert.deepEqual(op('completeWelcome', { city: '北京' }, 'request-invalid-welcome'), { rejected: '请填写昵称' });
  op('completeWelcome', { role: '研究员' }, 'request-welcome-settings');
  op('completeWelcome', { nickname: '替换偏好' }, 'request-repeat-welcome');
  const compact = op('mobileBootstrap');
  assert.equal(compact.events.filter(event => event.operation === 'completeWelcome').length, 1);
  assert.equal(compact.dataset.intel.length, 738);
  assert(compact.dataset.intel.every(row => !Object.hasOwn(row, 'summary') && !Object.hasOwn(row, 'detail')));
  assert.equal(op('previewBootstrap').dataset.intel[0].summary, intel[0].summary);
  const pages = Array.from({ length: 25 }, (_, i) => op('intelPage', { page: i + 1 }));
  assert(pages.slice(0, 24).every(page => page.pageSize === 30 && page.rows.length === 30));
  assert.equal(pages[24].rows.length, 18);
  assert.equal(pages[24].totalPages, 25);
  const ids = pages.flatMap(page => page.rows.map(row => row._id));
  assert.deepEqual(ids, intel.map(row => row._id));
  assert.equal(new Set(ids).size, 738);
  assert.equal(op('intelPage', { page: 99, search: '样例摘要 734' }).rows[0]._id, 'sample-734');
  assert.equal(op('intelDetail', { id: 'sample-734' }).detail, '样例正文 734');
  assert.equal(op('intelDetail', { id }).analysis, analysis);
  assert.equal(op('intelPage', { page: 99, search: '样例摘要 734' }).rows[0].analysis, undefined);
  assert.ok(op('intelCopy', { id, kind: 'content' }).endsWith('【AI 分析，仅供参考】\n' + analysis));
  assert.equal(op('intelDetail', { id: 'sample-735' }).analysis, undefined);
  assert.equal(replayBusiness(compact, compact.events).core.request('welcomeCompleted'), true);
  store.close();
  store = openBusiness(file, history);
  const resumed = op('mobileBootstrap');
  const profile = replayBusiness(resumed, resumed.events).core.request('settings');
  assert.equal(profile.nickname, '原有偏好');
  assert.equal(profile.role, '研究员');
  assert.equal(profile.city, '上海');
  store.close();
});

test('first-read timestamps and current favorites are account-specific across reopen and the seven-day boundary', t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'account-rollup-test-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const cases = ['first', 'second'].map(_id => ({
    _id, admission: 'APPROVED_PRIVATE', title: '合成情报 ' + _id, city: '全国', category: '政策',
    publishDate: '2026-01-01', industries: [], sources: [{ name: '样本通讯 ' + _id }],
    summary: '摘要 ' + _id, detail: '正文片段 ' + _id
  }));
  const history = { digest: 'f'.repeat(64), data: { dataset: { mode: 'HISTORICAL', date: '2026-01-01',
    industryTags: [], briefs: {}, intel: cases }, operations: { priority: {}, themes: [] } } };
  let now = Date.parse('2026-01-01T00:00:00Z');
  const clock = () => new Date(now);
  const file = path.join(folder, 'one.sqlite');
  let store = openBusiness(file, history, undefined, new Map(), clock);
  const other = openBusiness(path.join(folder, 'two.sqlite'), history, undefined, new Map(), clock);
  t.after(() => { store.close(); other.close(); });
  const call = (operation, input, command) => store.dispatch({ operation, input, command }, 'review-session');
  const counts = () => call('getStats', {});
  assert.deepEqual(counts(), { readCount: 0, favCount: 0 });
  call('intelDetail', { id: 'first' });
  call('toggleFavorite', { id: 'first' }, 'rollup-add-first-001');
  now += 7 * 86400000;
  call('intelDetail', { id: 'first' });
  call('intelDetail', { id: 'second' });
  assert.deepEqual(counts(), { readCount: 2, favCount: 1 });
  const reading = search => call('listReading', { search });
  assert.deepEqual(reading().map(row => row._id), ['second', 'first']);
  assert.equal(reading()[0].isFavorited, false);
  assert.equal(reading()[1].isFavorited, true);
  assert.equal(reading()[0].detail, undefined);
  for (const query of ['合成情报 SECOND', '正文片段 second', '样本通讯 second']) {
    assert.deepEqual(reading(query).map(row => row._id), ['second']);
  }
  const favorites = search => call('listFavorites', { search });
  assert.deepEqual(call('browsingStats', {}), { readCount: reading().length, favCount: favorites().length });
  for (const query of ['合成情报 FIRST', '正文片段 first', '样本通讯 first']) {
    assert.deepEqual(favorites(query).map(row => row._id), ['first']);
  }
  now++;
  assert.deepEqual(counts(), { readCount: 1, favCount: 1 });
  assert.deepEqual(favorites().map(row => row._id), ['first']);
  store.close();
  store = openBusiness(file, history, undefined, new Map(), clock);
  assert.deepEqual(counts(), { readCount: 1, favCount: 1 });
  call('toggleFavorite', { id: 'first' }, 'rollup-remove-first');
  assert.deepEqual(counts(), { readCount: 1, favCount: 0 });
  assert.equal(call('previewEvents', {}).filter(row => row.operation === 'intelDetail').length, 2);
  assert.deepEqual(other.dispatch({ operation: 'getStats' }), { readCount: 0, favCount: 0 });
  assert.deepEqual(other.dispatch({ operation: 'browsingStats' }), { readCount: 0, favCount: 0 });
  assert.deepEqual(other.dispatch({ operation: 'listReading' }), []);
  assert.deepEqual(reading().map(row => row._id), ['second']);
  call('toggleFavorite', { id: 'second' }, 'rollup-add-second');
  const review = call('reviewDetail', { id: 'second', status: 'pending' });
  call('submitReview', { id: 'second', expectedState: 'pending', transition: 'rejected',
    rejectReasons: ['LOW_QUALITY'], session: review.session }, 'rollup-reject-second');
  assert.deepEqual(reading(), []);
  assert.deepEqual(favorites(), []);
  assert.deepEqual(call('browsingStats', {}), { readCount: 0, favCount: 0 });
  assert.equal(counts().readCount, 1);
});

test('the operator reads the admitted analysis sidecar while ordinary lists remain compact', t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'review-sidecar-test-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const info = { _id: 'first', admission: 'APPROVED_PRIVATE', title: '合成情报', city: '全国', category: '政策',
    publishDate: '2026-01-01', industries: [], sources: [], analysis: '', originalUrl: 'https://example.org/article' };
  const history = { digest: 'f'.repeat(64), data: { dataset: { mode: 'HISTORICAL', date: '2026-01-01',
    industryTags: [], briefs: {}, intel: [info] }, operations: { priority: {}, themes: [] } } };
  const store = openBusiness(path.join(folder, 'review.sqlite'), history, undefined, new Map([['first', '已准入合成分析']]));
  t.after(store.close);
  const request = (operation, input, command) => store.dispatch({ operation, input, command }, 'review-session');
  assert.equal(request('reviewDetail', { id: 'first' }).record.analysis, '已准入合成分析');
  assert.equal(request('reviewDetail', { id: 'first' }).record.originalUrl, info.originalUrl);
  assert.equal(request('intelPage', { page: 1 }).rows[0].analysis, undefined);
  assert.equal(request('previewBootstrap').dataset.intel[0].analysis, '');
  request('submitReview', { id: 'first', session: 'review-session', transition: 'rejected',
    expectedState: 'pending', rejectReasons: [] }, 'reject-first-case-01');
  assert.equal(request('reviewDetail', { id: 'first', status: 'rejected' }).record.analysis, '已准入合成分析');
  assert.throws(() => request('intelDetail', { id: 'first' }), /SOURCE_UNAVAILABLE/);
});

test('removing a source from hotspots preserves the feed, favorites, brief sources and reopening', async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'theme-operator-test-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const date = '2026-01-01';
  const active = {
    _id: 'theme-one', admission: 'APPROVED_PRIVATE', title: '合成热点', city: '全国', category: '政策',
    importance: 'important', publishDate: date, ingestedDate: date, industries: ['人工智能', '集成电路'], sources: [], themeExcluded: false
  };
  const prior = { ...active, _id: 'theme-already-excluded', themeExcluded: true };
  const brief = {
    date, stats: { total: 2 }, featured: { 政策: ['theme-one'], 同业: [], 行业: [] },
    pool: { 政策: ['theme-one'], 同业: [], 行业: [] }, synthCards: { 政策: { title: '合成卡' }, 同业: null, 行业: null },
    briefBullets: { 政策: '合成要点', 同业: '', 行业: '' }
  };
  const history = { digest: 'c'.repeat(64), data: { dataset: { mode: 'HISTORICAL', date, industryTags: [],
    briefs: { [date]: brief }, intel: [active, prior] }, operations: { priority: {}, themes: [
      { industry: '人工智能', label: '智能' }, { industry: '集成电路', label: '芯片' }, { industry: '新材料', label: '材料' }
    ] } } };
  const file = path.join(folder, 'business.sqlite');
  let store = openBusiness(file, history);
  t.after(() => store.close());
  const request = (operation, input, command) => store.dispatch({ operation, input, command });
  assert.deepEqual(request('intelPage', { page: 1, theme: '人工智能' }).rows.map(row => row._id), ['theme-one']);
  assert.equal(request('mobileBootstrap').dataset.intel.find(row => row._id === prior._id).themeExcluded, true);
  assert.equal(request('toggleFavorite', { id: active._id }, 'favorite-theme-test-01'), true);
  const login = '1'.repeat(64);
  const view = '3'.repeat(64);
  const server = createAgentServer({ access: login, testAccess: '2'.repeat(64),
    previewAccess: token => token === view, business: { owner: store, test: store }, budget: 0 });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const local = (route, body, token) => fetch('http://127.0.0.1:' + server.address().port + route, {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(body)
  });
  const visitor = (await (await local('/session', {}, view)).json()).session;
  const input = { id: active._id, theme: '人工智能' };
  const forbidden = await local('/business', { session: visitor, operation: 'excludeTheme', input,
    command: 'exclude-theme-visitor' }, view);
  assert.equal(forbidden.status, 403);
  assert.equal((await forbidden.json()).error, 'OPERATOR_ACCESS_REQUIRED');
  const session = (await (await local('/session', {}, login)).json()).session;
  const outcome = await local('/business', { session, operation: 'excludeTheme', input,
    command: 'exclude-theme-operator' }, login);
  assert.equal(outcome.status, 200);
  assert.deepEqual((await outcome.json()).result, { excluded: true });
  assert.equal(request('intelPage', { page: 1, theme: '集成电路' }).total, 0);
  assert.equal(request('intelPage', { page: 1, industry: '人工智能' }).total, 2);
  assert.deepEqual(request('briefSources', { category: '政策', date }).map(row => row._id), [active._id]);
  assert.equal(request('intelDetail', { id: active._id }).importance, 'important');
  assert.equal(request('reviewDetail', { id: active._id }).review.reviewStatus, 'pending');
  assert.equal(request('listFavorites', {}).length, 1);
  store.close();
  store = openBusiness(file, history);
  assert.equal(request('intelPage', { page: 1, theme: '人工智能' }).total, 0);
  assert.equal(request('previewEvents', {}).filter(row => row.operation === 'excludeTheme').length, 1);
  assert(request('excludeTheme', { id: prior._id, theme: '新材料' }, 'exclude-unrelated-target').rejected);
});
