'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createAgentServer } = require('../../scripts/agent/server.cjs');
const { configuredProvider, standardAcceptanceProvider, leadRequestBody } = require('../../scripts/agent/provider.cjs');
const { createAcceptance } = require('../../scripts/agent/acceptance.cjs');
const { createWorkflow } = require('../../scripts/agent/workflow.cjs');
const access = 'a'.repeat(64);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const emptyReview = { revision: 0, rejected: [] };

async function harness(t, overrides = {}) {
  const control = { calls: 0 };
  const workflow = {
    byId: new Map([['news-1', {}], ['news-2', {}]]),
    async run({ sourceId, kind, prior, signal, emit }) {
      control.calls++;
      emit('开');
      await sleep(28);
      signal.throwIfAborted();
      if (kind === 'lead') {
        return { lead: sourceId === 'news-2' ? null : {
          _id: 'live-' + 'b'.repeat(64), scope: { subject: '合成园区', project: '政策试点', transaction: '发布试点', purpose: '梳理适用对象' },
          sourceIntelId: sourceId, products: []
        }, sources: [] };
      }
      emit('始');
      return { answer: prior ? '追问' : '开始', sources: [{ type: 'intel', id: sourceId }],
        dictionaryContext: { intel: ['仅在服务进程内保留的证据'] } };
    }, ...overrides.workflow
  };
  const server = createAgentServer({ access, ready: true, workflow, ...overrides, ...{ workflow } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const post = async (route, data = {}, key = access) => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + route, {
      method: 'POST', body: JSON.stringify(data), headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key }
    });
    return { status: response.status, data: await response.json() };
  };
  const { data: { session } } = await post('/session');
  const local = (route, args = {}, review = emptyReview) => post(route, { session, review, ...args });
  const wait = async id => {
    let result;
    for (let index = 0; index < 40; index++) {
      ({ data: result } = await local('/poll', { id, cursor: 0 }));
      if (result.state !== 'running') return result;
      await sleep(10);
    }
    throw Error('test did not settle');
  };
  return { post, local, wait, control };
}

test('loopback authorization, monotonic review, streamed completion and follow-ups use a server-known turn', async t => {
  const h = await harness(t);
  assert.equal((await h.post('/health', {}, 'b'.repeat(64))).status, 403);
  assert.deepEqual((await h.post('/health')).data, { modelReady: true, knowledgeReady: true });
  assert.equal((await h.local('/start', { kind: 'chat', question: '问题', sourceId: 'bogus' })).data.error, 'SOURCE_UNAVAILABLE');
  assert.equal((await h.local('/start', { kind: 'chat', question: '问题', sourceId: 'news-1', file: 'private' })).data.error, 'INVALID_REQUEST');
  const { data: initial } = await h.local('/start', { kind: 'chat', question: '问题', sourceId: 'news-1' });
  const result = await h.wait(initial.id);
  assert.deepEqual(result.chunks, ['开','始']);
  assert.equal(result.answer, '开始');
  assert.deepEqual(result.sources, [{ type: 'intel', id: 'news-1' }]);
  assert.equal(Object.hasOwn(result, 'dictionaryContext'), false);
  const { data: follow } = await h.local('/start', { kind: 'chat', question: '追问', priorId: initial.id, sourceId: 'news-1' });
  assert.deepEqual((await h.wait(follow.id)).chunks, ['开','始']);
  assert.equal((await h.local('/sync', {}, { revision: 1, rejected: ['news-1'] })).status, 200);
  assert.equal((await h.local('/poll', { id: initial.id, cursor: 0 })).data.error, 'REVIEW_OUT_OF_SYNC');
  assert.equal((await h.local('/start', { kind: 'chat', question: '问题', sourceId: 'news-1' },
    { revision: 1, rejected: ['news-1'] })).data.error, 'SOURCE_UNAVAILABLE');
  assert.equal((await h.local('/sync', {}, { revision: 1, rejected: ['news-2'] })).data.error, 'REVIEW_OUT_OF_SYNC');
});

test('dynamic knowledge health fails closed and the probe is never served from a previous release', async t => {
  let matches = 3;
  const unavailable = () => { if (!matches) throw new Error('KB_RELEASE_CHANGED'); };
  const h = await harness(t, { ready: false, checkKnowledge: unavailable,
    workflow: { searchKnowledge() { unavailable(); return Array(matches); } } });
  assert.equal((await h.post('/health')).status, 200);
  assert.equal((await h.local('/probe')).data.knowledgeMatches, 3);
  matches = 0;
  assert.deepEqual(await h.post('/health'), { status: 503, data: { modelReady: false, knowledgeReady: false } });
  assert.equal((await h.local('/probe')).data.error, 'KB_RELEASE_CHANGED');
  matches = 1;
  assert.equal((await h.local('/probe')).data.knowledgeMatches, 1);
  assert.equal((await h.local('/start', { kind: 'chat', question: '合成问题' })).data.error, 'MODEL_NOT_AUTHORIZED');
  assert.equal(h.control.calls, 0);
});

test('scoped local chat sends only one validated prior pair, and a fresh question carries no history', async t => {
  const id = 'news-1';
  const fields = { title: '合成企业公告融资进展', summary: '公告披露试点项目拟继续开展研发。' };
  const dataset = { intel: [{ _id: id, ...fields, detail: '本段不属于获准外发内容。', category: '行业',
    publishDate: '2026-01-01', admission: 'APPROVED_PRIVATE' }] };
  const hit = { chunk_id: 'ref-a', title: '测试适用条件', text: '独立偿债能力需核实，不得假设企业借款。' };
  const pack = { asset: () => ({ bytes: Buffer.from(JSON.stringify({ products: [], rules: [] })) }) };
  const scope = new Map([[id, { fields, references: [{ id: hit.chunk_id, query: hit.title, text: hit.text }] }]]);
  const first = '合成首问';
  const follow = '自然追问';
  const fresh = '独立新会话';
  const messagesSent = [];
  const workflow = createWorkflow({ dataset, pack, scope, search: () => [hit],
    generate: async function* ({ messages }) {
      messagesSent.push(messages);
      yield '业务判断。'.repeat(100);
    } });
  const h = await harness(t, { budget: 3, workflow, authorize({ question, prior, attempt }) {
    if (question !== [first, follow, fresh][attempt] || (attempt === 1 ? prior?.question !== first : Boolean(prior))) {
      throw new Error('MODEL_SCOPE_DENIED');
    }
  } });
  async function send(question, extra = {}) {
    return h.local('/start', { kind: 'chat', sourceId: id, question, ...extra });
  }
  const initial = (await send(first)).data.id;
  const answer = (await h.wait(initial)).answer;
  assert.ok(answer.length > 450);
  assert.equal((await h.local('/confirm', { id: initial })).status, 400);
  assert.equal((await send(follow)).data.error, 'MODEL_SCOPE_DENIED');
  const { session } = (await h.post('/session')).data;
  assert.equal((await send(follow, { priorId: initial, session })).data.error, 'CONTEXT_EXPIRED');
  const second = (await send(follow, { priorId: initial, history: [{ content: '客户端伪造历史' }] })).data.id;
  assert.equal((await h.wait(second)).state, 'done');
  const next = (await send(fresh)).data.id;
  assert.equal((await h.wait(next)).state, 'done');
  assert.deepEqual(messagesSent.map(messages => messages.map(message => message.role)), [
    ['system', 'user'], ['system', 'user', 'assistant', 'user'], ['system', 'user']
  ]);
  assert.equal(messagesSent[1][1].content, '前一轮问题：' + first);
  assert.equal(messagesSent[1][2].content, answer.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 450));
  assert.doesNotMatch(JSON.stringify(messagesSent), /客户端伪造历史|本段不属于获准外发内容/);
});

test('review, cancellation and timeout discard pending chunks; authorization never falls back to a response', async t => {
  const h = await harness(t);
  const { data: chat } = await h.local('/start', { kind: 'chat', question: '问题', sourceId: 'news-1' });
  await h.local('/cancel', { id: chat.id });
  assert.equal((await h.wait(chat.id)).error, 'CANCELLED');
  const { data: underway } = await h.local('/start', { kind: 'chat', question: '问题', sourceId: 'news-1' });
  const review = { revision: 1, rejected: ['news-1'] };
  await h.local('/sync', {}, review);
  assert.equal((await h.local('/poll', { id: underway.id, cursor: 0 }, review)).data.error, 'REVIEW_OUT_OF_SYNC');
  const short = await harness(t, { timeoutMs: 1 });
  const { data: slow } = await short.local('/start', { kind: 'chat', question: '问题' });
  assert.equal((await short.wait(slow.id)).error, 'DEADLINE_EXCEEDED');
  const inactive = await harness(t, { ready: false });
  assert.equal((await inactive.local('/start', { kind: 'chat', question: '问题' })).data.error, 'MODEL_NOT_AUTHORIZED');
  assert.equal(inactive.control.calls, 0);
});

test('a historical replay is labelled by the service and denies lead and follow-up requests', async t => {
  const h = await harness(t, { historicalReplay: true, budget: 1, workflow: { searchKnowledge: () => [{}] } });
  assert.equal((await h.local('/probe')).data.historicalReplay, true);
  assert.equal((await h.local('/start', { kind: 'lead', sourceId: 'news-1' })).data.error, 'MODEL_SCOPE_DENIED');
  assert.equal((await h.local('/start', { kind: 'chat', question: '问题', priorId: 'unavailable' })).data.error, 'MODEL_SCOPE_DENIED');
  const { data: start } = await h.local('/start', { kind: 'chat', question: '原问题', sourceId: 'news-1' });
  assert.equal(start.historicalReplay, true);
  assert.equal((await h.wait(start.id)).answer, '开始');
  assert.equal((await h.local('/probe')).data.modelReady, false);
  assert.equal(h.control.calls, 1);
});

test('lead generation waits for confirmation, deduplicates and admits an explicit no-opportunity outcome', async t => {
  const h = await harness(t);
  const { data: first } = await h.local('/start', { kind: 'lead', sourceId: 'news-1' });
  const draft = await h.wait(first.id);
  assert.equal(draft.lead.sourceIntelId, 'news-1');
  assert.deepEqual(draft.lead.products, []);
  const confirmed = await h.local('/confirm', { id: first.id });
  assert.deepEqual(confirmed.data.lead, draft.lead);
  assert.deepEqual((await h.local('/confirm', { id: first.id })).data, confirmed.data);
  assert.equal((await h.local('/start', { kind: 'lead', sourceId: 'news-1' })).data.error, 'DUPLICATE_OPPORTUNITY');
  const { data: second } = await h.local('/start', { kind: 'lead', sourceId: 'news-2' });
  assert.equal((await h.wait(second.id)).lead, null);
  assert.equal((await h.local('/confirm', { id: second.id })).status, 400);
  const baseline = await harness(t, { existing: [{ sourceIntelId: 'news-1' }] });
  assert.equal((await baseline.local('/start', { kind: 'lead', sourceId: 'news-1' })).data.error, 'DUPLICATE_OPPORTUNITY');
  assert.equal(baseline.control.calls, 0);
});

test('Qwen adapter enforces authorization and handles split UTF-8 SSE without a network call', async () => {
  const { TextEncoder } = globalThis;
  const chunks = new TextEncoder().encode('data: {"choices":[{"delta":{"content":"中文"},"finish_reason":"stop"}]}\r\n\r\ndata: {"choices":[],"usage":{"prompt_tokens":45,"completion_tokens":2}}\n\ndata: [DONE]\n\n');
  assert.equal(configuredProvider({ DASHSCOPE_API_KEY: 'fixture' }), null);
  const run = configuredProvider({ DEEPBLUE_AGENT_MODEL_APPROVED: 'qwen-plus-cn', DASHSCOPE_API_KEY: 'fixture' },
    async (url, options) => {
      assert.equal(new URL(url).hostname, 'dashscope.aliyuncs.com');
      const body = JSON.parse(options.body);
      assert.equal(body.enable_thinking, false);
      assert.equal(body.enable_search, false);
      assert.deepEqual(body.stream_options, { include_usage: true });
      assert.equal(body.max_tokens, 650);
      assert.equal(options.redirect, 'error');
      return new Response(new ReadableStream({
        start(controller) {
          for (let index = 0; index < chunks.length; index += 2) controller.enqueue(chunks.slice(index, index + 2));
          controller.close();
        }
      }));
    });
  const answer = [], usage = [];
  for await (const piece of run({ kind: 'chat', messages: [], signal: new AbortController().signal,
    reportUsage: item => usage.push(item) })) answer.push(piece);
  assert.deepEqual(answer, ['中文']);
  assert.deepEqual(usage, [{ inputTokens: 45, outputTokens: 2 }]);
});

test('policy drafts require anchored source evidence and cannot fabricate a formally matched product', async () => {
  const article = { _id: 'policy', title: '合成园区发布政策试点', summary: '合成园区发布政策试点并发布公开要求。',
    detail: '该园区公布政策试点，受理在园内登记的申请。', category: '政策', publishDate: '2026-01-01',
    city: '上海', industries: [], admission: 'APPROVED_PRIVATE' };
  const pack = { identity: { package_id: 'shanghai-tech-bank' }, asset: () => ({ bytes: Buffer.from('{"rules":[]}') }) };
  const draft = { title: '园区试点客群拓展', description: '公开试点可作为园区客户接触窗口，适用范围待核。',
    urgency: 'low', basis: 'summary', products: [], targetType: '园区', actionSuggestion: '先联系公开窗口核对申请条件，再梳理适用客群',
    deadlineHint: null };
  const build = (value, hits) => createWorkflow({ pack, dataset: { intel: [article] }, digest: 'digest',
    search: () => hits, generate: async function* ({ messages }) {
      assert.deepEqual(messages.map(message => message.role), ['system', 'user']);
      const data = JSON.parse(messages[1].content);
      assert.equal(data.consultation.answer, '咨询中的未经核验观点');
      assert.doesNotMatch(JSON.stringify(data.intel), /咨询中的未经核验观点/);
      yield JSON.stringify(value);
    } });
  const hits = [{ chunk_id: 'verified-ref', title: '合成规则', text: '模拟的公开适用范围' }];
  const input = { kind: 'lead', sourceId: 'policy', prior: { question: '咨询问题', answer: '咨询中的未经核验观点' },
    rejected: new Set(), signal: new AbortController().signal };
  const { lead } = await build(draft, hits).run(input);
  assert.equal(lead.description, draft.description);
  assert.deepEqual(lead.evidence, { anchor: 'summary', quote: article.summary });
  assert.equal(lead.sourceIntelId, 'policy');
  assert.deepEqual(lead.products, []);
  const unmatched = await build(draft, []).run(input);
  assert.equal(unmatched.leadReview.status, 'direction_only');
  assert.deepEqual(unmatched.lead.products, []);
  const tracking = { anchor: 'summary', quote: article.summary, tracking: '可跟踪正式实施通知中的申请对象与受理时间。' };
  assert.deepEqual((await build(tracking, []).run(input)).leadReview, { status: 'no_direction', tracking: tracking.tracking });
  await assert.rejects(() => build({ ...tracking, quote: '无来源的摘录' }, hits).run(input), /INVALID_LEAD_EVIDENCE/);
  for (const changes of [{ subject: '不存在的企业名称' }, { products: ['虚构贷款'] },
    { actionSuggestion: '建议办理「虚构贷款」' }, { description: '企业已放量，适合快速介入。' },
    { description: '企业已获得订单，可跟踪订单交付。' }, { project: '不存在的项目' }, { basis: 'knowledge' },
    { deadlineHint: '2026-01-15' }]) {
    await assert.rejects(() => build({ ...draft, ...changes }, hits).run(input), /INVALID_LEAD_EVIDENCE/);
  }
  await assert.rejects(() => build(draft, hits).run({ ...input, rejected: new Set(['policy']) }), /SOURCE_UNAVAILABLE/);
});


test('native connection probe requires a local session and fresh review without using a model call', async t => {
  let searches = 0;
  const h = await harness(t, { ready: false, workflow: { searchKnowledge(query) {
    assert.equal(query, '外部股权投资协同贷款');
    searches++;
    return [{ chunk_id: 'fixture' }];
  } } });
  assert.equal((await h.post('/probe', {}, 'b'.repeat(64))).status, 403);
  assert.equal((await h.post('/probe')).status, 401);
  assert.deepEqual((await h.local('/probe')).data, { knowledgeMatches: 1, modelReady: false });
  assert.equal((await h.local('/sync', {}, { revision: 1, rejected: ['news-2'] })).status, 200);
  assert.equal((await h.local('/probe')).data.error, 'REVIEW_OUT_OF_SYNC');
  assert.deepEqual((await h.local('/probe', {}, { revision: 1, rejected: ['news-2'] })).data,
    { knowledgeMatches: 1, modelReady: false });
  assert.equal(searches, 1);
  assert.equal(h.control.calls, 0);
});

test('only approved depth and same-source completed consultation are forwarded to workflow', async t => {
  const seen = [];
  const h = await harness(t, { allowDeep: true, workflow: {
    searchKnowledge: () => [1],
    async run(input) {
      seen.push(input);
      input.emit('一段自然 Markdown。');
      return { answer: '可作为待核线索提示。', sources: [{ type: 'intel', id: input.sourceId }] };
    }
  } });
  assert.equal((await h.local('/probe')).data.deepReady, true);
  const reply = (await h.local('/start', { kind: 'chat', mode: 'deep', sourceId: 'news-1', question: '分析一下' })).data.id;
  assert.equal((await h.wait(reply)).state, 'done');
  assert.equal(seen[0].mode, 'deep');
  assert.equal((await h.local('/start', { kind: 'lead', sourceId: 'news-2', priorId: reply })).data.error, 'CONTEXT_EXPIRED');
  const lead = (await h.local('/start', { kind: 'lead', sourceId: 'news-1', priorId: reply })).data.id;
  assert.equal((await h.wait(lead)).state, 'done');
  assert.deepEqual(seen[1].prior, { question: '分析一下', answer: '可作为待核线索提示。' });
  const standardOnly = await harness(t);
  assert.equal((await standardOnly.local('/start', { kind: 'chat', mode: 'deep', question: '分析一下' })).data.error,
    'MODEL_SCOPE_DENIED');
});

test('deep mode uses the restored professional prompt without changing the standard prompt', async () => {
  const { chatRules } = require('../../scripts/agent/answer.cjs');
  const pack = { asset: () => ({ bytes: Buffer.from('{"products":[],"rules":[]}') }) };
  const hit = { id: 'rule', chunk_id: 'demo', title: '试验线建设规则', text: '试验线建设需要核实安排。' };
  const prompts = [];
  const article = { _id: 'news-1', admission: 'APPROVED_PRIVATE', title: '合成情报', summary: '公布合成计划',
    detail: '合成公开正文。', publishDate: '2026-07-17' };
  const workflow = createWorkflow({ pack, dataset: { intel: [article] }, search: () => [hit],
    generate: async function* ({ messages }) { prompts.push(messages); yield '先核实计划。'; } });
  const input = { kind: 'chat', question: '试验线建设怎样跟进？', rejected: new Set(), signal: new AbortController().signal };
  await workflow.run(input);
  await workflow.run({ ...input, mode: 'deep', sourceId: 'news-1', quotedLead: {
    sourceIntelId: 'news-1', title: '合成业务提示', description: '仅为待核建议' } });
  assert.equal(prompts[0][0].content, chatRules);
  assert.match(prompts[1][0].content, /1500字以内/);
  assert.match(prompts[1][0].content, /介入窗口/);
  const context = JSON.parse(prompts[1].at(-1).content);
  assert.equal(context.marketingReference.title, '合成业务提示');
  assert.equal(context.intel[0].id, 'news-1');
  await assert.rejects(() => workflow.run({ ...input, sourceId: 'news-1', quotedLead: {
    sourceIntelId: 'news-2', title: '跨源引用' } }), /MODEL_SCOPE_DENIED/);
});

test('paid acceptance authorizes only the scoped five steps and requires the same cited context for follow-up', () => {
  const item = (id, questions) => ({ id, questions, fields: { title: '已审标题', summary: '已审事实' },
    references: [{ query: '合成规则', id: 'approved-ref', text: '已审知识' }], signals: [] });
  const plan = { datasetSha256: 'dataset', manifestSha256: 'manifest',
    scenarios: [item('news-1', ['问题', '追问']), item('news-2', ['政策问题'])] };
  assert.throws(() => createAcceptance(plan, 'changed', 'manifest'), /MODEL_ACCEPTANCE_SCOPE_MISMATCH/);
  const { authorize } = createAcceptance(plan, 'dataset', 'manifest');
  const chat = { kind: 'chat', sourceId: 'news-1', question: '问题', attempt: 0 };
  authorize(chat);
  assert.throws(() => authorize({ ...chat, sourceId: 'unapproved' }), /MODEL_SCOPE_DENIED/);
  assert.throws(() => authorize({ ...chat, question: '任意额外内容' }), /MODEL_SCOPE_DENIED/);
  const follow = { ...chat, attempt: 1, question: '追问' };
  assert.throws(() => authorize(follow), /MODEL_SCOPE_DENIED/);
  authorize({ ...follow, prior: chat });
  authorize({ kind: 'lead', sourceId: 'news-1', question: '', attempt: 2 });
  authorize({ kind: 'chat', sourceId: 'news-2', question: '政策问题', attempt: 3 });
  const policy = { kind: 'lead', sourceId: 'news-2', question: '', attempt: 4 };
  authorize(policy);
  assert.throws(() => authorize({ ...policy, attempt: 5 }), /MODEL_SCOPE_DENIED/);
});

test('scoped model input contains only approved archive fields and knowledge excerpts', async () => {
  const createArticle = _id => ({ _id, title: '已审标题', summary: '已审事实。禁止外发的字段外正文。',
    detail: '切勿传出', category: '政策', publishDate: '2026-01-01', admission: 'APPROVED_PRIVATE' });
  const scope = new Map([['news-1', { fields: { title: '已审标题', summary: '已审事实' },
    references: [{ query: '合成规则', id: 'approved-ref', text: '已审知识' }], signals: [] }]]);
  const messages = [];
  const build = text => createWorkflow({ scope, dataset: { intel: [createArticle('news-1'), createArticle('news-2')] },
    search: () => [{ chunk_id: 'approved-ref', title: '知识标题', text }, { chunk_id: 'not-approved', text: '其他' }],
    generate: async function* ({ messages: input }) {
      messages.push(...input);
      yield '先确认事实，再结合条件判断。';
    } });
  const input = { kind: 'chat', sourceId: 'news-1', question: '问题', settings: { city: '私有设置' },
    rejected: new Set(), signal: new AbortController().signal, emit() {} };
  await build('已审知识与非授权内容').run(input);
  const payload = JSON.parse(messages[1].content);
  assert.deepEqual(payload.intel, [{ id: 'news-1', date: '2026-01-01', fields: scope.get('news-1').fields }]);
  assert.deepEqual(payload.knowledge, [{ id: 'approved-ref', title: '知识标题', text: '已审知识' }]);
  assert.equal(Object.hasOwn(payload, 'productCandidates'), false);
  assert.deepEqual(payload.prefs, {});
  await assert.rejects(() => build('内容已更改').run(input), /EVIDENCE_UNAVAILABLE/);
});

test('scoped acceptance retains pre-reviewed extraction without changing the ordinary business contract', async () => {
  const quote = '合成企业公告拟申请上市，并披露募资用途。';
  const article = { _id: 'news', admission: 'APPROVED_PRIVATE', publishDate: '2026-01-01', category: '政策',
    title: '合成政策研究', summary: quote, detail: '' };
  const proof = { key: 'listing_plan', anchor: 'summary', quote };
  const base = { subject: '合成企业', project: null, transaction: '拟申请上市', purpose: null,
    anchor: 'summary', quote, signals: [], action: '取得同意后，了解治理准备进度。' };
  const run = (draft, reviewed) => createWorkflow({
    dataset: { intel: [article] },
    scope: new Map([[article._id, { fields: { title: article.title, summary: article.summary },
      signals: ['listing_plan'], reviewedSignals: reviewed, references: [] }]]),
    pack: { asset: () => ({ bytes: Buffer.from('{"rules":[{"signals":["listing_plan"]}]}') }) },
    search: () => [], async *generate() { yield JSON.stringify(draft); }, prepareMatch: () => ({ source: {} }),
    match() { throw new Error('MATCH_REACHED'); }
  }).run({ kind: 'lead', sourceId: article._id, rejected: new Set(), signal: new AbortController().signal });
  assert.equal((await run(null, [])).lead, null);
  await assert.rejects(run({ ...base, project: '上市加速项目' }, [proof]), /INVALID_LEAD_EVIDENCE/);
  await assert.rejects(run({ ...base, signals: [proof] }, []), /INVALID_LEAD_EVIDENCE/);
  await assert.rejects(run({ ...base, signals: [proof] }, [proof]), /MATCH_REACHED/);
});

test('ordinary signals may use separate fields for one event and cannot blend another transaction', async () => {
  const title = '合成装备企业披露改造进展';
  const transaction = '一号产线改造工程';
  const summary = '合成装备企业披露一号产线改造工程启动中试放大。';
  const sameEvent = '合成装备企业一号产线改造工程已签订采购合同。';
  const otherEvent = '合成装备企业另一个研发项目已签订采购合同。';
  const detail = sameEvent + otherEvent;
  const first = { key: 'v11_pilot_scaleup', anchor: 'summary', quote: summary };
  const second = { key: 'order_signed', anchor: 'detail:p1', quote: sameEvent };
  const draft = { title: '跟踪装备企业产业化推进', description: '同一产线的中试与采购进展提供经营观察窗口。',
    subject: '合成装备企业', basis: 'summary', urgency: 'medium', targetType: '企业', actionSuggestion: '先了解改造计划。' };
  const run = signals => createWorkflow({
    dataset: { intel: [{ _id: 'news', admission: 'APPROVED_PRIVATE', title, summary, detail, publishDate: '2026-01-01' }] },
    pack: { asset: () => ({ bytes: Buffer.from('{"rules":[{"id":"rule","signals":["v11_pilot_scaleup","order_signed"]}]}') }) },
    search: () => [{ id: 'rule', chunk_id: 'ref', text: '样本知识', title: '样本' }],
    async *generate({ messages }) {
      const data = JSON.parse(messages.at(-1).content);
      assert.deepEqual(data.intel[0].fields, { title, summary, 'detail:p1': detail });
      assert.deepEqual(data.allowedSignals, ['v11_pilot_scaleup', 'order_signed']);
      yield JSON.stringify({ ...draft, matching: { transaction, project: null, purpose: null, signals } });
    },
    prepareMatch: ({ payload }) => ({ source: {}, payload }),
    match(_pack, { payload }) {
      assert.equal(payload.signals.v11_pilot_scaleup.ref, 'intel:news#summary');
      assert.equal(payload.signals.order_signed.ref, 'intel:news#detail:p1');
      assert.equal(payload.scope.transaction, transaction);
      assert.equal(payload.scope.purpose, '未披露');
      assert.equal(payload.financing_preference, 'unconfirmed');
      assert.equal(payload.signals.order_signed.state, 'asserted');
      throw new Error('MATCH_REACHED');
    }
  }).run({ kind: 'lead', sourceId: 'news', rejected: new Set(), signal: new AbortController().signal });
  await assert.rejects(run([first, { ...second, anchor: 'summary' }]), /INVALID_LEAD_EVIDENCE/);
  await assert.rejects(run([first, { ...second, quote: otherEvent }]), /INVALID_LEAD_EVIDENCE/);
  await assert.rejects(run([first, { ...second, quote: detail }]), /INVALID_LEAD_EVIDENCE/);
  await assert.rejects(run([first, { ...second, key: 'unknown' }]), /INVALID_LEAD_EVIDENCE/);
  await assert.rejects(run([first, second, second]), /INVALID_LEAD_EVIDENCE/);
  await assert.rejects(run([first, second]), /MATCH_REACHED/);
});

test('an oversized lead signal catalog cannot displace original title, summary, or relevant excerpts', async () => {
  const title = '合成装备行业披露今年产量预测';
  const summary = '机构预计今年装备产量增加，可跟踪部件及场景需求。';
  const article = { _id: 'equipment', title, summary, detail: '报道说明属于产量预测。', category: '行业',
    admission: 'APPROVED_PRIVATE', publishDate: '2026-01-01' };
  const codes = Array.from({ length: 152 }, (_, index) => 'test_signal_from_catalog_' + index);
  const draft = { title: '装备配套与应用场景拓展', description: '行业产量预测提供客群摸排线索，需验证试点。',
    urgency: 'medium', basis: 'summary', products: [], targetType: '渠道', actionSuggestion: '先联系产业园核实配套供应商和真实试点场景。' };
  const workflow = createWorkflow({ dataset: { intel: [article] },
    pack: { asset: () => ({ bytes: Buffer.from(JSON.stringify({ rules: [{ signals: codes }] })) }) },
    search: () => [{ chunk_id: 'ref', title: '合成服务资料', text: '核查应用场景。'.repeat(48) }],
    async *generate({ messages }) {
      const data = JSON.parse(messages.at(-1).content);
      assert.ok(Buffer.byteLength(leadRequestBody(messages)) <= 7000);
      assert.equal(data.intel[0].fields.title, title);
      assert.equal(data.intel[0].fields.summary, summary);
      assert.equal(data.knowledge[0].id, 'ref');
      assert.deepEqual(data.allowedSignals, []);
      yield JSON.stringify(draft);
    } });
  const result = await workflow.run({ kind: 'lead', sourceId: article._id, mode: 'standard', rejected: new Set(),
    signal: new AbortController().signal });
  assert.equal(result.leadReview.status, 'direction_only');
  assert.deepEqual(result.lead.products, []);
});

test('ordinary lead retrieval uses the consultation question and article without taking facts from the answer', async () => {
  const title = '合成企业披露经营进展' + '情报'.repeat(75);
  const summary = '合成企业披露一号项目交付进展。';
  const article = { _id: 'news', title, summary, detail: '', publishDate: '2026-01-01', admission: 'APPROVED_PRIVATE' };
  const question = '交付后的账户如何管理？' + '问'.repeat(150);
  const answer = '已取得额外采购订单与融资意愿。';
  const catalog = { rules: [{ id: 'delivery', signals: ['delivery_reported'] }] };
  const draft = { title: '了解项目结算安排', description: '已披露交付进展，可了解结算安排。',
    urgency: 'medium', basis: 'summary', targetType: '企业', actionSuggestion: '先核实交付和对账安排。' };
  const queries = [], sent = [];
  const workflow = createWorkflow({ dataset: { intel: [article] },
    pack: { asset: () => ({ bytes: Buffer.from(JSON.stringify(catalog)) }) },
    search(_pack, query) {
      queries.push(query);
      return query.startsWith('交付后的账户') ? [{
        id: 'delivery', chunk_id: 'delivery-excerpt', title: '合成结算服务', text: '核对结算安排。'.repeat(60)
      }] : [];
    },
    async *generate({ messages }) {
      assert.ok(Buffer.byteLength(leadRequestBody(messages)) <= 7000);
      sent.push(JSON.parse(messages.at(-1).content));
      yield JSON.stringify(draft);
    },
    match() { assert.fail('retrieved knowledge must not create a matching observation'); }
  });
  const input = { kind: 'lead', sourceId: 'news', mode: 'standard', rejected: new Set(),
    signal: new AbortController().signal };
  const result = await workflow.run({ ...input, prior: { question, answer } });
  assert.equal((await workflow.run(input)).leadReview.status, 'direction_only');
  assert.deepEqual(queries, [question.slice(0, 90) + ' ' + title.slice(0, 89), title]);
  assert.deepEqual(sent[0].intel, sent[1].intel);
  assert.equal(sent[0].query, title);
  assert.deepEqual(sent[0].consultation, { question, answer,
    use: '仅用于明确待核方向。线索事实和经营信号必须由所引用的原情报逐字支持。' });
  assert.deepEqual(sent[0].allowedSignals, ['delivery_reported']);
  assert.deepEqual(sent[0].knowledge.map(({ id, text }) => [id, text.length]), [['delivery-excerpt', 280]]);
  assert.deepEqual(sent[1].knowledge, []);
  assert.equal(result.leadReview.status, 'direction_only');
});

test('a valid extraction with no admissible signals lets advice explicitly return no value', async () => {
  const summary = '合成公告仅更正上一期的排版错误。';
  const article = { _id: 'news', title: '合成出版更正说明', summary, detail: '', publishDate: '2026-01-01',
    admission: 'APPROVED_PRIVATE' };
  const stages = [];
  const workflow = createWorkflow({ dataset: { intel: [article] },
    pack: { verify() {}, asset: () => ({ bytes: Buffer.from('{"rules":[]}') }) },
    search: () => [],
    async *generate({ stage, messages }) {
      stages.push(stage);
      if (stage === 'extract') yield JSON.stringify({ subject: null, event: 'summary#1', observations: [] });
      else {
        assert.equal(JSON.parse(messages.at(-1).content).formal.status, 'insufficient_observations');
        yield 'null';
      }
    },
    match() { assert.fail('no admissible signals should not call the matcher'); }
  });
  const result = await workflow.run({ kind: 'lead', sourceId: 'news', mode: 'standard', grant: { leadPipeline: true },
    rejected: new Set(), signal: new AbortController().signal });
  assert.deepEqual(stages, ['extract', 'advise']);
  assert.equal(result.lead, null);
  assert.deepEqual(result.leadReview, { status: 'no_value', matching: 'insufficient_observations' });
});

test('staged advice requires an action title and evidence of an actual deadline', async () => {
  const summary = '合成企业发布项目报名公告。';
  const actual = '项目报名截止日期为2026年10月8日。';
  const effective = '政策有效期截至2026-12-09，办理人可提交申请。';
  const published = '公告于2026-09-01发布，项目接受报名。';
  const article = { _id: 'news', title: '合成报名公告', summary, detail: actual + effective + published,
    publishDate: '2026-09-01', admission: 'APPROVED_PRIVATE' };
  const draft = { title: '项目服务机会', todoTitle: '核对企业报名材料', description: '可协助梳理项目报名材料。',
    urgency: 'medium', targetType: '企业', actionSuggestion: '向企业了解报名准备情况。' };
  const call = output => createWorkflow({ dataset: { intel: [article] },
    pack: { verify() {}, asset: () => ({ bytes: Buffer.from('{"rules":[]}') }) }, search: () => [],
    dictionaryReview: {
      forIntel() { return {}; },
      forContext() { return { investHits: [{ name: 'SYNTHETIC_LOCAL_INVESTOR' }] }; }
    },
    async *generate({ stage, messages, dictionaryContext }) {
      if (stage === 'extract') assert.equal(dictionaryContext, undefined);
      else assert.equal(dictionaryContext.investHits[0].name, 'SYNTHETIC_LOCAL_INVESTOR');
      assert.doesNotMatch(JSON.stringify(messages), /SYNTHETIC_LOCAL_INVESTOR/);
      if (stage === 'extract') yield JSON.stringify({ subject: null, event: 'summary#1', observations: [] });
      else yield typeof output === 'string' ? output : JSON.stringify(output);
    } }).run({ kind: 'lead', sourceId: 'news', mode: 'standard', grant: { leadPipeline: true },
    rejected: new Set(), signal: new AbortController().signal });
  const withDeadline = (deadlineHint, quote) => ({ ...draft, deadlineHint, deadlineEvidence: { anchor: 'detail:p1', quote } });
  const result = await call(withDeadline('2026-10-08', actual));
  assert.equal(result.lead.todoTitle, draft.todoTitle);
  assert.equal(result.lead.deadlineHint, '2026-10-08');
  await assert.rejects(call(withDeadline('2026-12-09', effective)), /INVALID_LEAD_EVIDENCE/);
  await assert.rejects(call(withDeadline('2026-09-01', published)), /INVALID_LEAD_EVIDENCE/);
  await assert.rejects(call({ ...draft, todoTitle: undefined }), /INVALID_LEAD_EVIDENCE/);
  assert.equal((await call({ ...draft, deadlineHint: '三个月内' })).lead.deadlineHint, '三个月内');
  const wire = JSON.stringify(draft);
  const fenced = '```json\n' + wire + '\n```';
  assert.deepEqual((await call(fenced)).lead, (await call(draft)).lead);
  assert.deepEqual((await call('~~~~JSON\r\n' + wire + '\r\n~~~~')).lead.evidence, { anchor: 'summary', quote: summary });
  assert.equal((await call('```\nnull\n```')).leadReview.status, 'no_value');
  for (const bad of ['说明\n' + fenced, fenced + '\n说明', fenced + '\n' + fenced, '```json\n' + wire,
    '```json\n' + wire.slice(0, -1) + '\n```', '```js\n' + wire + '\n```',
    '```json\n' + JSON.stringify({ ...draft, basis: 'missing' }) + '\n```',
    '```json\n' + JSON.stringify({ ...draft, products: ['合成产品'] }) + '\n```']) {
    await assert.rejects(call(bad), /INVALID_LEAD_EVIDENCE/);
  }
});

test('staged evidence resolves adjacent Chinese subjects and keeps separate original facts', async () => {
  const summary = '合成甲公司披露新材料进展。公司新材料已通过客户验证。';
  const article = { _id: 'news', title: '合成甲公司新材料进展', summary, detail: '',
    publishDate: '2026-01-01', admission: 'APPROVED_PRIVATE' };
  const draft = { event: 'summary#2', subject: 'summary#1', observations: [] };
  const workflow = createWorkflow({ dataset: { intel: [article] },
    pack: { verify() {}, asset: () => ({ bytes: Buffer.from('{"rules":[]}') }) }, search: () => [],
    async *generate({ stage, messages }) {
      const input = JSON.parse(messages.at(-1).content);
      if (stage === 'extract') {
        assert.equal(input.intel[0].fields.summary, '[1]合成甲公司披露新材料进展。 [2]公司新材料已通过客户验证。');
        yield '```json\n' + JSON.stringify(draft) + '\n```';
      } else {
        assert.equal(input.intel[0].fields.summary, summary);
        assert.deepEqual(input.extraction.evidence, { anchor: 'summary', quote: '公司新材料已通过客户验证。' });
        assert.deepEqual(input.extraction.factRefs, { subject: 'summary#1', transaction: 'summary#2' });
        yield '```json\nnull\n```';
      }
    }
  });
  const result = await workflow.run({ kind: 'lead', sourceId: 'news', mode: 'standard', grant: { leadPipeline: true },
    rejected: new Set(), signal: new AbortController().signal });
  assert.equal(result.leadReview.matching, 'insufficient_observations');
});

test('staged advice uses the admitted article alone when optional matching evidence is rejected', async () => {
  const summary = '合成甲公司已签订一号产线采购合同。';
  const detail = '合成甲公司已签订一号产线采购合同，采购设备用于工艺测试。' + '\n\n' +
    '合成乙公司已签订一号产线采购合同，采购设备用于扩产。' + '\n\n' +
    '合成甲公司已签订二号产线采购合同，采购设备用于维修。' + '\n\n' +
    '合成甲公司称，合成乙公司已签订一号产线采购合同。';
  const article = { _id: 'news', title: '合成甲公司采购披露', summary, detail,
    publishDate: '2026-01-01', admission: 'APPROVED_PRIVATE', sources: [{ name: '合成新闻来源' }] };
  const order = { key: 'order_signed', state: 'asserted', ref: 'detail:p1#1' };
  const base = { event: 'summary#1', subject: 'summary#1', observations: [order] };
  const advice = { title: '了解产线采购结算', todoTitle: '了解采购付款安排', description: '可就已披露的采购合同了解结算服务需求。',
    urgency: 'medium', targetType: '企业', actionSuggestion: '联系企业财务核实付款安排。', deadlineHint: null };
  function run(change = {}, { source = article, rejected = new Set(), fault, response = advice } = {}) {
    return createWorkflow({
      dataset: { intel: [source] },
      pack: { verify() {}, asset: () => ({ bytes: Buffer.from('{"rules":[{"id":"rule","signals":["order_signed","v11_acquisition_considered","v11_deal_closing_account","round_closed"]}]}') }) },
      search: () => [{ id: 'rule', chunk_id: 'ref', text: '扩大现有授信', title: '合成条件' }],
      async *generate({ stage, messages }) {
        if (stage === 'extract') {
          if (source === article && rejected.size) assert.fail('rejected sources must never reach the provider');
          if (fault) throw Error(fault);
          yield typeof change === 'string' ? change : JSON.stringify({ ...base, ...change });
        } else {
          const input = JSON.parse(messages.at(-1).content);
          assert.equal(input.extraction, null);
          assert.equal(input.intel[0].fields.summary, summary);
          assert.deepEqual(input.formal, { status: 'rejected_evidence', matches: [], groups: [] });
          yield JSON.stringify(response);
        }
      },
      prepareMatch: ({ payload }) => ({ source: {}, payload }),
      match(_pack, { payload }) {
        assert.deepEqual(payload.scope, { subject: '合成甲公司', transaction: source.summary, project: '未披露', purpose: '未披露' });
        assert.equal(payload.signals.order_signed.ref, 'intel:news#'+(change.observations?.[0].ref.split('#')[0] || 'detail:p1'));
        throw Error('MATCH_REACHED');
      }
    }).run({ kind: 'lead', sourceId: 'news', mode: 'standard', grant: { leadPipeline: true },
      rejected, signal: new AbortController().signal });
  }
  await assert.rejects(run(), /MATCH_REACHED/);
  // The real signal reaches formal matching only for a grounded actor.
  const declared = { ...article, subjectCompany:'合成甲有限公司',
    detail:detail+'\n\n合成甲有限公司（简称“合成甲公司”）披露采购安排。' };
  await assert.rejects(run({}, {source:declared}), /MATCH_REACHED/);
  const joint = { ...article, subjectCompany:'合成乙公司', summary:'近日，合成甲公司与合成乙公司已签订采购合同。' };
  await assert.rejects(run({observations:[{...order,ref:'summary#1'}]}, {source:joint}), /MATCH_REACHED/);
  for (const source of [
    {...article,subjectCompany:'其他公司'},
    {...declared,detail:declared.detail+'另一个有限公司（简称“合成甲公司”）另有采购。'}
  ]) {
    const fallback = await run({}, {source});
    assert.equal(fallback.leadReview.matching,'rejected_evidence');
    assert.ok(fallback.lead);
  }
  for (const change of [
    { event: 'ref#1' },
    { observations: [{ ...order, ref: 'ref#1' }] },
    { transaction: '已经量产' },
    { observations: [{ ...order, ref: 'summary#2' }] },
    '```json\n{"subject":null,\n```'
  ]) await assert.rejects(run(change), /INVALID_LEAD_EVIDENCE/);
  for (const change of [
    { subject: 'detail:p2#1' },
    { observations: [{ ...order, ref: 'detail:p2#1' }] },
    { observations: [{ ...order, ref: 'detail:p3#1' }] },
    { observations: [{ ...order, ref: 'detail:p4#1' }] },
    { observations: [{ ...order, key: 'v11_acquisition_considered' }] },
    { observations: [{ ...order, key: 'v11_deal_closing_account' }] },
    { observations: [order, { ...order, key: 'round_closed' }] }
  ]) {
    const result = await run(change);
    assert.deepEqual(result.leadReview, { status: 'direction_only', matching: 'rejected_evidence' });
    assert.equal(result.lead.subjectCompany, '');
    assert.equal(result.lead.scope.transaction, article.title);
    assert.deepEqual(result.lead.evidence, { anchor: 'summary', quote: summary });
    assert.deepEqual([result.lead.matches, result.lead.groups, result.lead.products], [[], [], []]);
  }
  const badLink = { observations: [{ ...order, ref: 'detail:p2#1' }] };
  await assert.rejects(run(badLink, { source: { ...article, sources: [] } }), /INVALID_LEAD_EVIDENCE/);
  await assert.rejects(run(badLink, { rejected: new Set(['news']) }), /SOURCE_UNAVAILABLE/);
  await assert.rejects(run(badLink, { fault: 'OUTPUT_TRUNCATED' }), /OUTPUT_TRUNCATED/);
  await assert.rejects(run(badLink, { fault: 'MODEL_SCOPE_DENIED' }), /MODEL_SCOPE_DENIED/);
  await assert.rejects(run(badLink, { response: { ...advice, description: '企业已确定融资需求。' } }), /INVALID_LEAD_EVIDENCE/);
});

test('formal candidate pairs come only from included knowledge and ignore services, handoffs and untrusted metadata', async () => {
  const catalog = { rules: [{ id: 'linked-rule', candidate: 'formal', handoff: ['handoff'] },
    { id: 'service-rule', candidate: 'service' }], products: [
    { id: 'formal', name: '正式示例产品', status: 'simulation_discussion' },
    { id: 'handoff', name: '只在转介中的产品', status: 'simulation_discussion' },
    { id: 'later', name: '超过预算的候选', status: 'simulation_discussion' }
  ], services: [{ id: 'service', name: '综合服务', status: 'simulation_discussion' }] };
  const pack = { asset: () => ({ bytes: Buffer.from(JSON.stringify(catalog)) }) };
  const search = () => [
    { id: 'linked-rule', chunk_id: 'linked', title: '股权协同机制', text: '已审知识，handoff 指向 handoff。' },
    { id: 'service-rule', chunk_id: 'service-guide', title: '股权协同服务', text: '已审综合服务', product: catalog.products[1] },
    { id: 'later', chunk_id: 'trimmed', title: '股权协同资料', text: '摘录太长'.repeat(1200) }
  ];
  const response = createWorkflow({ pack, dataset: { intel: [] }, search, generate: async function* ({ messages }) {
    assert.ok(Buffer.byteLength(JSON.stringify(messages)) <= 7000);
    const payload = JSON.parse(messages[1].content);
    assert.deepEqual(payload.knowledge.map(ref => ref.id), ['linked', 'service-guide']);
    assert.deepEqual(payload.knowledge[0].product, { id: 'formal', name: '正式示例产品', status: 'simulation_discussion' });
    assert.equal(payload.knowledge[1].product, undefined);
    yield '先确认事实，再结合条件判断。';
  } });
  const rendered = await response.run({ kind: 'chat', question: '股权协同怎么判断？', rejected: new Set(), signal: new AbortController().signal });
  assert.deepEqual(rendered.sections[0].sources.map(s => s.title), ['正式示例产品', '股权协同服务']);
});

test('missing provider usage ends acceptance without retry or a second request', async t => {
  const stream = 'data: {"choices":[{"delta":{"content":"生成未验收"}}]}\n\ndata: [DONE]\n';
  const h = await harness(t, { authorize() {}, workflow: { async run(input) {
    const provider = configuredProvider({ DEEPBLUE_AGENT_MODEL_APPROVED: 'qwen-plus-cn', DASHSCOPE_API_KEY: 'fixture' },
      async () => new Response(stream));
    for await (const text of provider({ ...input, messages: [] })) input.emit(text);
  } } });
  const body = { kind: 'chat', sourceId: 'news-1', question: '问题' };
  const { data } = await h.local('/start', body);
  assert.equal((await h.wait(data.id)).error, 'USAGE_NOT_VERIFIED');
  assert.equal((await h.local('/start', body)).data.error, 'REQUEST_BUDGET_EXHAUSTED');
});

test('simulator status reopens an expired session without retrying any generation', async () => {
  const fs = require('node:fs');
  const vm = require('node:vm');
  const code = fs.readFileSync(require.resolve('../../miniprogram/utils/agent-transport.js'), 'utf8');
  const module = { exports: {} };
  const routes = [];
  let opened = 0, expire = false;
  vm.runInNewContext(code, {
    module,
    require: () => ({ access, native: true }),
    wx: { request({ url, data, success }) {
      const route = new URL(url).pathname;
      routes.push(route);
      if (route === '/session') return success({ statusCode: 200, data: { session: 'session-' + ++opened } });
      assert.equal(route, '/probe');
      if (expire && data.session === 'session-1') return success({ statusCode: 401, data: { error: 'SESSION_EXPIRED' } });
      success({ statusCode: 200, data: { knowledgeMatches: 4, modelReady: false } });
    } }
  });
  assert.equal((await module.exports.status()).knowledgeMatches, 4);
  const oldVersion = module.exports.contextVersion();
  expire = true;
  const status = await module.exports.status();
  assert.equal(status.state, 'CONNECTED');
  assert.equal(status.modelReady, false);
  assert.notEqual(module.exports.contextVersion(), oldVersion);
  assert.deepEqual(routes, ['/session', '/probe', '/probe', '/session', '/probe']);
});

test('a cancel during job acceptance settles the server cancellation before the page can probe again', async () => {
  const fs = require('node:fs');
  const vm = require('node:vm');
  const code = fs.readFileSync(require.resolve('../../miniprogram/utils/agent-transport.js'), 'utf8');
  const module = { exports: {} };
  const routes = [];
  let accept, acknowledge;
  vm.runInNewContext(code, {
    module, require: () => ({ access, native: true }),
    wx: { request({ url, data, success }) {
      const route = new URL(url).pathname;
      routes.push(route);
      const reply = value => success({ statusCode: 200, data: value });
      if (route === '/session') return reply({ session: 'session-1' });
      if (route === '/start') { accept = () => reply({ id: 'turn-1' }); return; }
      assert.equal(route, '/cancel');
      assert.equal(data.session, 'session-1');
      assert.equal(data.id, 'turn-1');
      acknowledge = () => reply({});
    } }
  });
  const work = module.exports.run('chat', { question: '合成问题' });
  await new Promise(resolve => setImmediate(resolve));
  work.cancel();
  accept();
  let ended = false;
  const pending = assert.rejects(work.promise, error => error.code === 'CANCELLED').then(() => { ended = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ended, false);
  acknowledge();
  await pending;
  assert.deepEqual(routes, ['/session', '/start', '/cancel']);
});

test('natural chat preserves the reply and lists independently retrieved public and formal reference materials', async () => {
  const id = 'intel-1';
  const article = { _id: id, title: '某科技企业公布融资进展', summary: '企业发布新一轮融资公告，计划继续研发。',
    detail: '另有研发计划。', category: '行业', publishDate: '2026-06-01', admission: 'APPROVED_PRIVATE',
    sources: [{ name: '合成公开来源' }] };
  const hits = [
    { id: 'rule-a', chunk_id: 'ref-a', title: '企业融资进展机制', text: '独立偿债能力和资金到账记录需要核实' },
    { id: 'research', chunk_id: 'ref-b', title: '研究材料', text: '企业融资进展的远期机制有待论证' }
  ];
  const catalog = { rules: [{ id: 'rule-a', candidate: 'product-a' }], products: [
    { id: 'product-a', name: '创新企业协同贷款', status: 'simulation_discussion' },
    { id: 'research', name: '研究专用方案', status: 'research_only' }
  ] };
  const pack = { asset: () => ({ bytes: Buffer.from(JSON.stringify(catalog)) }) };
  const run = value => createWorkflow({ pack, dataset: { intel: [article] }, search: () => hits,
    generate: async function* ({ messages }) {
      assert.match(messages[0].content, /直接用自然 Markdown 作答/);
      assert.match(messages[0].content, /融资公告不等于到账/);
      yield value;
    }
  }).run({ kind: 'chat', sourceId: id, question: '金融业务如何切入？', rejected: new Set(),
    signal: new AbortController().signal });
  const initial = '**先核实到资。** 公告提到"继续研发"。\n\n- 先核对付款节点。\n- 缺口确认后才讨论融资。';
  const result = await run(initial);
  assert.equal(result.answer, initial);
  assert.deepEqual(result.sections, [{ markdown: initial, sources: [
    { id, type: 'intel', title: article.title, name: '合成公开来源', date: article.publishDate },
    { id: 'ref-a', type: 'knowledge', title: '创新企业协同贷款', excerpt: hits[0].text, product: catalog.products[0] },
    { id: 'ref-b', type: 'knowledge', title: '研究材料', excerpt: hits[1].text }
  ] }]);
  assert.deepEqual(result.sources.map(source => source.id), [id, 'ref-a', 'ref-b']);
  assert.equal(result.lead, undefined);
  assert.match((await run('条件具备后可以讨论创新企业协同贷款。')).answer, /创新企业协同贷款/);
  await assert.rejects(() => run('优先推荐研究专用方案。'), { rule: 'PRODUCT_NAME_UNVERIFIED' });
  await assert.rejects(() => run('推荐产品：编造产品。'), { rule: 'PRODUCT_NAME_UNVERIFIED' });
  await assert.rejects(() => run('请访问 https://example.invalid'), { rule: 'UNSAFE_MARKDOWN' });
  await assert.rejects(() => run('客户名单已公开。'), /RESPONSE_NOT_ALLOWED/);
  await assert.rejects(() => run('字段内容'.repeat(1001)), /OUTPUT_BUDGET_EXCEEDED/);
});

test('a greeting or lack of evidence can finish without invoking a provider', async () => {
  const workflow = createWorkflow({ dataset: { intel: [] }, search: () => [],
    generate() { assert.fail('No provider needed without evidence'); } });
  const input = { kind: 'chat', rejected: new Set(), signal: new AbortController().signal };
  for (const [question, text] of [['你好', /^你好/], ['融资情况如何？', /^现有资料不足/]]) {
    const result = await workflow.run({ ...input, question });
    assert.match(result.answer, text);
    assert.deepEqual(result.sources, []);
    assert.equal(result.sections[0].markdown, result.answer);
  }
});

test('provider termination distinguishes stop, length and other incomplete streams with verified accounting', async () => {
  const signal = new AbortController().signal;
  async function read(finishReason) {
    const usage = [];
    const provider = configuredProvider({ DEEPBLUE_AGENT_MODEL_APPROVED: 'qwen-plus-cn', DASHSCOPE_API_KEY: 'fixture' },
      async () => new Response([
        'data: ' + JSON.stringify({ choices: [{ delta: { content: '合成文本' }, finish_reason: finishReason }] }),
        'data: {"choices":[],"usage":{"prompt_tokens":45,"completion_tokens":650}}',
        'data: [DONE]', ''
      ].join('\n')));
    let answer = '';
    try {
      for await (const piece of provider({ kind: 'chat', messages: [], signal, reportUsage: counts => usage.push(counts) })) answer += piece;
      return { answer, usage };
    } catch (error) {
      return { error: error.message, usage };
    }
  }
  const usage = [{ inputTokens: 45, outputTokens: 650 }];
  assert.deepEqual(await read('stop'), { answer: '合成文本', usage });
  assert.deepEqual(await read('length'), { error: 'OUTPUT_TRUNCATED', usage });
  assert.deepEqual(await read('content_filter'), { error: 'STREAM_INCOMPLETE', usage });
  assert.deepEqual(await read(undefined), { error: 'STREAM_INCOMPLETE', usage });
});

test('scoped Qwen4 standard provider accepts a long verified non-thinking stream within the approved envelope', async () => {
  const events = Array.from({ length: 1500 }, () => ({
    id: 'chatcmpl-fixture', object: 'chat.completion.chunk', model: 'qwen4-max', created: 1, usage: null,
    choices: [{ index: 0, delta: { content: '甲' }, finish_reason: null, logprobs: null }]
  }));
  events.push({ choices: [{ delta: {}, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 7200, completion_tokens: 1500 } });
  const sse = events.map(entry => 'data: ' + JSON.stringify(entry) + '\n\n').join('') + 'data: [DONE]\n\n';
  assert.ok(Buffer.byteLength(sse) > 192000);
  let requests = 0;
  const settings = { key: 'sk-local-fixture-not-a-key', host: 'llm-fixture.cn-beijing.maas.aliyuncs.com' };
  const generate = standardAcceptanceProvider({ ...settings, async request(url, options) {
    requests++;
    assert.equal(url, 'https://llm-fixture.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(JSON.parse(options.body), { model: 'qwen4-max', messages: [], stream: true,
      stream_options: { include_usage: true }, enable_search: false, enable_thinking: false,
      preserve_thinking: false, max_completion_tokens: 1500 });
    return new Response(sse);
  } });
  assert.throws(() => standardAcceptanceProvider({ ...settings, host: 'llm-fixture.ap-southeast-1.maas.aliyuncs.com',
    request: async () => assert.fail() }), /MODEL_SCOPE_DENIED/);
  const signal = new AbortController().signal;
  const usage = [];
  const consume = async (request, provider = generate) => {
    let answer = '';
    for await (const chunk of provider({ kind: 'chat', messages: [], signal, reportUsage: item => usage.push(item), ...request })) {
      answer += chunk;
    }
    return answer;
  };
  assert.equal(await consume({}), '甲'.repeat(1500));
  assert.deepEqual(usage, [{ inputTokens: 7200, outputTokens: 1500 }]);
  await assert.rejects(() => consume({ kind: 'lead' }), /MODEL_SCOPE_DENIED/);
  await assert.rejects(() => consume({ messages: [{ role: 'system', content: 'a'.repeat(6900) }] }), /INPUT_BUDGET_EXCEEDED/);
  assert.equal(requests, 1);
  const unexpectedReasoning = standardAcceptanceProvider({ ...settings,
    request: async () => new Response('data: {"choices":[{"delta":{"reasoning_content":"unexpected"}}]}\n\n') });
  await assert.rejects(() => consume({}, unexpectedReasoning), /USAGE_NOT_VERIFIED|MODEL_SCOPE_DENIED/);
});

test('a truncated reply cannot enter a chat transcript or be used by a follow-up or lead request', async t => {
  const h = await harness(t, { workflow: { async run({ emit }) {
    emit('合成残片');
    throw new Error('OUTPUT_TRUNCATED');
  } } });
  const sourceId = 'news-1';
  const { data: attempt } = await h.local('/start', { kind: 'chat', question: '问题', sourceId });
  assert.deepEqual(await h.wait(attempt.id), { state: 'error', error: 'OUTPUT_TRUNCATED' });
  assert.equal((await h.local('/start', { kind: 'chat', question: '追问', sourceId, priorId: attempt.id })).data.error, 'CONTEXT_EXPIRED');
  assert.equal((await h.local('/start', { kind: 'lead', sourceId, priorId: attempt.id })).data.error, 'CONTEXT_EXPIRED');
  assert.equal((await h.local('/confirm', { id: attempt.id })).status, 400);
});

test('rejected chat output cannot be reused in a follow-up, lead or confirmation', async t => {
  const dataset = { intel: [{ _id: 'news-1', title: '测试项目', summary: '合成项目公布新的信息。',
    detail: '试点资料。', category: '政策', publishDate: '2026-01-01', admission: 'APPROVED_PRIVATE' }] };
  const workflow = createWorkflow({ dataset, search: () => [{ chunk_id: 'fixture', title: '合成规则', text: '合成参考' }],
    generate: async function* () { yield '{"facts":[],"analysis":['; } });
  const h = await harness(t, { workflow, budget: 1 });
  assert.equal((await h.local('/probe')).data.modelReady, true);
  const sourceId = 'news-1';
  const { data: attempt } = await h.local('/start', { kind: 'chat', sourceId, question: '问题' });
  assert.deepEqual(await h.wait(attempt.id), { state: 'error', error: 'ANSWER_EVIDENCE_INVALID' });
  assert.equal((await h.local('/probe')).data.modelReady, false);
  assert.equal((await h.local('/start', { kind: 'chat', sourceId, question: '问题' })).data.error, 'REQUEST_BUDGET_EXHAUSTED');
  assert.equal((await h.local('/start', { kind: 'chat', sourceId, question: '追问', priorId: attempt.id })).data.error, 'CONTEXT_EXPIRED');
  assert.equal((await h.local('/start', { kind: 'lead', sourceId, priorId: attempt.id })).data.error, 'CONTEXT_EXPIRED');
  assert.equal((await h.local('/confirm', { id: attempt.id })).status, 400);
});

test('HTTP preview releases only checked complete blocks while terminal results and actions stay locked', async t => {
  let release, modelReached;
  const generated = new Promise(resolve => { modelReached = resolve; });
  const barrier = new Promise(resolve => { release = resolve; });
  const dataset = { intel: [{ _id: 'news-1', title: '测试项目', summary: '合成项目公布新的信息。',
    detail: '试点资料。', category: '政策', publishDate: '2026-01-01', admission: 'APPROVED_PRIVATE' }] };
  const workflow = createWorkflow({ dataset, search: () => [],
    async *generate() {
      yield '先核对公开资料。\n\n';
      yield '推荐产品：虚构';
      modelReached();
      await barrier;
      yield '快贷。\n\n';
    }
  });
  const h = await harness(t, { workflow });
  const {data:start} = await h.local('/start', {kind:'chat',sourceId:'news-1',question:'问题'});
  await generated;
  assert.deepEqual((await h.local('/poll',{id:start.id,cursor:0})).data, {state:'running',chunks:['先核对公开资料。']});
  assert.equal((await h.local('/confirm',{id:start.id})).status,400);
  release();
  assert.deepEqual(await h.wait(start.id),{state:'error',error:'ANSWER_EVIDENCE_INVALID'});
  assert.equal((await h.local('/start',{kind:'chat',question:'追问',sourceId:'news-1',priorId:start.id})).data.error,'CONTEXT_EXPIRED');
});

test('final agent requests add bounded historical references only for chat and lead advice', async () => {
  const calls = [];
  const marker = 'SYNTHETIC_PRIVATE';
  const dictionaryContext = {
    clusterParksHits: [
      { name: '合成园区甲', city: '北京', district: '合成区', contact: marker },
      { name: '不应外发'.repeat(35), city: '北京' },
      { name: '合成园区乙', city: '上海', district: '合成区' },
      { name: '合成园区丙', city: '上海' }
    ],
    chainHits: [{ name: marker, industry: '合成行业', subField: '合成赛道' }],
    sasacHits: [{ name: '档案关系', parentGroup: marker }],
    investHits: [{ name: '合成投资机构', fields: ['先进制造', 'contact@example.org'], lists: [marker] }]
  };
  const messages = [{ role: 'system', content: '合成专业提示' },
    { role: 'user', content: JSON.stringify({ intel: [{ title: '合成原始事实' }], formal: { state: 'verified' } }) }];
  const request = async (_url, options) => {
    calls.push(options.body);
    return new Response('data: {"choices":[{"delta":{"content":"合成应答"},"finish_reason":"stop"}]}\n\n' +
      'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":2}}\n\ndata: [DONE]\n\n');
  };
  const run = async (stage, mode = 'standard', source = messages, context = dictionaryContext) => {
    const provider = standardAcceptanceProvider({ key: 'sk-fixture-not-a-secret', host: 'dashscope.aliyuncs.com',
      request, allowDeep: !stage, leadStage: stage });
    for await (const chunk of provider({ kind: stage ? 'lead' : 'chat', stage, mode, messages: source, dictionaryContext: context,
      signal: new AbortController().signal })) assert.equal(chunk, '合成应答');
    const body = calls.at(-1);
    assert(Buffer.byteLength(body) <= 7000);
    assert.doesNotMatch(body, /SYNTHETIC_PRIVATE|不应外发|contact@example\.org|合成园区丙|parentGroup/);
    const sent = JSON.parse(body);
    assert.equal(sent.messages[0].content, source[0].content);
    const { dictionaryReference, ...facts } = JSON.parse(sent.messages.at(-1).content);
    assert.deepEqual(facts, JSON.parse(source.at(-1).content));
    if (dictionaryReference) {
      assert.match(dictionaryReference.use, /历史字典背景参考/);
      assert.match(dictionaryReference.use, /客户需求.*股权关系.*授信条件.*正式产品匹配/);
      assert(dictionaryReference.entries.every(row => JSON.stringify(row).length <= 100));
    }
    return { sent, dictionaryReference };
  };
  for (const mode of ['standard', 'deep']) {
    const { sent, dictionaryReference } = await run(undefined, mode);
    assert.equal(sent.max_completion_tokens, mode === 'standard' ? 1500 : 4000);
    assert.deepEqual(dictionaryReference.entries, [
      { park: '合成园区甲', city: '北京', district: '合成区' },
      { park: '合成园区乙', city: '上海', district: '合成区' }
    ]);
    assert.deepEqual((await run(undefined, mode, messages, { chainHits: dictionaryContext.chainHits })).dictionaryReference.entries,
      [{ industry: '合成行业', subField: '合成赛道' }]);
  }
  assert.equal((await run('extract')).dictionaryReference, undefined);
  assert.deepEqual((await run('advise')).dictionaryReference.entries, [
    { institution: '合成投资机构', directions: '先进制造' },
    { park: '合成园区甲', city: '北京', district: '合成区' }
  ]);
  const tight = [messages[0], { role: 'user', content: JSON.stringify({ fact: '甲'.repeat(2170) }) }];
  const first = await run('advise', 'standard', tight, {});
  const second = await run('advise', 'standard', tight);
  assert.equal(second.dictionaryReference, undefined);
  assert.deepEqual(first.sent, second.sent);
});

test('staged advice preserves an explicitly named alias outside the dictionaries', async () => {
  const { createHistoricalReview } = require('../../scripts/dictionaries/historical.cjs');
  const { verifiedPrincipal } = require('../../scripts/dictionaries/context.cjs');
  const article = { _id:'news', admission:'APPROVED_PRIVATE', publishDate:'2026-09-01', sources:[{name:'合成来源'}],
    title:'研发项目公告', summary:'星海科技宣布启动项目报名工作。',
    detail:'星海科技有限公司（以下简称“星海科技”）发布项目报名公告。', subjectCompany:'星海科技有限公司' };
  const dataset = { mode:'HISTORICAL', intel:[article] };
  const missing = () => ({ status:'NO_MATCH', candidates:[] });
  const review = createHistoricalReview(dataset,{lookup:missing,mentions:missing,sameEntity:()=>undefined},dataset.intel);
  const stages = [];
  const result = await createWorkflow({ dataset, dictionaryReview:review, search:()=>[],
    pack:{verify(){},asset:()=>({bytes:Buffer.from('{"rules":[]}')})},
    async *generate({stage,messages}) {
      stages.push(stage);
      if(stage==='extract') yield JSON.stringify({subject:'summary#1',event:'summary#1',observations:[]});
      else {
        assert.equal(JSON.parse(messages.at(-1).content).extraction.scope.subject,'星海科技');
        yield JSON.stringify({ title:'项目服务机会',todoTitle:'核对企业报名材料',description:'可协助梳理项目报名材料。',
          urgency:'medium',targetType:'企业',actionSuggestion:'向企业了解报名准备情况。' });
      }
    }
  }).run({kind:'lead',sourceId:'news',mode:'standard',grant:{leadPipeline:true},rejected:new Set(),signal:new AbortController().signal});
  assert.deepEqual(stages,['extract','advise']);
  assert.equal(result.lead.subjectCompany,'星海科技');
  assert.equal(review.samePrincipal('news','星海科技',new Set()),true);
  assert.equal(review.samePrincipal('news','其他机构',new Set()),undefined);
  for (const prefix of ['', '近日', '近日，', '6月22日，']) {
    assert.equal(verifiedPrincipal({...article,detail:prefix+'星海科技有限公司宣布项目启动。'}),article.subjectCompany);
  }
  const { supportsActor,sourceIdentity } = require('../../scripts/dictionaries/context.cjs');
  const target = {...article,subjectCompany:'标的公司'};
  assert.equal(supportsActor(target,'投资公司','近日，投资公司拟收购标的公司股权。',{}),true);
  assert.equal(supportsActor(target,'投资公司','投资公司拟收购标的公司旗下子公司。',{}),false);
  assert.equal(sourceIdentity(article,'其他有限公司','星海科技',{}),false);
  assert.equal(verifiedPrincipal({...article,subjectCompany:'星海'}),'');
});

test('chat binds retrieval and displayed references to the approved topic and the final serialized request', async () => {
  const article = (_id, category, title, summary) => ({
    _id, category, title, summary, detail: summary, publishDate: '2026-06-01', admission: 'APPROVED_PRIVATE'
  });
  const dataset = { intel: [
    article('policy', '政策', '离岸金融跨境结算试点规则', '试点限经确认的结算主体，资金须用于已核实的跨境交易。'),
    article('peer', '同业', '银行试点跨境结算核验', '跨境结算的交易真实性需要证明。'),
    article('game', '行业', '赛事举办方公布设备更新安排', '解读一下赛事设备的更新安排。'),
    article('industry', '行业', '机器人中试放大验证', '机器人中试放大仍在验证。'),
    article('financing', '行业', '某科创企业完成新一轮股权融资', '新资金计划用于研发和扩大生产。'),
    article('unrelated-cash', '同业', '某零售机构现金管理升级', '这项现金管理新规只适用于该零售机构。')
  ] };
  const refs = [
    { id: 'equipment', chunk_id: 'equipment-1', title: '设备更新政策', text: '设备补贴仅覆盖更新企业。', score: 1000 },
    { id: 'cash', chunk_id: 'cash-1', title: '现金管理与账户权限',
      text: '提供收付管理、资金归集及账户权限设置，适用条件须按实际需求核实。', score: 3 },
    { id: 'factoring', chunk_id: 'factoring-1', title: '保理与应收账款',
      text: '先核应收账款真实性和权属，再判断是否适用。', score: 2 },
    { id: 'cross', chunk_id: 'cross-1', title: '跨境结算核验', text: '须有真实跨境结算交易凭证。', entityType: 'policies', source_ids: ['src-a'], score: 12 },
    { id: 'cross', chunk_id: 'cross-2', title: '跨境结算核验', text: '试点跨境结算仅限核定主体。', entityType: 'policies', source_ids: ['src-a'], score: 10 },
    { id: 'cross', chunk_id: 'cross-duplicate', title: '跨境结算核验', text: '须有真实跨境结算交易凭证。', entityType: 'policies', source_ids: ['src-a'], score: 8 },
    { id: 'other-cross', chunk_id: 'cross-other', title: '跨境结算核验', text: '离岸金融跨境结算另有核验要求。', entityType: 'policies', source_ids: ['src-b'], score: 5 }
  ];
  const queries = [], sent = [];
  const mock = standardAcceptanceProvider({ key: 'sk-local-fixture-not-a-key',
    host: 'llm-fixture.cn-beijing.maas.aliyuncs.com', allowDeep: true, async request(_url, { body }) {
      assert.ok(Buffer.byteLength(body) <= 7000);
      assert.doesNotMatch(body, /source_ids|sourceIds|entityType|documentPath|src-a|src-b|cross-duplicate|equipment-1/);
      sent.push(JSON.parse(body).messages);
      return new Response([
        'data: {"choices":[{"delta":{"content":"先核适用范围和证据。"},"finish_reason":"stop"}]}',
        'data: {"choices":[],"usage":{"prompt_tokens":350,"completion_tokens":10}}',
        'data: [DONE]', ''
      ].join('\n\n'));
    } });
  const workflow = createWorkflow({ dataset, generate: mock, sharePreferences: false,
    search(_pack, query, options) { assert.deepEqual(options, { chat: true }); queries.push(query); return refs; } });
  const run = input => workflow.run({ kind: 'chat', rejected: new Set(), signal: new AbortController().signal, ...input });
  const payload = () => JSON.parse(sent.at(-1).at(-1).content);
  const first = await run({ sourceId: 'policy', question: '帮我解读一下', settings: { industries: ['赛事'] } });
  assert.match(queries.at(-1), /^离岸金融跨境结算试点规则/);
  assert.deepEqual(payload().intel.map(row => row.id), ['policy', 'peer']);
  assert.deepEqual(new Set(payload().knowledge.map(row => row.id)), new Set(['cross-1', 'cross-2', 'cross-other']));
  assert.equal(first.sources.length, 5);
  const presented = first.sections[0].sources.filter(row => row.type === 'knowledge');
  assert.equal(presented.length, 2);
  assert.equal(presented[0].title, presented[1].title);
  const group = presented.find(row => row.fragments.length === 2);
  assert.match(group.excerpt, /真实跨境结算交易凭证/);
  assert.match(group.excerpt, /仅限核定主体/);
  assert.deepEqual(group.fragments.flatMap(row => row.sourceIds), ['src-a', 'src-a']);
  const prior = { question: '帮我解读一下', answer: first.answer, chatContext: first.chatContext };
  const second = await run({ question: '那么核验什么？', prior, mode: 'deep' });
  assert.equal(second.chatContext.sourceId, 'policy');
  assert.ok(sent.at(-1).some(message => message.role === 'assistant'));
  assert.deepEqual(payload().intel.map(row => row.id), ['policy', 'peer']);
  await run({ question: '那么机器人中试放大完成了吗？', prior });
  assert.match(queries.at(-1), /^那么机器人中试放大/);
  assert.deepEqual(payload().intel.map(row => row.id), ['industry']);
  assert.deepEqual(payload().knowledge, []);
  assert.equal(sent.at(-1).some(message => message.role === 'assistant'), false);
  await run({ sourceId: 'policy', question: '跨境结算有哪些限定？' });
  assert.match(queries.at(-1), /跨境结算有哪些限定/);
  await assert.rejects(run({ question: '那么核验什么？', prior, rejected: new Set(['policy']) }), /SOURCE_UNAVAILABLE/);

  const cashQuestion = '现金管理怎么做？';
  const cash = await run({ sourceId: 'financing', question: cashQuestion });
  assert.match(queries.at(-1), /^某科创企业完成新一轮股权融资.*现金管理怎么做/u);
  assert.ok(payload().knowledge.some(row => row.id === 'cash-1' && /适用条件须按实际需求核实/u.test(row.text)));
  assert.deepEqual(payload().intel.map(row => row.id), ['financing']);
  assert.match(payload().intel[0].fields.summary, /计划用于研发和扩大生产/u);
  assert.ok(cash.sections[0].sources.some(row => row.type === 'knowledge' && row.id === 'cash-1'));
  assert.equal(Object.hasOwn(payload(), 'focus'), false);

  const factoring = await run({ sourceId: 'financing', question: '如何保理？' });
  assert.ok(factoring.sources.some(row => row.id === 'factoring-1'));
  assert.deepEqual(payload().intel.map(row => row.id), ['financing']);

  let recent = { question: cashQuestion, answer: cash.answer, chatContext: cash.chatContext };
  for (const question of ['下一步怎么跟进？', '这家企业下一步怎么跟进？', '这家企业有什么风险？', '产品适配吗？',
    '适用条件是什么？', '推进顺序呢？']) {
    const result = await run({ question, prior: recent });
    assert.deepEqual(payload().intel.map(row => row.id), ['financing'], question);
    assert.ok(payload().knowledge.some(row => row.id === 'cash-1'), question);
    assert.equal(sent.at(-1).find(message => message.role === 'assistant')?.content, recent.answer, question);
    recent = { question, answer: result.answer, chatContext: result.chatContext };
  }
  const switched = await run({ question: '那么机器人中试放大完成了吗？', prior: recent });
  assert.equal(switched.chatContext.sourceId, '');
  assert.deepEqual(payload().intel.map(row => row.id), ['industry']);
  assert.deepEqual(payload().knowledge, []);
  assert.equal(sent.at(-1).some(message => message.role === 'assistant'), false);

  await run({ question: '现金管理怎么做？' });
  assert.ok(payload().knowledge.some(row => row.id === 'cash-1'));
  assert.ok(payload().intel.every(row => row.id !== 'financing'));
  assert.equal(sent.at(-1).some(message => message.role === 'assistant'), false);
});
