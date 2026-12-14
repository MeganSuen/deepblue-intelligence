'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { archiveModule } = require('../../miniprogram/utils/dataset-fingerprint');
const { replayBusiness } = require('../../miniprogram/utils/business-state');
const { hash } = require('../../scripts/simbank/release.cjs');
const { openHistoryExtras } = require('../../scripts/agent/history-extras.cjs');
const { FORMAL_APPLICATION_ID, openOperationalFeed } = require('../../scripts/agent/operational-feed.cjs');
const { openBusiness } = require('../../scripts/agent/cvm-business.cjs');
const { createAgentServer } = require('../../scripts/agent/server.cjs');
const { buildBrief } = require('../../server/crawl-recovery/brief/engine.cjs');
const { statsFor } = require('../../server/crawl-recovery/brief/snapshot.cjs');
const { syntheticBrief } = require('../../server/crawl-recovery/operations/brief-fixture.cjs');

function folder(t) {
  const result = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'deepblue-preintegration-'));
  t.after(() => fs.rmSync(result, { recursive: true, force: true }));
  return result;
}

test('approved archive supplement fills only known empty slots and preserves the immutable snapshot', t => {
  const date = '2026-06-22';
  const card = { summary: '', aiAnalysis: { 研究员: '' } };
  const brief = { date, stats: { total: 3 }, featured: { 同业: ['archived-1'] }, synthCards: { 同业: card } };
  const dataset = { mode: 'HISTORICAL', briefs: { [date]: brief }, intel: [] };
  const digest = 'a'.repeat(64);
  const history = { data: { dataset, legacy: { datasetSha256: hash(archiveModule(dataset)),
    leads: [{ _id: 'archived-lead', actionSuggestion: '' }] } }, digest, readSnapshot: () => dataset };
  const directory = folder(t);
  const body = { schema: 1, baselineSha256: digest, briefs: [{ date, category: '同业', roles: { 研究员: '合成角色分析' },
    summary: '合成摘要' }], actions: [{ id: 'archived-lead', actionSuggestion: '合成行动建议' }], topics: [] };
  function save(value) {
    const bytes = JSON.stringify(value);
    const checksum = hash(bytes);
    fs.writeFileSync(path.join(directory, 'history-extras-' + checksum + '.json'), bytes);
    return checksum;
  }
  const checksum = save(body);
  const restored = openHistoryExtras(directory, checksum, history);
  const restoredBrief = restored.data.dataset.briefs[date];
  assert.equal(restoredBrief.synthCards.同业.aiAnalysis.研究员, '合成角色分析');
  assert.equal(restoredBrief.synthCards.同业.summary, '合成摘要');
  assert.equal(restored.data.legacy.leads[0].actionSuggestion, '合成行动建议');
  assert.deepEqual(restoredBrief.stats, brief.stats);
  assert.deepEqual(restoredBrief.featured, brief.featured);
  assert.equal(restored.readSnapshot(), dataset);
  assert.equal(card.summary, '');
  assert.throws(() => openHistoryExtras(directory, checksum, restored), /INVALID_BRIEF_ROLE_SUPPLEMENT/);
  const wrong = save({ ...body, baselineSha256: 'b'.repeat(64) });
  assert.throws(() => openHistoryExtras(directory, wrong, history), /HISTORY_EXTRAS_BASELINE_MISMATCH/);
});

test('formal monitor SQLite rejects a substitute store and never counts synthetic receipts', t => {
  const filename = path.join(folder(t), 'operations.sqlite');
  const writer = new DatabaseSync(filename);
  writer.exec('CREATE TABLE batches(id TEXT, receipt TEXT); CREATE TABLE candidates(id TEXT, batch_id TEXT, document TEXT);' +
    'CREATE TABLE daily_brief(day TEXT, document TEXT);');
  assert.throws(() => openOperationalFeed(filename), /OPERATIONS_SOURCE_INVALID/);
  writer.exec(`PRAGMA application_id = ${FORMAL_APPLICATION_ID}`);
  const feed = openOperationalFeed(filename);
  t.after(() => { feed.close(); writer.close(); });
  const revision = feed.revision();
  writer.prepare('INSERT INTO batches VALUES (?, ?)').run('synthetic-run', JSON.stringify({ dataClass: 'SYNTHETIC',
    runId: 'synthetic-run', status: 'SAVED', beijingDate: '2026-12-08' }));
  writer.prepare('INSERT INTO candidates VALUES (?, ?, ?)').run('synthetic-candidate', 'synthetic-run', '{}');
  assert.notEqual(feed.revision(), revision);
  const snapshot = feed.snapshot(Date.parse('2026-12-08T10:00:00Z'));
  assert.deepEqual(snapshot.intel, []);
  assert.deepEqual(snapshot.briefs, {});
  assert.deepEqual(snapshot.monitor, { totalIntel: 0, todayIntel: 0, latestStatus: 'empty', logs: [] });
});

test('mobile admin alone can demote and reflow approved briefs, while global rejection removes the source', async t => {
  const filename = path.join(folder(t), 'business.sqlite');
  const date = '2026-12-08';
  const clock = () => new Date('2026-12-08T10:00:00Z');
  const rows = Array.from({ length: 7 }, (_, index) => ({ _id: 'fixture-' + index, admission: 'APPROVED_PRIVATE',
    title: '模拟事项 ' + index, summary: '合成来源摘要', detail: '合成原文', category: index < 6 ? '政策' : '同业',
    industries: ['集成电路'], city: '全国', source: '合成来源', sources: [], publishDate: '2026-12-06',
    ingestedDate: date, createdAt: '2026-12-08T03:00:00Z', recordKind: 'INTELLIGENCE', contentPassed: true }));
  const fixtureOutput = (method, payload) => syntheticBrief.read(method, payload);
  const { document } = await buildBrief({ date, cards: rows, stats: statsFor(rows) }, null, fixtureOutput, clock().getTime(), { combinedRoles: true });
  const calls = [];
  let failGeneration = false;
  const briefCall = (method, payload) => {
    calls.push(method);
    if (failGeneration) throw new Error('SYNTHETIC_TEST_FAILURE');
    return fixtureOutput(method, payload);
  };
  // Separate injected synthetic port. No fixture receipt is promoted to the production SQLite schema.
  const feed = { revision: () => 1, snapshot: () => ({ revision: 1, intel: rows, briefs: { [date]: document },
    monitor: { logs: [], latestStatus: 'empty' } }) };
  const history = { digest: 'b'.repeat(64), data: { dataset: { mode: 'HISTORICAL', intel: [], briefs: {},
    date: '2026-06-22', industryTags: [] }, operations: { priority: {}, themes: [] } } };
  const open = options => openBusiness(filename, history, undefined, new Map(), clock, { operationsFeed: feed, ...options });
  let business = open({ briefCall });
  t.after(() => business.close());
  const mobile = { authenticate: token => ({ 'Bearer owner': 'proof-owner', 'Bearer reader': 'proof-reader' })[token],
    canOperate: proof => proof === 'proof-owner' };
  const server = createAgentServer({ access: 'a'.repeat(64), testAccess: 'b'.repeat(64), workflow: { byId: new Map() },
    business: { owner: business }, mobile });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  async function post(actor, route, body = {}) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/mobile/${route}`, { method: 'POST',
      headers: { authorization: 'Bearer ' + actor, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, ...await response.json() };
  }
  const { session } = await post('owner', 'session');
  const { session: readerSession } = await post('reader', 'session');
  const call = (operation, input = {}, command) => post('owner', 'business', { operation, input, command, session });
  const phoneState = async () => {
    const { result } = await call('bootstrapPaged');
    return replayBusiness(result, result.events).core;
  };
  for (const operation of ['getMonitorData', 'submitReview', 'excludeTheme', 'briefDemote', 'briefRecompute']) {
    const denied = await post('reader', 'business', { operation, session: readerSession });
    assert.deepEqual(denied, { status: 403, error: 'OPERATOR_ACCESS_REQUIRED' });
  }
  assert.equal((await post('reader', 'business', { operation: 'getStats', session: readerSession })).status, 200);
  for (const [operation, result] of [['browsingStats', { readCount: 0, favCount: 0 }], ['listReading', []]]) {
    const response = await post('reader', 'business', { operation, session: readerSession });
    assert.deepEqual(response, { status: 200, result });
    assert.equal((await post('reader', 'business', { operation, session })).status, 401);
  }
  assert.deepEqual((await call('getMonitorData')).result, { logs: [], latestStatus: 'empty' });
  const { 0: demoted, 1: removed } = document.featured.政策;
  const next = document.pool.政策[5];
  const revision = await call('briefDemote', { date, category: '政策', id: demoted }, 'synthetic-demote-001');
  assert.equal(revision.result?.status, 'SAVED');
  assert.equal((await phoneState()).request('intelAvailable', { id: demoted }), true);
  let brief = (await phoneState()).request('brief', { date });
  assert.equal(brief.stats.total, 7);
  assert.deepEqual(brief.synthCards.同业, document.synthCards.同业);
  assert.equal(brief.featured.政策.at(-1), next);
  assert.deepEqual(calls, ['synthesizePolicy', 'generateBullets']);
  const review = { id: removed, expectedState: 'pending', transition: 'rejected', rejectReasons: ['LOW_QUALITY'], session };
  const rejection = await call('submitReview', review, 'synthetic-reject-001');
  assert.equal(rejection.result?.brief.status, 'SAVED');
  assert.deepEqual(await call('submitReview', review, 'synthetic-reject-001'), rejection);
  assert.equal((await phoneState()).request('intelAvailable', { id: removed }), false);
  brief = (await phoneState()).request('brief', { date });
  assert.equal(brief.stats.total, 6);
  assert.equal(brief.pool.政策.includes(removed), false);
  assert.equal(brief.pool.政策.includes(demoted), false);
  const compact = (await call('bootstrapPaged')).result;
  assert.deepEqual(replayBusiness(compact, compact.events).core.request('brief', { date }), brief);
  failGeneration = true;
  const failure = await call('briefRecompute', { date, category: '政策' }, 'synthetic-recompute-001');
  assert.deepEqual(failure.result, { status: 'FAILED', code: 'BRIEF_RECOMPUTE_FAILED' });
  assert.deepEqual((await phoneState()).request('brief', { date }), brief);
  business.close();
  business = open();
  assert.deepEqual(business.dispatch({ operation: 'brief', input: { date } }), brief);
  assert.equal(business.dispatch({ operation: 'mobileBootstrap' }).briefManagement, false);
  const pending = await business.dispatch({ operation: 'submitReview', input: { ...review, id: next }, command: 'synthetic-reject-002' }, session);
  assert.deepEqual(pending, { brief: { status: 'PENDING', code: 'BRIEF_RECOMPUTE_NOT_AUTHORIZED' } });
  const withheld = business.dispatch({ operation: 'brief', input: { date } });
  assert.equal(withheld.stats.total, 5);
  assert.equal(withheld.synthCards.政策, null);
  assert.deepEqual(withheld.synthCards.同业, document.synthCards.同业);
});
