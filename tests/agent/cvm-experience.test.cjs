'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { hash } = require('../../scripts/simbank/release.cjs');
const { openExperience } = require('../../scripts/agent/cvm-experience.cjs');
const { createWorkflow } = require('../../scripts/agent/workflow.cjs');
const { createAgentServer } = require('../../scripts/agent/server.cjs');
const { leadRequestBody } = require('../../scripts/agent/provider.cjs');

const owner = 'a'.repeat(64), tester = 'b'.repeat(64), preview = 'c'.repeat(64);
const news = id => ({ _id: id, title: '合成企业公告拟扩建试验线', summary: '合成企业披露试验线建设安排。',
  detail: '', admission: 'APPROVED_PRIVATE', publishDate: '2026-01-01' });
const dataset = { intel: [news('first'), news('other'), news('rejected')] };
const history = { digest: 'd'.repeat(64) };
const pack = { identity: { manifest_sha256: 'e'.repeat(64) },
  asset: () => ({ bytes: Buffer.from('{"rules":[],"products":[]}') }) };

function fixture(t, maxCalls, upstream, budgetUnits = 2520000) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cvm-experience-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'owner-experience.json');
  const env = { DEEPBLUE_CVM_EXPERIENCE: 'owner-preview-v1', CREDENTIALS_DIRECTORY: directory };
  const args = { history, config: directory, data: directory, env, upstream, now: () => now };
  let now = Date.now();
  const permit = { digest: hash(preview), historySha256: history.digest, scope: 'visible-history-simbank',
    issuedAt: now, expiresAt: now + 15 * 60 * 1000, maxCalls, budgetUnits };
  fs.writeFileSync(path.join(directory, 'dashscope'), 'sk-synthetic-fixture-only', { mode: 0o600 });
  const write = value => fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  return { open: () => openExperience(args), permit, write, expire: () => { now = permit.expiresAt; },
    remove: () => fs.unlinkSync(file), ledger: path.join(directory, 'owner-experience.sqlite') };
}

function offlineResponse(text) {
  const frame = value => 'data: ' + JSON.stringify(value) + '\n\n';
  return new Response(frame({ choices: [{ delta: { content: text }, finish_reason: 'stop' }] }) +
    frame({ usage: { prompt_tokens: 18, completion_tokens: 6 } }) + 'data: [DONE]\n\n');
}

for (const maxModel of [false, true]) {
  test(maxModel ? 'a separately scoped max pipeline reserves two max attempts and never grants deep chat' :
        'an isolated lead pipeline requires both costs up front and accounts each lead stage independently', async t => {
    const sent = [];
    const f = fixture(t, 2, async (_url, { body }) => {
      sent.push(JSON.parse(body));
      return offlineResponse('null');
    }, maxModel ? 2340000 : 1239600);
    const permit = { ...f.permit, scope: maxModel ? 'visible-history-simbank-lead-max-pipeline' : 'visible-history-simbank-lead-pipeline' };
    const live = f.open();
    t.after(() => live.close());
    const auth = { kind: 'lead', mode: 'standard', preview: hash(preview), jobId: 'two-step' };
    f.write({ ...permit, maxCalls: 1 });
    assert.throws(() => live.authorize(auth), /MODEL_SCOPE_DENIED/);
    f.write({ ...permit, budgetUnits: permit.budgetUnits - 1 });
    assert.throws(() => live.authorize(auth), /MODEL_SCOPE_DENIED/);
    f.write(permit);
    assert.throws(() => live.authorize({ ...auth, kind: 'chat', mode: 'deep' }), /MODEL_SCOPE_DENIED/);
    const grant = live.authorize(auth);
    assert.equal(grant.maxLeadExtraction, maxModel);
    const manifest = pack.identity.manifest_sha256;
    async function step(stage, overrides = {}) {
      for await (const text of live.generate({ ...auth, stage, grant, manifest, messages: [], signal: AbortSignal.timeout(5000),
        reportUsage: counts => live.usage(grant, { ...counts, stage }), ...overrides })) assert.equal(text, 'null');
    }
    await assert.rejects(step('advise'), /MODEL_SCOPE_DENIED/);
    await assert.rejects(step('advise', { kind: 'chat' }), /MODEL_SCOPE_DENIED/);
    await step('extract');
    await assert.rejects(step('extract'), /MODEL_SCOPE_DENIED/);
    await assert.rejects(step('advise', { manifest: 'f'.repeat(64) }), /MODEL_SCOPE_DENIED/);
    await step('advise');
    live.terminal(grant, {});
    assert.deepEqual(sent.map(req => [req.model, req.max_completion_tokens ?? req.max_tokens]), [
      maxModel ? ['qwen4-max', 1500] : ['qwen-plus', 600], ['qwen4-max', 1500]
    ]);
    const db = new DatabaseSync(f.ledger, { readOnly: true });
    const rows = db.prepare('SELECT kind,mode,reserved,spent,terminal FROM attempt ORDER BY rowid').all().map(row => ({ ...row }));
    db.close();
    assert.deepEqual(rows, [
      { kind: 'lead', mode: 'extract', reserved: maxModel ? 1170000 : 69600, spent: maxModel ? 3600 : 264, terminal: 'DONE' },
      { kind: 'lead', mode: 'advise', reserved: 1170000, spent: 3600, terminal: 'DONE' }
    ]);
    assert.equal(live.available('owner', auth.preview, 'lead', 'standard'), false);
    f.remove();
    assert.equal(live.canSave(grant), false);
  });
}

test('owner DevTools proof opens ordinary standard, continuation, deep, and both lead entrances through the real loopback interfaces', async t => {
  const sent = [];
  const f = fixture(t, 5, async (url, options) => {
    assert.equal(new URL(url).pathname, '/compatible-mode/v1/chat/completions');
    const request = JSON.parse(options.body);
    assert.ok(Buffer.byteLength(options.body) <= 7000);
    assert.equal(request.enable_search, false);
    assert.equal(request.enable_thinking, false);
    sent.push(request);
    return offlineResponse(request.model === 'qwen-plus' ? 'null' : '本段是离线联调用例。');
  });
  let live = f.open();
  assert.equal(live.previewAccess(preview), null);
  f.write(f.permit);
  const workflow = createWorkflow({ dataset, pack, sharePreferences: false, generate: live.generate, search: () => [] });
  const business = { owner: { rejected: () => ['rejected'], dispatch: () => ({ actor: 'owner' }), hasOpportunity: () => false },
    test: { rejected: () => [], dispatch: () => ({ actor: 'test' }) } };
  const server = createAgentServer({ access: owner, testAccess: tester, business, workflow, ready: true, live,
    previewActor: 'owner', previewAccess: live.previewAccess, allowDeep: true, budget: 12 });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const url = 'http://127.0.0.1:' + server.address().port;
  async function call(route, input = {}, token = preview) {
    const response = await fetch(url + route, { method: 'POST', body: JSON.stringify(input),
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token } });
    return response.json();
  }
  const { session } = await call('/session');
  assert.equal((await call('/business', { session })).result.actor, 'owner');
  assert.equal((await call('/business', { session }, owner)).error, 'SESSION_EXPIRED');
  assert.equal((await call('/health', {}, tester)).modelReady, false);
  assert.equal((await call('/health', {}, owner)).modelReady, false);
  assert.equal((await call('/start', { session, kind: 'chat', sourceId: 'rejected', question: '读一条不可见记录' })).error, 'SOURCE_UNAVAILABLE');
  async function finish(input) {
    const { id, error } = await call('/start', { session, ...input });
    assert.ok(id, error);
    for (let repeat = 0; repeat < 30; repeat++) {
      const state = await call('/poll', { session, id, cursor: 0 });
      if (state.state === 'done') return { ...state, id };
      assert.equal(state.state, 'running', state.error);
      await new Promise(resolve => setTimeout(resolve, 8));
    }
    assert.fail('offline completion timed out');
  }
  const answer = await finish({ kind: 'chat', sourceId: 'first', question: '如何判断建设需求？', settings: { city: '本地偏好' } });
  const follow = await finish({ kind: 'chat', sourceId: 'first', priorId: answer.id, question: '接下来如何沟通？' });
  await finish({ kind: 'chat', sourceId: 'other', mode: 'deep', question: '分析本条公告。' });
  await finish({ kind: 'lead', sourceId: 'other' });
  await finish({ kind: 'lead', sourceId: 'first', priorId: follow.id });
  assert.deepEqual(sent.map(req => req.max_completion_tokens ?? req.max_tokens), [1500, 1500, 4000, 600, 600]);
  assert.deepEqual(JSON.parse(sent[0].messages.at(-1).content).prefs, {});
  assert.deepEqual(sent[1].messages.slice(1, 3).map(message => message.content), ['前一轮问题：如何判断建设需求？', answer.answer]);
  assert.equal(JSON.parse(sent[3].messages.at(-1).content).consultation, undefined);
  assert.equal(JSON.parse(sent[4].messages.at(-1).content).consultation.question, '接下来如何沟通？');
  assert.equal((await call('/start', { session, kind: 'lead', sourceId: 'first' })).error, 'MODEL_NOT_AUTHORIZED');
  live.close();
  live = f.open();
  assert.equal(live.available('owner', hash(preview)), false);
  const db = new DatabaseSync(f.ledger, { readOnly: true });
  assert.deepEqual({ ...db.prepare('SELECT count(*) AS n,sum(spent) AS used FROM attempt WHERE outbound_at IS NOT NULL').get() },
    { n: 5, used: 3 * (18 * 100 + 6 * 300) + 2 * (18 * 8 + 6 * 20) });
  db.close();
  f.expire();
  assert.equal(live.previewAccess(preview), null);
  live.close();
});

test('ordinary permit fails closed on revocation, over-budget starts, ambiguous usage or changed files and keeps the reservation', async t => {
  let calls = 0;
  const f = fixture(t, 5, async () => { calls++; throw new Error('SIMULATED_TIMEOUT'); }, 69600);
  f.write(f.permit);
  let live = f.open();
  const auth = { kind: 'lead', mode: 'standard', jobId: 'one', preview: hash(preview) };
  assert.equal(live.available('owner', auth.preview, 'chat', 'standard'), false);
  assert.throws(() => live.authorize({ ...auth, kind: 'chat' }), /MODEL_SCOPE_DENIED/);
  const first = live.authorize(auth);
  assert.throws(() => live.authorize({ ...auth, jobId: 'two' }), /MODEL_SCOPE_DENIED/);
  const consume = async grant => {
    for await (const _ of live.generate({ ...auth, grant, messages: [], manifest: pack.identity.manifest_sha256,
      signal: new AbortController().signal })) assert.fail('unexpected completion');
  };
  f.remove();
  await assert.rejects(consume(first), /USAGE_NOT_VERIFIED/);
  live.terminal(first, { error: 'USAGE_NOT_VERIFIED' });
  assert.equal(calls, 0);
  f.write({ ...f.permit, maxCalls: 6 });
  assert.equal(live.available('owner', auth.preview), false);
  f.write(f.permit);
  const timedOut = live.authorize({ ...auth, jobId: 'two' });
  await assert.rejects(consume(timedOut), /USAGE_NOT_VERIFIED/);
  live.terminal(timedOut, { error: 'USAGE_NOT_VERIFIED' });
  assert.equal(calls, 1);
  live.close();
  live = f.open();
  assert.equal(live.available('owner', auth.preview), false);
  const db = new DatabaseSync(f.ledger, { readOnly: true });
  assert.deepEqual({ ...db.prepare('SELECT reserved,spent,terminal FROM attempt WHERE outbound_at IS NOT NULL').get() },
    { reserved: 69600, spent: null, terminal: 'USAGE_NOT_VERIFIED' });
  db.close();
  live.close();
});

test('normal allowance uses atomic Beijing day quotas and retains cumulative fees across revocation and restart', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cvm-normal-quota-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, 'dashscope'), 'sk-synthetic-fixture-only', { mode: 0o600 });
  const budget = { digest: owner, historySha256: history.digest, scope: 'visible-history-simbank',
    maxCalls: 200, budgetUnits: 100000000 };
  const permitFile = path.join(directory, 'owner-model-budget.json');
  const write = value => fs.writeFileSync(permitFile, JSON.stringify(value), { mode: 0o600 });
  write(budget);
  let now = Date.parse('2026-12-08T15:59:59Z');
  let active = true, timeout = false, outbound = 0, sequence = 0;
  const args = { config: directory, data: directory, history,
    env: { DEEPBLUE_CVM_EXPERIENCE: 'owner-normal-v1', CREDENTIALS_DIRECTORY: directory }, now: () => now,
    async upstream() {
      outbound++;
      if (timeout) throw new Error('SYNTHETIC_TIMEOUT');
      return offlineResponse('合成测试。');
    } };
  let live = openExperience(args);
  const request = (kind = 'chat', mode = 'standard') => ({ kind, mode, jobId: 'job-' + ++sequence, preview: owner,
    requestId: 'normal-request-' + sequence, identityActive: () => active });
  const midnight = now + 1000;
  assert.deepEqual(live.quota(owner), { standard: 50, deep: 5, resetAt: midnight });
  assert.equal(live.previewAccess(preview), null);

  async function dispatch(input, grant = live.authorize(input)) {
    for await (const _ of live.generate({ ...input, grant, messages: [{ role: 'user', content: 'fixture' }],
      signal: new AbortController().signal, manifest: pack.identity.manifest_sha256,
      reportUsage: value => live.usage(grant, value) })) { /* Drain the synthetic SSE. */ }
    live.terminal(grant, {});
  }
  const cancelled = request();
  const reservation = live.authorize(cancelled);
  assert.equal(live.quota(owner).standard, 49);
  live.terminal(reservation, { error: 'CANCELLED' });
  assert.equal(live.quota(owner).standard, 50);
  assert.throws(() => live.authorize({ ...cancelled, jobId: 'replayed' }), /REPLAY_REJECTED/);

  for (let index = 0; index < 49; index++) await dispatch(request());
  const last = request();
  const lastGrant = live.authorize(last);
  assert.throws(() => live.authorize(request()), /QUOTA_EXCEEDED/);
  assert.equal(live.quota(owner).standard, 0);
  await dispatch(last, lastGrant);
  for (let index = 0; index < 5; index++) await dispatch(request('chat', 'deep'));
  assert.throws(() => live.authorize(request('chat', 'deep')), /QUOTA_EXCEEDED/);
  await dispatch(request('lead'));

  now = midnight;
  assert.deepEqual(live.quota(owner), { standard: 50, deep: 5, resetAt: midnight + 86400000 });
  assert.throws(() => live.authorize({ ...last, jobId: 'next-day-replayed' }), /REPLAY_REJECTED/);
  const revoked = request();
  const revokedGrant = live.authorize(revoked);
  active = false;
  await assert.rejects(dispatch(revoked, revokedGrant), /USAGE_NOT_VERIFIED/);
  live.terminal(revokedGrant, { error: 'MOBILE_AUTH_REQUIRED' });
  assert.equal(live.quota(owner).standard, 50);
  active = true;
  timeout = true;
  const uncertain = request();
  const uncertainGrant = live.authorize(uncertain);
  await assert.rejects(dispatch(uncertain, uncertainGrant), /USAGE_NOT_VERIFIED/);
  live.terminal(uncertainGrant, { error: 'USAGE_NOT_VERIFIED' });
  live.close();
  live = openExperience(args);
  assert.equal(live.quota(owner).standard, 49);
  write({ ...budget, maxCalls: outbound });
  assert.throws(() => live.authorize(request('lead')), /MODEL_BUDGET_EXHAUSTED/);
  const db = new DatabaseSync(path.join(directory, 'owner-experience.sqlite'), { readOnly: true });
  assert.deepEqual({ ...db.prepare('SELECT count(*) AS n,sum(COALESCE(spent,reserved)) AS charged FROM attempt WHERE outbound_at IS NOT NULL').get() },
    { n: 57, charged: 55 * (18 * 100 + 6 * 300) + 18 * 8 + 6 * 20 + 1170000 });
  db.close();
  fs.unlinkSync(permitFile);
  assert.throws(() => live.authorize(request()), /MODEL_SCOPE_DENIED/);
  live.close();
});

test('isolated test identity can spend one precisely scoped lead request through the normal workflow and ledger', async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'cvm-single-lead-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const config = path.join(folder, 'config'), data = path.join(folder, 'business');
  for (const dir of [config, data, path.join(folder, 'verification')]) fs.mkdirSync(dir);
  const write = (file, value) => fs.writeFileSync(path.join(config, file), JSON.stringify(value), { mode: 0o600 });
  fs.writeFileSync(path.join(config, 'dashscope'), 'sk-synthetic-fixture-only', { mode: 0o600 });
  write('owner-model-budget.json', { digest: owner, historySha256: history.digest, scope: 'visible-history-simbank',
    maxCalls: 200, budgetUnits: 100000000 });
  const sourceId = 'a'.repeat(32), other = 'b'.repeat(32);
  const messages = [{ role: 'user', content: '隔离测试' }];
  let providerCalls = 0;
  const live = openExperience({ config, data, history,
    env: { DEEPBLUE_CVM_EXPERIENCE: 'owner-normal-v1', CREDENTIALS_DIRECTORY: config },
    async upstream() { providerCalls++; return offlineResponse('null'); } });
  t.after(() => live.close());
  const store = { rejected: () => [], hasOpportunity: () => false };
  const server = createAgentServer({ access: owner, testAccess: tester, live, ready: true,
    business: { owner: store, test: store }, mobile: {},
    workflow: { byId: new Map([[sourceId, {}], [other, {}]]), async run(input) {
      for await (const chunk of live.generate({ ...input, messages, manifest: pack.identity.manifest_sha256 })) {
        assert.equal(chunk, 'null');
      }
      return { lead: null, sources: [] };
    } } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const call = async (route, body = {}, key = tester) => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + route, { method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return response.json();
  };
  const { session } = await call('/session');
  const input = { session, kind: 'lead', sourceId };
  assert.equal((await call('/start', input)).error, 'MODEL_NOT_AUTHORIZED');
  write('isolated-lead-check.json', { sessionSha256: hash(session), sourceId, requestSha256: hash(leadRequestBody(messages)),
    expiresAt: Date.now() + 60000 });
  assert.equal((await call('/start', { ...input, sourceId: other })).error, 'MODEL_SCOPE_DENIED');
  const { id } = await call('/start', input);
  assert.ok(id);
  let end;
  for (let i = 0; i < 50; i++) {
    end = await call('/poll', { id, session, cursor: 0 });
    if (end.state !== 'running') break;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(end.state, 'done');
  assert.equal(providerCalls, 1);
  assert.equal((await call('/start', input)).error, 'REPLAY_REJECTED');
  const audit = fs.readdirSync(path.join(folder, 'verification'));
  assert.equal(audit.length, 1);
  assert.equal(fs.readFileSync(path.join(folder, 'verification', audit[0], 'REQUEST.json'), 'utf8'), leadRequestBody(messages));
  assert.equal(live.quota(owner).standard, 50);
});

test('normal dual lead shares cumulative authority without a deadline and preserves question quota', async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'dual-lead-authority-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const write=(name,value)=>fs.writeFileSync(path.join(directory,name),JSON.stringify(value),{mode:0o600});
  const permit={digest:owner,historySha256:history.digest,scope:'visible-history-simbank',maxCalls:20,budgetUnits:10000000};
  write('owner-model-budget.json',permit);
  fs.writeFileSync(path.join(directory,'dashscope'),'sk-synthetic-fixture-only',{mode:0o600});
  const models=[];
  const live=openExperience({history,config:directory,data:directory,
    env:{DEEPBLUE_CVM_EXPERIENCE:'owner-normal-v1',CREDENTIALS_DIRECTORY:directory},async upstream(_url,{body}){
      models.push(JSON.parse(body).model);return offlineResponse('null');
    }});
  t.after(live.close);
  const info={kind:'lead',mode:'standard',jobId:'lead-job-original',requestId:'lead-request-original',preview:owner,identityActive:()=>true};
  const original=live.authorize(info);
  assert.equal(original.leadPipeline,false);
  live.terminal(original,{error:'CANCELLED'});
  write('owner-model-budget.json',{...permit,scope:'visible-history-simbank-lead-max-pipeline'});
  assert.equal(live.available('owner',owner,'chat','deep'),true);
  const input={...info,jobId:'lead-job-new',requestId:'lead-request-new'};
  const grant=live.authorize(input);
  assert.equal(grant.maxLeadExtraction,true);
  assert.equal(live.quota(owner).standard,50);
  for(const stage of ['extract','advise']) for await(const chunk of live.generate({...input,stage,grant,
    messages:[{role:'user',content:'合成商机'}],manifest:pack.identity.manifest_sha256,signal:AbortSignal.timeout(4000),
    reportUsage:value=>live.usage(grant,{...value,stage})})) assert.equal(chunk,'null');
  live.terminal(grant,{});
  assert.deepEqual(models,['qwen4-max','qwen4-max']);
  assert.equal(live.quota(owner).standard,50);
  assert.throws(()=>live.authorize({...input,jobId:'replay'}),/REPLAY_REJECTED/);
  assert.equal(live.canSave(grant),true);
  write('owner-model-budget.json',{...permit,scope:'visible-history-simbank-lead-max-pipeline',maxCalls:3});
  assert.throws(()=>live.authorize({...input,requestId:'lead-request-other',jobId:'another'}),/MODEL_BUDGET_EXHAUSTED/);
  fs.unlinkSync(path.join(directory,'owner-model-budget.json'));
  assert.equal(live.canSave(grant),false);
});
