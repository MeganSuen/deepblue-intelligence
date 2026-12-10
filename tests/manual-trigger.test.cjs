'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { runCrawl } = require('../server/crawl-recovery/operations/entry.cjs');
const { fixturePorts } = require('../server/crawl-recovery/operations/fixture.cjs');
const { openIsolatedStore } = require('../server/crawl-recovery/operations/isolated-store.cjs');
const { scenario } = require('./crawl-workflow/fixtures.cjs');

const site = 'https://government.example.test';
const source = { listEndpoint: site + '/index.html', host: 'government.example.test',
  parserId: 'gzwsh', name: '合成公开来源', id: 'government', defaultCity: '上海', maxItems: 3 };
const keyword = { query: '合成产业', category: 'industry', expectedSourceName: '合成搜索来源' };
const theme = { query: '合成主题', category: 'theme', expectedSourceName: '合成主题来源', themeIndustry: '集成电路' };
const articleDate = '2026-12-08';
const root = path.resolve(__dirname, '..');
const now = Date.parse('2026-12-09T01:02:03Z');
const tmp = path.join(root, 'tmp');

function example(categories = ['行业'], { search = [], keywords = [] } = {}) {
  const rows = categories.map((category, index) => {
    const row = scenario(category, 'article-' + (index + 1));
    if (category === '政策') row.responses.generateTags.eventFingerprint = '合成管理部门_发布_研发补助政策';
    return row;
  });
  const direct = rows.map(({ article }, i) => ({ ...article, url: site + '/article-' + (i + 1) + '.html' }));
  const urls = direct.map(article => '<a href="' + article.url + '">' + article.title + '</a>').join('\n');
  const pages = { [source.listEndpoint]: urls };
  for (const article of direct) pages[article.url] = '<meta name="publishdate" content="' + articleDate + '"><article>' + article.content + '</article>';
  const results = [...rows, ...search.filter(Boolean)];
  return {
    dataClass: 'SYNTHETIC', sources: rows.length ? [source] : [], keywords, pages,
    search: Object.fromEntries(keywords.map((word, i) => {
      const article = search[i]?.article;
      const value = article ? [{ name: article.title, url: article.url, siteName: article.sourceName,
        datePublished: articleDate, summary: article.content }] : [];
      return [word.query, { dataClass: 'SYNTHETIC', status: 200, body: JSON.stringify({ data: { webPages: { value } } }) }];
    })),
    plan: { listEndpoints: rows.length ? 1 : 0, detailFetches: rows.length, searchCalls: keywords.length, maxCandidates: 10, runtimeMs: 5000 },
    responses: Object.fromEntries(results.map(row => [row.article.id, row.responses])),
    quality: Object.fromEntries(results.map(row => [row.article.id, row.qualityDecision]))
  };
}

function setup(t) {
  fs.mkdirSync(tmp, { recursive: true });
  const state = fs.mkdtempSync(path.join(tmp, 'manual-trigger-test-'));
  t.after(() => fs.rmSync(state, { recursive: true }));
  return state;
}

function invoke(store, fixture, input = {}, overrides = {}) {
  return runCrawl({ ...fixture, mode: 'SYNTHETIC', requestId: 'fixture-run', themeOnly: false, ...input },
    { ...fixturePorts(fixture), store, clock: () => now, ...overrides });
}

test('manual batch uses both source paths in order, then limits analysis groups', async t => {
  const store = openIsolatedStore(setup(t));
  t.after(store.close);
  const duplicate = scenario('行业', 'article-4');
  duplicate.article.sourceName = '合成第二来源';
  const fixture = example(['行业', '政策', '同业'], { keywords: [keyword], search: [duplicate] });
  const reads = [];
  const ports = fixturePorts(fixture);
  const result = await invoke(store, fixture, { limit: 2 }, {
    direct: { ...ports.direct, read: url => { reads.push('direct'); return ports.direct.read(url); } },
    search: { ...ports.search, read: key => { reads.push('search'); return ports.search.read(key); } }
  });
  assert.equal(result.status, 'STAGED_SYNTHETIC', JSON.stringify(result.results));
  assert.deepEqual(reads, ['direct', 'direct', 'direct', 'direct', 'search']);
  assert.equal(result.groupCount, 3);
  assert.equal(result.analyzedGroups, 2);
  assert.equal(result.counts.staged, 2, JSON.stringify(result.results));
  assert.equal(result.semanticCalls.evaluateStage1, 2);
  assert.equal(result.semanticCalls.batchQualityReview, 1);
  assert.equal(result.results[2].code, 'ANALYSIS_LIMIT_SKIPPED');
  assert.equal(result.results[3].code, 'SAME_BATCH_TITLE_GROUPED');
  const industry = store.readSnapshot().rows.find(row => row.category === '行业');
  assert.equal(industry.sourceCount, 2);
  assert.equal(industry.published, false);
  assert.match(industry.analysis, /技术验证周期/);
  assert.doesNotMatch(industry.detail, /AI 分析/);
  assert.equal(industry.eventChainId.startsWith('r1-'), true);
});

test('theme-only skips all direct pages and ordinary keywords and keeps theme tagging', async t => {
  const store = openIsolatedStore(setup(t));
  t.after(store.close);
  const thematic = scenario('政策', 'article-1');
  const fixture = example([], { keywords: [keyword, theme], search: [null, thematic] });
  const result = await invoke(store, fixture, { themeOnly: true, sources: [source] });
  assert.equal(result.status, 'STAGED_SYNTHETIC');
  assert.equal(result.actual.sourceFetches, 0);
  assert.equal(result.actual.searchCalls, 1);
  assert.equal(result.counts.staged, 1);
  assert.equal(store.readSnapshot().rows[0].bochaCategory, 'theme');
});

test('SQLite after review and reopen exposes kept only through the existing feed and ignores request replay', async t => {
  const state = setup(t);
  let store = openIsolatedStore(state);
  t.after(() => store.close());
  const fixture = example();
  const first = await invoke(store, fixture);
  const { _id: id, eventChainId } = store.readSnapshot().rows[0];
  assert.equal(store.feed('intelPage', { page: 1 }).total, 0);
  assert.throws(() => store.feed('intelDetail', { id }));
  const { session } = store.reviewDetail({ id, status: 'pending' });
  assert.equal(store.listReview({}).counts.pending, 1);
  store.applyReview({ id, transition: 'kept', expectedState: 'pending', session }, new Date(now).toISOString());
  assert.throws(() => store.applyReview({ id, transition: 'kept', expectedState: 'pending', session }, now), /状态已更新/);
  store.close();
  store = openIsolatedStore(state);
  const replay = await invoke(store, fixture);
  assert.equal(first.runId, replay.runId);
  assert.equal(replay.replayed, true);
  assert.equal(store.feed('intelPage', { page: 1 }).total, 1);
  assert.ok(eventChainId);
  assert.equal(store.readSnapshot().rows.find(row => row._id === id).eventChainId, eventChainId);
  assert.equal(Object.hasOwn(store.feed('intelDetail', { id }), 'eventChainId'), false);
  assert.equal(store.reviewDetail({ id, status: 'kept' }).review.reviewStatus, 'kept');
  store.applyReview({ id, transition: 'rejected', expectedState: 'kept', session, rejectReasons: ['DUPLICATE'] }, now);
  assert.equal(store.listReview({ status: 'rejected' }).reasonCounts.DUPLICATE, 1);
  assert.equal(store.feed('intelPage', { page: 1 }).total, 0);
  const third = await invoke(store, fixture, { requestId: 'after-rejection' });
  assert.equal(third.results[0].code, 'PREVIOUSLY_WITHHELD_URL');
  assert.equal(third.actual.semanticCalls, 0);
});

test('URL duplicate merges sources idempotently without model or review changes and never mutates the archive', async t => {
  const store = openIsolatedStore(setup(t));
  t.after(store.close);
  const base = example();
  await invoke(store, base);
  const before = store.readSnapshot().rows[0];
  const extra = { ...source, name: '合成其他来源', id: 'another' };
  const duplicate = await invoke(store, base, { requestId: 'url-repeat', sources: [extra] });
  assert.equal(duplicate.status, 'STAGED_SYNTHETIC');
  assert.equal(duplicate.results[0].merge.level, 'L1');
  assert.equal(duplicate.actual.semanticCalls, 0);
  const after = store.readSnapshot().rows[0];
  assert.equal(after.sourceCount, 2);
  assert.equal(after.reviewStatus, before.reviewStatus);
  assert.equal(after.eventChainId, before.eventChainId);

  const historical = { ...before, _id: 'archive:reference', originalUrl: site + '/other.html' };
  const snapshot = { dataClass: 'HISTORICAL', rows: [historical] };
  const frozen = structuredClone(snapshot);
  const other = example();
  other.pages[site + '/other.html'] = other.pages[site + '/article-1.html'];
  other.pages[source.listEndpoint] = other.pages[source.listEndpoint].replace('/article-1.html', '/other.html');
  const archive = await invoke(store, other, { requestId: 'archive-match', sources: [extra] }, {
    historicalReference: { readSnapshot: () => snapshot }
  });
  assert.equal(archive.results[0].merge.targetId, historical._id);
  assert.equal(archive.counts.staged, 0);
  assert.deepEqual(snapshot, frozen);
  assert.equal(store.readSnapshot().rows.length, 1);
});

test('quality rejection and technical or budget failures never stage candidate rows', async t => {
  const store = openIsolatedStore(setup(t));
  t.after(store.close);
  const fixture = example();
  fixture.quality['article-1'] = 'drop';
  const rejected = await invoke(store, fixture);
  assert.equal(rejected.results[0].code, 'QUALITY_REJECTED');
  const broken = example();
  delete broken.responses['article-1'].generateIndustryCard;
  const failed = await invoke(store, broken, { requestId: 'technical-failure' });
  assert.equal(failed.status, 'FAILED');
  assert.equal(failed.results[0].state, 'CONTENT_ERROR');
  assert.equal(store.receipt(failed.runId).status, 'FAILED');
  const capped = await invoke(store, broken, { requestId: 'cap', plan: { ...fixture.plan, detailFetches: 0 } });
  assert.equal(capped.code, 'CRAWLER_DETAIL_BUDGET_EXCEEDED');
  assert.equal(capped.actual.sourceFetches, 1);
  const noModel = await invoke(store, fixture, { requestId: 'no-model-budget', plan: { ...fixture.plan, maxCandidates: 0 } });
  assert.equal(noModel.results[0].state, 'BUDGET_EXCEEDED');
  assert.equal(noModel.actual.semanticCalls, 0);
  assert.equal(store.readSnapshot().rows.length, 0);
});

test('real data and foreign paths are denied and only one isolated batch owns the lock', async t => {
  const state = setup(t);
  const store = openIsolatedStore(state);
  const secondStore = openIsolatedStore(state);
  t.after(() => { store.close(); secondStore.close(); });
  const fixture = example();
  await assert.rejects(invoke(store, fixture, { mode: 'HISTORICAL' }), /REAL_DATA_DENIED/);
  const foreign = { ...source, listEndpoint: 'https://public-source.invalid/index.html', host: 'public-source.invalid' };
  await assert.rejects(invoke(store, fixture, { sources: [foreign] }), /SYNTHETIC_SOURCE_REQUIRED/);
  assert.throws(() => openIsolatedStore(root), /ISOLATED_STATE_DIRECTORY_REQUIRED/);
  let release, started;
  const wait = new Promise(resolve => { release = resolve; });
  const first = new Promise(resolve => { started = resolve; });
  const ports = fixturePorts(fixture);
  const run = invoke(store, fixture, {}, { direct: { ...ports.direct, async read(url) {
    started();
    await wait;
    return ports.direct.read(url);
  } } });
  await first;
  try {
    await assert.rejects(invoke(secondStore, fixture, { requestId: 'overlap' }), /LOCK_OVERLAP/);
  } finally { release(); }
  assert.equal((await run).status, 'STAGED_SYNTHETIC');
});

test('timeout aborts the active port and retains the failure receipt with zero staged rows', async t => {
  const store = openIsolatedStore(setup(t));
  t.after(store.close);
  const fixture = example();
  let signal;
  const failed = await invoke(store, fixture, { plan: { ...fixture.plan, runtimeMs: 30 } }, {
    clock: Date.now,
    direct: { dataClass: 'SYNTHETIC', read(_url, options) {
      signal = options.signal;
      return new Promise(() => {});
    } }
  });
  assert.equal(failed.code, 'CRAWLER_TIMEOUT');
  assert.equal(failed.actual.sourceFetches, 1);
  assert.equal(signal.aborted, true);
  assert.equal(store.receipt(failed.runId).counts.staged, 0);
  assert.equal(store.readSnapshot().rows.length, 0);
});

test('manual command retains flags with a fixture and denies real execution before opening a database', t => {
  const state = setup(t);
  const file = path.join(state, 'input.json');
  fs.writeFileSync(file, JSON.stringify(example()), { mode: 0o600 });
  const base = ['scripts/trigger-once.js', '--state-dir', state];
  const denied = spawnSync(process.execPath, base, { cwd: root, encoding: 'utf8' });
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /REAL_DATA_DENIED/);
  assert.equal(fs.existsSync(path.join(state, 'manual-trigger.sqlite')), false);
  const result = spawnSync(process.execPath, [...base, '--offline-fixture', file, '--request-id', 'cli-fixture', '--limit', '1'],
    { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(JSON.parse(result.stdout).counts.staged, 1);
});
