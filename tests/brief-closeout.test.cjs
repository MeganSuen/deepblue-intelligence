'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const vm = require('node:vm');
const { createAgentServer } = require('../scripts/agent/server.cjs');
const { scenario } = require('./crawl-workflow/fixtures.cjs');
const { runCrawl } = require('../server/crawl-recovery/operations/entry.cjs');
const { fixturePorts } = require('../server/crawl-recovery/operations/fixture.cjs');
const { openIsolatedStore } = require('../server/crawl-recovery/operations/isolated-store.cjs');
const { syntheticBrief } = require('../server/crawl-recovery/operations/brief-fixture.cjs');
const { generateBrief, updateBrief, applyIntelReview } = require('../server/crawl-recovery/operations/brief.cjs');
const { openBriefPreview } = require('../server/crawl-recovery/operations/brief-preview.cjs');

const root = path.resolve(__dirname, '..');
const tmp = path.join(root, 'tmp');
const host = 'policy.example.test';
const site = 'https://' + host;
const list = site + '/index.html';
const titles = ['绿色制造贴息', '园区企业技术券', '创业团队审计补助', '低空航线评估', '先进材料人才资助',
  '医药试验机构准入', '量子通信标准征集', '研发融资接力服务', '高端装备检验'];
const firstDay = Date.parse('2026-12-08T15:50:00Z');

function fixture(index, category = '政策') {
  const row = scenario(category, 'article-1');
  const title = titles[index];
  const address = site + '/article-' + (index + 1) + '.html';
  const card = Object.values(row.responses).find(value => value.detail);
  const stage2 = Object.values(row.responses).find(value => value.categoryL2);
  card.title = '公示' + title + '方案';
  row.responses.generateTags.eventFingerprint = title;
  card.importance = index === 0 ? 'important' : 'normal';
  stage2.industries = index === 3 ? ['低空经济'] : ['集成电路'];
  return {
    dataClass: 'SYNTHETIC',
    sources: [{ listEndpoint: list, host, parserId: 'gzwsh', name: '合成公开来源', id: 'public', maxItems: 1 }],
    keywords: [],
    pages: { [list]: '<a href="' + address + '">合成主管机构发布' + title + '事项</a>',
      [address]: '<meta name="publishdate" content="2026-12-05"><article>' + row.article.content + '</article>' },
    responses: { 'article-1': row.responses }, quality: { 'article-1': 'keep' },
    plan: { listEndpoints: 1, detailFetches: 1, maxCandidates: 1, runtimeMs: 6000 }
  };
}

function setup(t) {
  fs.mkdirSync(tmp, { recursive: true });
  const directory = fs.mkdtempSync(path.join(tmp, 'brief-closeout-test-'));
  let store = openIsolatedStore(directory);
  let time = firstDay;
  const model = { ...syntheticBrief };
  const ports = () => ({ store, clock: () => time, briefModel: model });
  t.after(() => {
    store.close();
    fs.rmSync(directory, { recursive: true });
  });
  return {
    directory, ports, model, get store() { return store; },
    setTime: value => { time = value; },
    reopen: () => { store.close(); store = openIsolatedStore(directory); },
    ingest(index, category, requestId = 'run-' + index) {
      const input = fixture(index, category);
      return runCrawl({ ...input, mode: 'SYNTHETIC', requestId, themeOnly: false }, { ...fixturePorts(input), ...ports() });
    },
    brief(date = '2026-12-08') { return store.briefSnapshot().briefs.find(brief => brief.date === date); },
    async review(id, transition, reasons = []) {
      const { session, review } = store.reviewDetail({ id });
      return applyIntelReview({ id, expectedState: review.reviewStatus, transition, rejectReasons: reasons, session }, ports());
    }
  };
}

async function seed(value, count = 7) {
  for (let i = 0; i < count; i++) {
    const result = await value.ingest(i);
    assert.equal(result.status, 'STAGED_SYNTHETIC', JSON.stringify(result));
    assert.equal(result.counts.staged, 1, JSON.stringify(result.results));
    await value.review(result.runId + '-article-1', 'kept');
  }
}

test('automatic brief uses the complete day, stores actual ingestion time, skips unchanged features and supports explicit dates', async t => {
  const value = setup(t);
  const first = await value.ingest(0);
  assert.equal(first.brief.status, 'SAVED');
  assert.deepEqual(first.brief.methods, ['synthesizePolicy', 'generateBullets']);
  assert.equal(first.brief.realCalls, 0);
  assert.equal(value.store.feed('brief', {}).synthCards.政策, null);
  await value.review(first.runId + '-article-1', 'kept');
  value.setTime(firstDay + 1000);
  const second = await value.ingest(1, '同业');
  await value.review(second.runId + '-article-1', 'kept');
  assert.equal(value.brief().stats.total, 2);
  assert.equal(value.brief().stats.byCategory.同业, 1);
  assert.equal(value.store.feed('brief', {}).synthCards.同业.aiAnalysis.研究员, '合成角色分析 · 研究员');
  const unchanged = await value.ingest(1, '同业', 'same-source-again');
  assert.equal(unchanged.counts.staged, 0);
  assert.equal(unchanged.brief.status, 'FEATURED_UNCHANGED');
  assert.equal(unchanged.brief.semanticCalls, 0);
  const replay = await value.ingest(1, '同业', 'same-source-again');
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.brief, unchanged.brief);

  value.setTime(Date.parse('2026-12-08T16:00:05Z'));
  const next = await value.ingest(2, '行业');
  assert.equal(next.brief.date, '2026-12-09');
  const row = value.store.briefSnapshot().rows.find(row => row._id === next.runId + '-article-1');
  assert.equal(row.createdAt, '2026-12-08T16:00:05.000Z');
  assert.equal(row.ingestedDate, '2026-12-09');
  assert.equal(row.publishDate, '2026-12-05');
  assert.equal(value.brief('2026-12-09').stats.total, 1);
  assert.equal(value.brief().stats.total, 2);
  const forced = await generateBrief({ date: '2026-12-08', force: true }, value.ports());
  assert.equal(forced.date, '2026-12-08');
  assert.deepEqual(forced.methods, ['synthesizePolicy', 'synthesizePeer', 'generateBullets']);
  assert.equal((await generateBrief({ date: '2026-12-07' }, value.ports())).status, 'NO_VALID_INTEL');
  assert.equal((await generateBrief({ date: '2026-02-31' }, value.ports())).code, 'INVALID_DATE');
  value.reopen();
  assert.equal(value.store.feed('brief', {}).date, '2026-12-09');
  assert.equal(value.store.feed('briefSources', { category: '政策', date: '2026-12-08' }).length, 1);
});

test('same-day candidate ranking, keep-order skip and metadata refresh preserve existing role analysis', async t => {
  const value = setup(t);
  const traces = [];
  value.model.read = (method, payload) => {
    traces.push({ method, payload });
    return syntheticBrief.read(method, payload);
  };
  await seed(value, 7);
  const day = value.brief();
  assert.equal(day.stats.total, 7);
  assert.equal(day.pool.政策.length, 7);
  assert.equal(day.featured.政策.length, 5);
  assert.equal(day.featured.政策[0], 'run_manual_1-article-1');
  const ranking = traces.find(row => row.method === 'rankCategory').payload;
  assert.equal(ranking.dispatch.model, 'qwen-plus');
  assert.equal(ranking.candidates.length, 6);
  const last = value.store.receipt('run_manual_7').brief;
  assert.equal(last.status, 'FEATURED_UNCHANGED');
  assert.equal(last.metadataUpdated, true);
  assert.deepEqual(last.methods, ['rankCategory']);
  const synthesis = traces.find(row => row.method === 'synthesizePolicy').payload;
  assert.equal(synthesis.dispatch.model, 'deepseek-v4-pro');
  assert.deepEqual(synthesis.roles, ['总行管理层', '研究员', '营销团队']);
  assert.equal(traces.filter(row => row.method.startsWith('analyze')).length, 0);
});

test('one batch spanning midnight uses stored ingestion date and retains public brief settings on reopen', async t => {
  const value = setup(t);
  value.setTime(Date.parse('2026-12-08T15:59:59Z'));
  const fixtureInput = fixture(3, '行业');
  fixtureInput.briefOptions = { priorityIndustries: { 低空经济: 30 }, themeIndustries: ['低空经济'] };
  const offline = fixturePorts(fixtureInput);
  const output = await runCrawl({ ...fixtureInput, mode: 'SYNTHETIC', requestId: 'midnight', themeOnly: false }, {
    ...offline, ...value.ports(),
    direct: { ...offline.direct, read(url) {
      if (url !== list) value.setTime(Date.parse('2026-12-08T16:00:01Z'));
      return offline.direct.read(url);
    } }
  });
  assert.equal(output.beijingDate, '2026-12-08');
  assert.equal(output.brief.date, '2026-12-09');
  value.reopen();
  const state = value.store.briefSnapshot();
  assert.deepEqual(state.options, fixtureInput.briefOptions);
  assert.equal(state.rows[0].ingestedDate, '2026-12-09');
  assert.equal(state.rows[0].createdAt, '2026-12-08T16:00:01.000Z');
  assert.equal(state.rows[0].publishDate, '2026-12-05');
  assert.equal(state.briefs[0].stats.hotTracks[0].name, '低空经济');
});

test('demotion promotes the next reserve by stored order, leaves article visible and recomputes only one category', async t => {
  const value = setup(t);
  await seed(value, 7);
  const peerRun = await value.ingest(7, '同业');
  assert.equal(peerRun.counts.staged, 1, JSON.stringify(peerRun.results));

  await value.review(peerRun.runId + '-article-1', 'kept');
  const previous = value.brief();
  const date = previous.date;
  const id = previous.featured.政策[0];
  const before = value.store.feed('intelDetail', { id });
  const result = await updateBrief({ date, category: '政策', id, action: 'demote' }, value.ports());
  assert.equal(result.status, 'SAVED');
  assert.deepEqual(result.methods, ['synthesizePolicy', 'generateBullets']);
  let brief = value.brief();
  assert.deepEqual(brief.featured.政策, previous.pool.政策.slice(1, 6));
  assert.deepEqual(brief.synthCards.同业, previous.synthCards.同业);
  assert.equal(brief.stats.total, previous.stats.total);
  const after = value.store.feed('intelDetail', { id });
  assert.equal(after.importance, before.importance);
  assert.equal(after.reviewStatus, 'kept');
  assert.equal(after.briefDemoted, true);
  assert.equal(after.rejected, false);
  const regenerate = await generateBrief({ date, force: true }, value.ports());
  assert.equal(regenerate.status, 'SAVED');
  brief = value.brief();
  assert.equal(brief.pool.政策.includes(id), false);

  const victim = brief.featured.政策[0];
  const expected = brief.pool.政策.slice(1, 6);
  const rejected = await value.review(victim, 'rejected', ['LOW_MATERIALITY']);
  assert.deepEqual(rejected.brief.methods, ['synthesizePolicy', 'generateBullets']);
  assert.throws(() => value.store.feed('intelDetail', { id: victim }));
  assert.equal(value.store.feed('intelPage', { page: 1 }).rows.some(row => row._id === victim), false);
  value.reopen();
  const persisted = value.store.briefSnapshot().rows.find(row => row._id === victim);
  assert.equal(persisted.rejected, true);
  assert.equal(persisted.isReverseExample, true);
  assert.equal(persisted.reviewedAt, new Date(firstDay).toISOString());
  assert.deepEqual(persisted.rejectReasons, ['LOW_MATERIALITY']);
  assert.equal(value.brief().stats.total, previous.stats.total - 1);
  assert.deepEqual(value.brief().featured.政策, expected);
});

test('failure preserves the original brief and ingestion, and global rejection never exposes a failed category', async t => {
  const value = setup(t);
  await seed(value, 2);
  const previous = value.brief();
  const id = previous.featured.政策[0];
  value.model.read = (method, payload) => {
    if (method === 'synthesizePolicy') throw Error('SYNTHETIC_PROVIDER_FAILURE');
    return syntheticBrief.read(method, payload);
  };
  const failed = await value.ingest(2);
  assert.equal(failed.status, 'BRIEF_FAILED');
  assert.equal(failed.brief.code, 'SYNTHETIC_PROVIDER_FAILURE');
  assert.equal(failed.counts.staged, 1);
  assert.equal(value.store.briefSnapshot().rows.length, 3);
  assert.deepEqual(value.brief(), previous);
  assert.equal((await value.ingest(2)).replayed, true);

  const demote = await updateBrief({ date: previous.date, category: '政策', id, action: 'demote' }, value.ports());
  assert.equal(demote.status, 'FAILED');
  assert.equal(value.store.feed('intelDetail', { id }).briefDemoted, undefined);
  const reject = await value.review(id, 'rejected', ['DUPLICATE']);
  assert.equal(reject.brief.status, 'FAILED');
  assert.deepEqual(value.brief(), previous);
  assert.equal(value.store.feed('brief', {}).synthCards.政策, null);
  assert.throws(() => value.store.feed('intelDetail', { id }));
  value.reopen();
  assert.equal(value.store.feed('brief', {}).synthCards.政策, null);
  value.model.read = syntheticBrief.read;
  const repaired = await updateBrief({ date: previous.date, category: '政策', id, action: 'recompute' }, value.ports());
  assert.equal(repaired.status, 'SAVED');
  assert.equal(value.brief().pool.政策.includes(id), false);
  assert.equal(value.brief().featured.政策.length, 1);
});

test('the last rejection clears the category and a batch with no live records reports zero work', async t => {
  const value = setup(t);
  const input = { ...fixture(0), sources: [], keywords: [], mode: 'SYNTHETIC', requestId: 'empty', themeOnly: false };
  const empty = await runCrawl(input, { ...fixturePorts(input), ...value.ports() });
  assert.equal(empty.brief.status, 'NO_VALID_INTEL');
  assert.equal(empty.brief.semanticCalls, 0);
  await seed(value, 1);
  const id = value.brief().featured.政策[0];
  const removed = await value.review(id, 'rejected');
  assert.equal(removed.brief.semanticCalls, 0);
  assert.equal(value.brief().stats.total, 0);
  assert.deepEqual(value.brief().featured.政策, []);
  assert.equal(value.brief().synthCards.政策, null);
  assert.equal(value.brief().briefBullets.政策, '');
});

test('revision change during recompute prevents stale publication or a half-applied demotion', async t => {
  const value = setup(t);
  await seed(value, 2);
  const previous = value.brief();
  const id = previous.featured.政策[0];
  value.model.read = async (method, payload) => {
    if (method === 'synthesizePolicy') {
      const state = value.store.briefSnapshot();
      value.store.commitBrief(state.revision, { document: previous });
    }
    return syntheticBrief.read(method, payload);
  };
  const result = await updateBrief({ date: previous.date, category: '政策', id, action: 'demote' }, value.ports());
  assert.equal(result.code, 'BRIEF_SNAPSHOT_CHANGED');
  assert.equal(value.store.feed('intelDetail', { id }).briefDemoted, undefined);
});

test('the preview on the existing authenticated loopback endpoint serves and changes only isolated briefs', async t => {
  const value = setup(t);
  await seed(value, 2);
  const id = value.brief().featured.政策[0];
  const preview = openBriefPreview(value.ports());
  const access = '1'.repeat(64);
  const testAccess = '2'.repeat(64);
  const readAccess = '3'.repeat(64);
  const server = createAgentServer({ access, testAccess, business: { owner: preview, test: preview }, budget: 0,
    previewAccess: token => token === readAccess });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const local = (route, body, token = access) => fetch(base + route, {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  assert.equal((await local('/session', {}, '0'.repeat(64))).status, 403);
  const visitor = await (await local('/session', {}, readAccess)).json();
  assert.equal((await local('/business', { session: visitor.session, operation: 'briefDemote',
    input: { id, date: '2026-12-08', category: '政策' } }, readAccess)).status, 403);
  assert.equal((await local('/business', { session: visitor.session, operation: 'getMonitorData' }, readAccess)).status, 403);
  const { session } = await (await local('/session', {})).json();
  const invoke = async (operation, input) => {
    const response = await local('/business', { session, operation, input });
    assert.equal(response.status, 200);
    return (await response.json()).result;
  };
  const bootstrap = await invoke('previewBootstrap');
  assert.equal(bootstrap.isolatedBrief, true);
  assert.equal(bootstrap.canOperate, true);
  assert.equal(bootstrap.dataset.mode, 'SYNTHETIC');
  assert.equal(bootstrap.monitorAvailable, true);
  const monitor = await invoke('getMonitorData');
  assert.equal(monitor.totalIntel, 2);
  assert.equal(monitor.todayIntel, 2);
  assert.equal(monitor.latestStatus, 'staged');
  assert.deepEqual(Object.keys(monitor.logs[0]).sort(), ['date', 'directParsed', 'id', 'outcome', 'searchParsed', 'staged']);
  const result = await invoke('briefDemote', { date: '2026-12-08', category: '政策', id });
  assert.equal(result.status, 'SAVED');
  const after = await invoke('previewBootstrap');
  assert.equal(after.dataset.intel.find(row => row._id === id).briefDemoted, true);
  assert.notEqual(after.dataset.briefs['2026-12-08'].featured.政策[0], id);
  const detail = await invoke('reviewDetail', { id });
  const rejection = await invoke('submitReview', { id, session: detail.session, transition: 'rejected', expectedState: 'kept' });
  assert.equal(rejection.rejected, true);
  const view = await invoke('previewBootstrap');
  assert.equal(view.dataset.intel.some(row => row._id === id), false);
  assert.equal((await local('/start', { session })).status, 403);
  assert.equal((await local('/mobile/business', { session, operation: 'briefDemote' })).status, 404);
});

test('operator monitoring is a read-only seven-Beijing-day view of actual isolated receipts', async t => {
  const value = setup(t);
  assert.deepEqual(value.store.monitorSnapshot(firstDay), { totalIntel: 0, todayIntel: 0, logs: [], latestStatus: 'empty' });
  await seed(value, 1);
  value.setTime(firstDay + 7 * 86400000);
  value.model.read = () => { throw Error('SYNTHETIC_MONITOR_FAILURE'); };
  const failed = await value.ingest(1);
  assert.equal(failed.status, 'BRIEF_FAILED');
  const before = value.store.briefSnapshot();
  const monitor = value.store.monitorSnapshot(value.ports().clock());
  assert.equal(monitor.totalIntel, 2);
  assert.equal(monitor.todayIntel, 1);
  assert.equal(monitor.latestStatus, 'briefFailed');
  assert.deepEqual(monitor.logs.map(row => [row.id, row.outcome, row.staged]), [[failed.runId, 'briefFailed', 1]]);
  assert.deepEqual(value.store.briefSnapshot(), before);
});

test('source page confirms the separate brief-only action and reloads its real isolated projection', async t => {
  const value = setup(t);
  await seed(value, 2);
  const preview = openBriefPreview(value.ports());
  const actions = [];
  let page, modal, work;
  const api = {
    isolatedBrief: () => true, canManageBrief: () => true, operatorMode: () => true, briefDates: ['2026-12-08'],
    brief: date => value.store.feed('brief', { date }),
    briefSources: (category, date) => value.store.feed('briefSources', { date, category }),
    briefDemote(input) {
      actions.push(input);
      return preview.dispatch({ operation: 'briefDemote', input }, 'operator-session');
    }
  };
  const util = { card: item => item, metrics: () => ({ statusBarHeight: 20, capsuleBottom: 64 }),
    legacyImage: () => '', syncAgent() {}, syncDetailFavorite() {}, toast() {},
    action: (call, done) => { work = Promise.resolve(call()).then(done); } };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'miniprogram/pages/source/source.js'), 'utf8'), {
    require: file => file.endsWith('/api') ? api : file.endsWith('/config') ? require('../miniprogram/utils/config') : util,
    wx: { showModal: input => { modal = input; } },
    Page: data => { page = { ...data, setData(patch) { Object.assign(this.data, patch); } }; }
  });
  page.onLoad({ cat: '政策', date: '2026-12-08' });
  page.onShow();
  const id = page.data.list[0]._id;
  const tap = { currentTarget: { dataset: { id } } };
  page.onDemoteBrief(tap);
  modal.success({ confirm: false });
  assert.equal(actions.length, 0);
  page.onDemoteBrief(tap);
  modal.success({ confirm: true });
  await work;
  assert.deepEqual(JSON.parse(JSON.stringify(actions[0])), { date: '2026-12-08', category: '政策', id });
  assert.equal(page.data.list.some(row => row._id === id), false);
  assert.equal(value.store.feed('intelDetail', { id }).briefDemoted, true);
});

test('independent standard command rejects real execution and allows dated forced generation on reopen', async t => {
  const value = setup(t);
  await seed(value, 1);
  const base = ['scripts/run-brief-once.js', '--state-dir', value.directory, '--date', '2026-12-08', '--force'];
  const denied = spawnSync(process.execPath, base, { cwd: root, encoding: 'utf8' });
  assert.equal(denied.status, 1);
  assert.match(denied.stderr, /REAL_DATA_DENIED/);
  const forced = spawnSync(process.execPath, [...base, '--offline'], { cwd: root, encoding: 'utf8' });
  assert.equal(forced.status, 0, forced.stderr);
  assert.equal(JSON.parse(forced.stdout).status, 'SAVED');
  value.reopen();
  assert.equal(value.brief().date, '2026-12-08');
});
