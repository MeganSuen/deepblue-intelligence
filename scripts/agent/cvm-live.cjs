'use strict';

const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const { BlockList, isIPv4 } = require('node:net');
const { Transform, Readable } = require('node:stream');
const { DatabaseSync } = require('node:sqlite');
const { isDeepStrictEqual: equal } = require('node:util');
const { digestPattern, hash, parse, readBounded, requireCondition: check } = require('../simbank/release.cjs');
const { deploymentConfig } = require('./cvm-config.cjs');
const { standardAcceptanceProvider, scopedLeadProvider } = require('./provider.cjs');
const { chatRules, deepRules } = require('./answer.cjs');

const batchCap = 2500000; // Units of 0.0000001 CNY.
const clip = (value, size) => value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, size);
const meaningful = new Set(['ANSWER_EVIDENCE_INVALID', 'INVALID_LEAD_EVIDENCE', 'EMPTY_MODEL_RESPONSE',
  'OUTPUT_TRUNCATED', 'DUPLICATE_OPPORTUNITY']);
const signalFor = item => [...new Set((item.reviewedSignals ?? []).map(proof => proof.key))];
const prices = kind => kind === 'lead' ? { inputPrice: 8, outputPrice: 20 } : { inputPrice: 100, outputPrice: 300 };
const approvedScope = candidates => new Map(candidates.map(item => [item.intel.id, {
  fields: item.intel.fields, references: item.references, signals: signalFor(item), reviewedSignals: item.reviewedSignals,
  allowLeadPrior: item.case === 'Q2'
}]));

const reservedAddresses = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]
]) reservedAddresses.addSubnet(network, prefix);

function modelConnection(env = process.env, offlineRequest) {
  if (typeof offlineRequest === 'function') {
    return { host: 'llm-fixture.cn-beijing.maas.aliyuncs.com', request: offlineRequest };
  }
  const host = env.DEEPBLUE_MODEL_HOST;
  const ip = env.DEEPBLUE_MODEL_IPV4;
  check(typeof host === 'string' && host === host.trim() && /^(?:llm|ws)-[a-z0-9]{1,59}\.cn-beijing\.maas\.aliyuncs\.com$/.test(host) &&
    typeof ip === 'string' && isIPv4(ip) && !reservedAddresses.check(ip), 'MODEL_SCOPE_DENIED');
  return { host, request: (endpoint, options, archive) => pinnedHttps(host, ip, endpoint, options, archive) };
}

function pinnedHttps(host, ip, endpoint, options = {}, archive) {
  const url = new URL(endpoint);
  check(url.origin === 'https://' + host && !url.username && !url.password &&
    ((options.method === 'POST' && url.pathname === '/compatible-mode/v1/chat/completions' && !url.search) ||
    (options.method === 'GET' && url.pathname === '/compatible-mode/v1/models' && !url.search)), 'MODEL_SCOPE_DENIED');
  return new Promise((resolve, reject) => {
    const request = https.request(url, { method: options.method, headers: options.headers, signal: options.signal,
      agent: false, family: 4, rejectUnauthorized: true, servername: host,
      lookup(_name, opts, callback) {
        if (opts.all) callback(null, [{ address: ip, family: 4 }]);
        else callback(null, ip, 4);
      } }, response => {
      try {
        check(response.socket.authorized && response.socket.remoteAddress === ip, 'MODEL_TLS_UNVERIFIED');
        const status = response.statusCode;
        if (archive) archive(response);
        if (status >= 300 && status < 400) {
          response.destroy();
          reject(new Error('MODEL_REDIRECT_DENIED'));
        } else {
          resolve(new Response(Readable.toWeb(response), { status }));
        }
      } catch (error) { response.destroy(); reject(error); }
    });
    request.on('error', reject);
    request.end(options.body);
  });
}

function getSteps(plan, manifest) {
  check(equal(plan.cases.map(item => item.case), ['Q2', 'IPO']) && plan.steps.length === 4 &&
    plan.inputBytes === 7000 && plan.inputTokens === 7200 && plan.budgetCny === 0.25 &&
    plan.priorQuestionUtf16 === 200 && plan.priorAnswerUtf16 === 450 && plan.simBankManifest === manifest,
  'MODEL_SCOPE_DENIED');
  const steps = plan.steps.map((step, index) => {
    const lead = step.kind === 'lead';
    const item = plan.cases.find(item => item.case === step.case);
    const { inputPrice, outputPrice } = prices(step.kind);
    const reserve = 7200 * inputPrice + step.output * outputPrice;
    check(item && step.n === index + 1 && step.kind === (index < 2 ? 'chat' : 'lead') &&
      step.case === (index === 3 ? 'IPO' : 'Q2') && step.mode === 'standard' &&
      step.prior === [undefined, 1, 2, undefined][index] && step.model === (lead ? 'qwen-plus' : 'qwen4-max') &&
      step.output === (lead ? 600 : 1500) && Math.round(step.reserveCny * 10000000) === reserve &&
      (lead ? step.question === '' : typeof step.question === 'string' && step.question.length > 0), 'MODEL_SCOPE_DENIED');
    return { ...step, item, inputPrice, outputPrice, reserve };
  });
  check(steps.reduce((sum, step) => sum + step.reserve, 0) <= batchCap, 'MODEL_SCOPE_DENIED');
  return steps;
}

function acceptanceConfig(env = process.env) {
  const { DEEPBLUE_ACCEPTANCE_BATCH_ID: batchId, DEEPBLUE_ACCEPTANCE_PLAN_SHA256: candidateDigest,
    DEEPBLUE_ACCEPTANCE_HISTORY_SHA256: historyDigest, DEEPBLUE_ACCEPTANCE_SIMBANK_SHA256: manifest } = env;
  check(typeof batchId === 'string' && batchId === batchId.trim() && /^[a-z0-9][a-z0-9-]{0,39}$/.test(batchId) &&
    [candidateDigest, historyDigest, manifest].every(value => value?.length === 64 && digestPattern.test(value)), 'MODEL_SCOPE_DENIED');
  const { config, dataPath } = deploymentConfig(env);
  return { batchId, config, home: path.join(dataPath, 'verification', batchId), candidateDigest, historyDigest, manifest };
}

function readPlan({ config, batchId, candidateDigest } = acceptanceConfig()) {
  const file = readBounded(path.join(config, batchId + '-scope.json'), 32000);
  check(hash(file) === candidateDigest, 'MODEL_SCOPE_DENIED');
  return parse(file);
}

function verifyBody(step, grant, body) {
  check(Buffer.byteLength(body) <= 7000, 'INPUT_BUDGET_EXCEEDED');
  const request = JSON.parse(body);
  const lead = step.kind === 'lead';
  check(request.model === step.model && request.stream === true && request.enable_search === false &&
    request.enable_thinking === false && request.stream_options?.include_usage === true &&
    (lead ? request.max_tokens === step.output : request.max_completion_tokens === step.output && request.preserve_thinking === false),
    'MODEL_SCOPE_DENIED');
  const messages = request.messages;
  const previous = grant.prior;
  check(equal(messages.map(message => message.role), !lead && previous ? ['system', 'user', 'assistant', 'user'] : ['system', 'user']),
    'MODEL_SCOPE_DENIED');
  if (!lead) {
    check(messages[0].content === (step.mode === 'deep' ? deepRules : chatRules), 'MODEL_SCOPE_DENIED');
    if (previous) check(messages[1].content === '前一轮问题：' + clip(previous.question, 200) &&
      messages[2].content === clip(previous.answer, 450), 'MODEL_SCOPE_DENIED');
  }
  const expected = {
    kind: step.kind, query: lead ? step.item.intel.fields.title : step.question, prefs: {},
    allowedSignals: lead ? grant.signals : [], intel: [step.item.intel],
    knowledge: step.item.references.map(({ id, title, text, product }) => ({
      id, title, text, ...(!lead && product ? { product } : {})
    }))
  };
  if (lead && previous) expected.consultation = {
    question: clip(previous.question, 200), answer: clip(previous.answer, 450),
    use: '仅用于明确待核方向。线索事实和经营信号必须由所引用的原情报逐字支持。'
  };
  check(equal(JSON.parse(messages.at(-1).content), expected), 'MODEL_SCOPE_DENIED');
  return request;
}

function openLive(history, pack, env = process.env) {
  if (!env.DEEPBLUE_CVM_LIVE || env.DEEPBLUE_CVM_LIVE !== env.DEEPBLUE_ACCEPTANCE_BATCH_ID) return null;
  const settings = acceptanceConfig(env);
  const { batchId, config, home, candidateDigest, historyDigest, manifest } = settings;
  check(history.digest === historyDigest && pack.identity.manifest_sha256 === manifest, 'MODEL_SCOPE_DENIED');
  const plan = readPlan(settings);
  const candidates = plan.cases;
  const steps = getSteps(plan, manifest);
  const { host, request: requestUpstream } = modelConnection(env);
  const key = readBounded(path.join(env.CREDENTIALS_DIRECTORY, 'dashscope'), 256).toString('utf8').trim();
  check(/^sk-[a-z0-9_-]{12,}$/i.test(key) && !key.startsWith('sk-sp-'), 'MODEL_SCOPE_DENIED');
  const db = new DatabaseSync(path.join(home, 'ledger.sqlite'));
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS attempt (
      step INTEGER PRIMARY KEY, state TEXT NOT NULL, job TEXT NOT NULL, session TEXT NOT NULL,
      started TEXT NOT NULL, reserved INTEGER NOT NULL, outbound INTEGER NOT NULL DEFAULT 0,
      input_tokens INTEGER, output_tokens INTEGER, spent INTEGER, error TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS stop (reason TEXT NOT NULL) STRICT;
  `);
  const row = n => db.prepare('SELECT * FROM attempt WHERE step=?').get(n);
  const stop = reason => db.prepare('INSERT INTO stop SELECT ? WHERE NOT EXISTS (SELECT 1 FROM stop)').run(reason);
  if (db.prepare("SELECT count(*) AS n FROM attempt WHERE state IN ('accepted','outbound')").get().n) stop('UNRESOLVED_PREVIOUS_ATTEMPT');
  let metadata = false;
  const grants = new WeakSet();
  const dossiers = new Map();
  const scope = approvedScope(candidates);
  for (const item of candidates) {
    const selected = history.data.dataset.intel.find(value => value._id === item.intel.id);
    check(selected?.publishDate === item.intel.date && Object.entries(item.intel.fields).every(([k, v]) =>
      typeof selected[k] === 'string' && selected[k].includes(v)), 'MODEL_SCOPE_DENIED');
  }
  const clientOutcomeFile = path.join(config, batchId + '-displayed.json');
  function displayed(n) {
    if (row(n)?.state !== 'delivered' || !fs.existsSync(clientOutcomeFile)) return false;
    const outcome = parse(readBounded(clientOutcomeFile, 768));
    check(outcome.digest === candidateDigest && (equal(outcome.steps, [1]) || equal(outcome.steps, [1, 2])) &&
      outcome.steps.every(step => row(step)?.outbound === 1 && row(step)?.state === 'delivered'), 'MODEL_SCOPE_DENIED');
    return outcome.steps.includes(n);
  }
  const next = () => steps.find(step => !row(step.n) && (!step.prior || displayed(step.prior)));
  const output = (n, filename, value) => fs.writeFileSync(path.join(home, 'step-' + n, filename),
    typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  function armed() {
    try {
      const arm = parse(readBounded(path.join(config, batchId + '-arm.json'), 512));
      const expiry = arm.expiresAt;
      return metadata && arm.digest === candidateDigest && Number.isSafeInteger(expiry) && expiry > Date.now() &&
        expiry - Date.now() <= 60 * 60 * 1000 && !db.prepare('SELECT 1 FROM stop').get();
    } catch { return false; }
  }
  function authorize(details) {
    const step = next();
    check(armed() && step && !db.prepare("SELECT 1 FROM attempt WHERE state IN ('accepted','outbound')").get(), 'MODEL_SCOPE_DENIED');
    const { kind, sourceId, question, prior, mode, leadId, jobId, sessionId } = details;
    check(!leadId && step.kind === kind && step.item.intel.id === sourceId && step.question === question &&
      step.mode === mode && Boolean(prior) === Boolean(step.prior), 'MODEL_SCOPE_DENIED');
    if (step.prior) {
      const previous = row(step.prior);
      check(previous.job === hash(prior.id) && previous.session === hash(sessionId), 'MODEL_SCOPE_DENIED');
    }
    const grant = { step, prior: prior ? { question: prior.question, answer: prior.result.answer } : null,
      signals: signalFor(step.item) };
    fs.mkdirSync(path.join(home, 'step-' + step.n), { mode: 0o700 });
    db.prepare("INSERT INTO attempt(step,state,job,session,started,reserved) VALUES (?,'accepted',?,?,?,?)")
      .run(step.n, hash(jobId), hash(sessionId), new Date().toISOString(), step.reserve);
    grants.add(grant);
    return grant;
  }
  async function* generate(input) {
    const grant = input.grant;
    check(grants.has(grant) && input.manifest === manifest && armed(), 'MODEL_SCOPE_DENIED');
    const step = grant.step;
    const request = async (url, options) => {
      const payload = verifyBody(step, grant, options.body);
      check(armed() && row(step.n)?.state === 'accepted', 'MODEL_SCOPE_DENIED');
      const reserved = db.prepare('SELECT COALESCE(sum(reserved),0) AS total FROM attempt WHERE outbound=1').get().total;
      check(reserved + step.reserve <= batchCap, 'MODEL_SCOPE_DENIED');
      // Commit the reservation before HTTPS can send any bytes.
      output(step.n, 'REQUEST.json', options.body);
      db.prepare("UPDATE attempt SET outbound=1,state='outbound' WHERE step=?").run(step.n);
      const response = await requestUpstream(url, options, incoming => {
        output(step.n, 'UPSTREAM.json', { status: incoming.statusCode, tlsAuthorized: true,
          model: payload.model, requestSha256: hash(options.body), requestBytes: Buffer.byteLength(options.body),
          ...(typeof incoming.headers['x-request-id'] === 'string' ? { requestId: incoming.headers['x-request-id'] } : {}) });
      });
      if (!response.body) return response;
      const fd = fs.openSync(path.join(home, 'step-' + step.n, 'MODEL.sse'), 'wx', 0o600);
      let size = 0;
      const capture = new Transform({ transform(chunk, _, done) {
        try {
          size += chunk.length;
          check(size <= 800000, 'OUTPUT_BUDGET_EXCEEDED');
          fs.writeSync(fd, chunk);
          done(null, chunk);
        } catch (error) { done(error); }
      } });
      const stream = Readable.fromWeb(response.body);
      stream.on('error', error => capture.destroy(error));
      capture.once('close', () => { stream.destroy(); fs.closeSync(fd); });
      stream.pipe(capture);
      return new Response(Readable.toWeb(capture), { status: response.status });
    };
    const provider = step.kind === 'chat' ? standardAcceptanceProvider({ key, host, request })
      : scopedLeadProvider({ key, host, request });
    yield* provider(input);
  }
  function usage(grant, { inputTokens, outputTokens }) {
    if (!grants.has(grant)) return;
    const { step } = grant;
    if (inputTokens > 7200 || outputTokens > step.output) { stop('USAGE_BUDGET_EXCEEDED'); return; }
    db.prepare('UPDATE attempt SET input_tokens=?, output_tokens=?, spent=? WHERE step=? AND outbound=1')
      .run(inputTokens, outputTokens, step.inputPrice * inputTokens + step.outputPrice * outputTokens, step.n);
  }
  function terminal(grant, value) {
    if (!grants.has(grant)) return;
    const n = grant.step.n;
    if (['delivered', 'failed'].includes(row(n)?.state)) return;
    try {
      output(n, 'DELIVERY.json', value);
      const entry = row(n);
      const error = value.error ?? (!entry.outbound || entry.spent === null ? 'USAGE_NOT_VERIFIED' : null);
      if (error && (!entry.outbound || entry.spent === null || !meaningful.has(error))) {
        stop(error);
        if (entry.outbound) db.prepare('UPDATE attempt SET spent=NULL WHERE step=?').run(n);
      }
      db.prepare('UPDATE attempt SET state=?,error=? WHERE step=?').run(error ? 'failed' : 'delivered', error, n);
      if (!value.error && error) throw new Error(error);
    } catch (error) {
      stop('DELIVERY_EVIDENCE_FAILED');
      if (!value.error) throw error;
    }
  }
  async function preflight() {
    const endpoint = 'https://' + host + '/compatible-mode/v1/models';
    let anonymous, authenticated, models = [];
    try {
      const first = await requestUpstream(endpoint, { method: 'GET', signal: AbortSignal.timeout(7000) });
      anonymous = first.status;
      await first.body.cancel();
      const result = await requestUpstream(endpoint, { method: 'GET', headers: { Authorization: 'Bearer ' + key },
        signal: AbortSignal.timeout(7000) });
      authenticated = result.status;
      const data = await result.json();
      models = (data.data || []).filter(row => ['qwen4-max', 'qwen-plus'].includes(row.id)).map(row => row.id).sort();
      metadata = [401, 403].includes(anonymous) && authenticated === 200 && equal(models, ['qwen-plus', 'qwen4-max']);
    } catch {}
    const evidence = { anonymous, authenticated, models, tls: metadata, metadata, outboundInference: 0 };
    fs.writeFileSync(path.join(home, 'PREFLIGHT.json'), JSON.stringify(evidence, null, 2) + '\n', { mode: 0o600 });
    if (!metadata) stop('UPSTREAM_METADATA_FAILED');
  }
  return { home, scope, generate, preflight, authorize, usage, terminal,
    available: (actor, preview) => actor === 'test' && preview && armed() && Boolean(next()),
    confirmed(grant, lead) {
      if (grants.has(grant)) output(grant.step.n, 'CONFIRMED.json', { id: lead._id, sourceId: lead.sourceIntelId });
    }
  };
}

module.exports = { openLive, acceptanceConfig, readPlan, getSteps, verifyBody, signalFor, approvedScope, modelConnection, prices };
