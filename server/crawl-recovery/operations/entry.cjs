'use strict';

const { CrawlerRunPlan, CrawlerBudget } = require('./budget.cjs');
const { RunIdAllocator, CrawlerRunLock, opaque } = require('./coordination.cjs');
const { list, detail, dateValue, PARSERS } = require('../parser/compatibility.cjs');
const { runLegacyWorkflowOffline } = require('../workflow/engine.cjs');
const { SEMANTIC_METHODS } = require('../workflow/budget.cjs');
const { generateBrief } = require('./brief.cjs');

const environment = 'manual';
const category = new Set(['policy', 'peer', 'industry', 'theme']);
const writing = new Set(['generatePolicyCard', 'generatePeerCard', 'generateIndustryCard', 'backfillAnalysis']);
const nonfatal = new Set(['QUALITY_ACCEPTED', 'DUPLICATE_MERGE_PLANNED', 'SAME_BATCH_URL_GROUPED',
  'SAME_BATCH_TITLE_GROUPED', 'ANALYSIS_LIMIT_SKIPPED']);

function syntheticHost(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.port || !url.hostname.endsWith('.example.test') || url.username || url.password) {
    throw Error('SYNTHETIC_SOURCE_REQUIRED');
  }
  return url.hostname;
}

async function runCrawl(input, ports = {}) {
  if (input?.mode !== 'SYNTHETIC' || ports.dataClass !== 'SYNTHETIC') throw Error('REAL_DATA_DENIED');
  if (!input.plan || !Array.isArray(input.sources) || !Array.isArray(input.keywords) ||
      (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1)) ||
      typeof input.themeOnly !== 'boolean' || typeof ports.clock !== 'function') throw Error('MANUAL_RUN_INPUT_INVALID');
  opaque(input.requestId);
  const plan = { ...CrawlerRunPlan(input.plan), storageMode: 'SYNTHETIC_STAGING' };
  if (plan.runtimeMs < 1 || plan.runtimeMs > 295000 || input.plan.redirects) throw Error('MANUAL_RUN_PLAN_INVALID');
  const sources = input.themeOnly ? [] : input.sources;
  const keywords = input.keywords.filter(keyword => !input.themeOnly || keyword.category === 'theme');
  if (sources.length > (input.plan.listEndpoints ?? 0) || keywords.length > plan.searchCalls) throw Error('CRAWLER_BUDGET_EXCEEDED');
  if (sources.some(source => source.host !== syntheticHost(source.listEndpoint) ||
      !PARSERS.includes(source.parserId) || typeof source.name !== 'string' || !source.name.trim() ||
      !opaque(source.id) || !Number.isSafeInteger(source.maxItems) || source.maxItems < 1 || source.maxItems > 90) ||
      keywords.some(keyword => !category.has(keyword.category) || typeof keyword.query !== 'string' ||
        !keyword.query.trim() || typeof keyword.expectedSourceName !== 'string' || !keyword.expectedSourceName.trim())) {
    throw Error('MANUAL_SOURCE_CONFIG_INVALID');
  }
  if ((sources.length && (ports.direct?.dataClass !== 'SYNTHETIC' || typeof ports.direct.read !== 'function')) ||
      (keywords.length && (ports.search?.dataClass !== 'SYNTHETIC' || typeof ports.search.read !== 'function')) ||
      ports.model?.dataClass !== 'SYNTHETIC' || ports.briefModel?.dataClass !== 'SYNTHETIC' ||
      typeof ports.briefModel.read !== 'function' ||
      ports.store?.dataClass !== 'SYNTHETIC') throw Error('SYNTHETIC_PORT_REQUIRED');

  const budget = new CrawlerBudget(plan, undefined, ports.clock);
  const store = ports.store;
  const allocator = new RunIdAllocator(store);
  const lock = new CrawlerRunLock(store, ports.clock, { leaseMs: plan.runtimeMs + 5000 });
  const runId = await allocator.allocate(environment, input.requestId);
  const previous = store.receipt(runId);
  if (previous) return {
    ...previous, status: previous.brief?.status === 'PENDING' ? 'BRIEF_PENDING' : previous.status, replayed: true
  };
  const token = await lock.acquire(environment, runId);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), plan.runtimeMs);
  const now = ports.clock();
  const beijingDate = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
  const counts = { list: 0, detail: 0, search: 0, parsedDirect: 0, parsedSearch: 0, unusableDetail: 0, staged: 0, merged: 0 };
  const semanticCalls = {};
  const knowledgeChunks = new Set();
  const background = new Map();
  const articles = [];
  let workflow;
  let status = 'FAILED';
  let code = 'MANUAL_RUN_FAILED';

  function reserve(kind) {
    controller.signal.throwIfAborted();
    budget.consume(kind);
  }

  function read(port, ...args) {
    return new Promise((resolve, reject) => {
      const abort = () => reject(Error('CRAWLER_TIMEOUT'));
      controller.signal.addEventListener('abort', abort, { once: true });
      Promise.resolve().then(() => {
        controller.signal.throwIfAborted();
        budget.checkTime();
        return port.read(...args, { signal: controller.signal });
      }).then(resolve, reject).finally(() => controller.signal.removeEventListener('abort', abort));
    });
  }

  function add(item, meta) {
    if (articles.length >= 1000) throw Error('CANDIDATE_CAP');
    syntheticHost(item.url);
    articles.push({ id: 'article-' + (articles.length + 1), ...meta, title: item.title,
      content: item.content, url: item.url, date: item.date });
  }

  const model = Object.fromEntries(SEMANTIC_METHODS.map(method => [method, async payload => {
    reserve('semanticCalls');
    semanticCalls[method] = (semanticCalls[method] || 0) + 1;
    let researchContext;
    if (ports.knowledge && writing.has(method)) {
      if (!background.has(payload.id)) {
        const item = articles.find(article => article.id === payload.id);
        const hits = ports.knowledge.retrieve(item.title.replace(/[\u0000-\u001f]/g, ' ').slice(0, 180));
        const references = hits.slice(0, 2).map(hit => ({ id: hit.chunk_id, text: hit.text.slice(0, 280) }));
        for (const reference of references) knowledgeChunks.add(reference.id);
        background.set(payload.id, { purpose: '方法背景，不能作为个案事实或正式产品资格', references });
      }
      researchContext = background.get(payload.id);
    }
    return read(ports.model, method, { ...payload, ...(researchContext ? { researchContext } : {}) });
  }]));

  try {
    for (const source of sources) {
      reserve('sourceFetches');
      counts.list++;
      const listing = await read(ports.direct, source.listEndpoint);
      for (const item of list(listing, source, source.encoding)) {
        if (counts.detail >= (input.plan.detailFetches ?? 0)) throw Error('CRAWLER_DETAIL_BUDGET_EXCEEDED');
        reserve('sourceFetches');
        counts.detail++;
        const parsed = detail(await read(ports.direct, item.url), item, source, source.encoding);
        if (parsed?.date) {
          counts.parsedDirect++;
          add(parsed, { sourceId: source.id, sourceName: source.name, defaultCity: source.defaultCity || '全国' });
        } else counts.unusableDetail++;
      }
    }
    for (const keyword of keywords) {
      reserve('searchCalls');
      counts.search++;
      const hits = await read(ports.search, keyword);
      if (!Array.isArray(hits) || hits.length > 10 || hits.some(hit => hit?.dataClass !== 'SYNTHETIC')) throw Error('SYNTHETIC_SEARCH_RESULT_REQUIRED');
      for (const hit of hits) {
        const date = dateValue(hit.date);
        const day = Date.parse(date);
        if (!date || day > now || day < now - 7 * 86400000 || typeof hit.content !== 'string' ||
            !hit.content.trim() || typeof hit.title !== 'string' || hit.title.length < 8 || hit.title.length > 200) continue;
        const sourceName = typeof hit.sourceName === 'string' && hit.sourceName.trim() || keyword.expectedSourceName;
        counts.parsedSearch++;
        add({ ...hit, date, content: hit.content.slice(0, 8000) }, { sourceName, sourceId: sourceName.replace(/\s/g, ''), defaultCity: '全国',
          bochaCategory: keyword.category, themeIndustry: keyword.themeIndustry || '' });
      }
    }
    await lock.verify(token);
    workflow = await runLegacyWorkflowOffline({ articles, now, crawlRunId: runId, analysisLimit: input.limit,
      budget: { maxRunCalls: plan.semanticCalls } }, { model, database: store, dictionary: ports.dictionary,
      historicalReference: ports.historicalReference });
    if (workflow.results.some(row => row.state !== 'REJECTED_BY_RULE' && !nonfatal.has(row.code))) {
      code = 'WORKFLOW_FAILED';
    } else {
      ports.knowledge?.verify();
      controller.signal.throwIfAborted();
      const newIds = workflow.results.filter(row => row.storagePlan).map(row => 'planned-' + row.id);
      const pending = store.readSnapshot().rows.filter(row => row.reviewStatus === 'pending').map(row => row._id);
      const mergeable = new Set([...newIds, ...pending]);
      const merges = workflow.merges.filter(plan => plan.operation === 'MERGE_SOURCES' && mergeable.has(plan.targetId));
      budget.consume('dbCandidateWrites', newIds.length + merges.length);
      counts.staged = newIds.length;
      counts.merged = merges.length;
      status = 'STAGED_SYNTHETIC';
      code = 'DONE';
    }
  } catch (error) {
    code = controller.signal.aborted ? 'CRAWLER_TIMEOUT' :
      /^[A-Z][A-Z0-9_]+$/.test(error.message) ? error.message : 'MANUAL_RUN_FAILED';
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
  try {
    const receipt = { runId, beijingDate, status, code, counts, semanticCalls, ...budget.snapshot(),
      groupCount: workflow?.groupCount ?? 0, analyzedGroups: workflow?.analyzedGroups ?? 0,
      steps: workflow?.logs ?? [],
      knowledge: ports.knowledge?.identity ?? null, knowledgeChunks: [...knowledgeChunks],
      results: workflow?.results.map(({ id, state, code, stage, mergePlan, eventChainPlan }) => ({
        id, state, code, stage, ...(mergePlan && { merge: { targetId: mergePlan.targetId, level: mergePlan.level,
          operation: mergePlan.operation, addedSourceCount: mergePlan.addedSourceCount } }),
        ...(eventChainPlan && { eventChain: eventChainPlan })
      })) ?? [], realCalls: 0, productionExecution: false };
    try {
      if (status === 'STAGED_SYNTHETIC') receipt.brief = { status: 'PENDING' };
      store.finish(token, ports.clock, receipt, workflow);
    } catch (error) {
      if (receipt.status === 'FAILED' || error.message === 'LOCK_STALE') throw error;
      delete receipt.brief;
      return store.finish(token, ports.clock, { ...receipt, status: 'FAILED', code: 'STAGING_COMMIT_FAILED',
        counts: { ...counts, staged: 0, merged: 0 } });
    }
    if (status === 'STAGED_SYNTHETIC') await generateBrief({ runId }, ports);
    return store.receipt(runId);
  } finally {
    await lock.release(token);
  }
}

module.exports = { runCrawl };
