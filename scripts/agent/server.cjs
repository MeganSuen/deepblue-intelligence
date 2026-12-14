'use strict';

const { createServer } = require('node:http');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const { parseArgs } = require('node:util');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { discover, paths } = require('../simbank/release.cjs');
const { historicalSnapshot } = require('../simbank/adapter.cjs');
const { writeAgentAccess } = require('../history/marketing-module.cjs');
const { createWorkflow } = require('./workflow.cjs');
const { openDictionaries } = require('../dictionaries/archive.cjs');
const { createHistoricalReview } = require('../dictionaries/historical.cjs');
const { configuredProvider } = require('./provider.cjs');
const { loadAcceptance } = require('./acceptance.cjs');

const PORT = 17841;
const sessionLimit = 8;
const conversationIdleMs = 60 * 60 * 1000;
const emptyIdleMs = 2 * 60 * 1000;
const receiptRetentionMs = 2 * 60 * 1000;
const sessionKeyPattern = /^[a-z0-9-]{16,80}$/;
const sessionContexts = new Set(['standard', 'deep', 'operator']);
const root = path.resolve(__dirname, '../..');
const token = () => randomBytes(32).toString('hex');
const tokenFormat = /^[a-f0-9]{64}$/;
const forbiddenFields = /^(?:file|path|identity|operator|admin|roleOverride|credentials|dataset)$/i;
const mobileRoutes = new Set(['/login', '/session', '/business', '/probe', '/sync', '/start', '/poll', '/cancel', '/confirm']);
const mobileBusiness = new Set(['bootstrap', 'bootstrapPaged', 'events', 'intelPage', 'intelDetail', 'intelCopy',
  'listFavorites', 'listReading', 'browsingStats', 'getStats', 'saveSettings', 'completeWelcome', 'toggleFavorite', 'selectBriefDate', 'operationalRevision',
  'editLead', 'adoptLead', 'ignoreLead', 'saveTodo', 'completeTodo', 'deleteTodo', 'reviewList', 'reviewDetail', 'submitReview',
  'excludeTheme', 'getMonitorData', 'briefDemote', 'briefRecompute', 'leadReceipt']);
const reviewOperations = new Set(['reviewList', 'reviewDetail', 'submitReview', 'briefDemote', 'briefRecompute', 'excludeTheme', 'getMonitorData']);
const fail = code => { throw new Error(code); };
const knownErrors = new Set(['SOURCE_UNAVAILABLE','EVIDENCE_UNAVAILABLE','MODEL_NOT_AUTHORIZED','INVALID_LEAD_EVIDENCE',
  'QUESTION_NOT_ALLOWED','OUTPUT_BUDGET_EXCEEDED','MODEL_UPSTREAM_ERROR','STREAM_INTERRUPTED','INPUT_BUDGET_EXCEEDED',
  'EMPTY_MODEL_RESPONSE','OUTPUT_TRUNCATED','STREAM_INCOMPLETE','ANSWER_EVIDENCE_INVALID','USAGE_NOT_VERIFIED','MODEL_SCOPE_DENIED','RESPONSE_NOT_ALLOWED','DUPLICATE_OPPORTUNITY','REVIEW_OUT_OF_SYNC','CANCELLED','DEADLINE_EXCEEDED','BUSINESS_STORAGE_FAILED']);

function json(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(payload));
}

async function body(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 48000) fail('INPUT_TOO_LARGE');
    chunks.push(chunk);
  }
  const value = JSON.parse(Buffer.concat(chunks));
  if (!value || Object.getPrototypeOf(value) !== Object.prototype || Object.keys(value).some(key => forbiddenFields.test(key))) {
    fail('INVALID_REQUEST');
  }
  return value;
}

function sameEvent(scope) {
  return JSON.stringify(['subject', 'project', 'transaction', 'purpose'].map(key =>
    String(scope?.[key] || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu, '')));
}

function createAgentServer({ access, workflow, existing = [], ready, authorize, recordUsage, budget = 5, timeoutMs = 40000,
  historicalReplay = false, checkKnowledge, business, testAccess, previewAccess, previewActor = 'test',
  allowDeep = false, deepTimeoutMs = 70000, live, mobile, now = Date.now }) {
  if (!tokenFormat.test(access)) fail('INVALID_LOCAL_ACCESS');
  if (business && (!tokenFormat.test(testAccess) || access === testAccess)) fail('INVALID_LOCAL_ACCESS');
  const sessions = new Map();
  const needsReceipt = (job, time) => job.finishedAt !== undefined &&
    time < job.finishedAt + receiptRetentionMs && (job.kind === 'lead' || !job.polled || job.retainOnRelease);
  function reclaim(time) {
    for (const [id, session] of sessions) {
      const jobs = [...session.jobs.values()];
      if (jobs.some(job => job.state === 'running' || needsReceipt(job, time))) continue;
      const idle = jobs.length || session.reviewOpen ? conversationIdleMs : emptyIdleMs;
      if (session.released || time >= session.lastActive + idle) sessions.delete(id);
    }
  }
  const cleanup = setInterval(() => reclaim(now()), 30000);
  cleanup.unref();
  let remaining = budget;
  let knowledgeProbe;
  const modelReady = (actor, preview, kind, mode) => Boolean(ready && remaining > 0 && (!live || live.available(actor, preview, kind, mode)));
  const controllerError = (job, reason) => {
    if (job.state === 'running') {
      if (authorize && ['CANCELLED', 'DEADLINE_EXCEEDED', 'REVIEW_OUT_OF_SYNC'].includes(reason)) remaining = 0;
      job.controller.abort();
      live?.terminal(job.grant, { error: reason });
    }
    job.state = 'error';
    job.finishedAt = now();
    job.error = reason;
    job.chunks = [];
    delete job.result;
  };
  function applyReview(session, review) {
    if (!Number.isInteger(review?.revision) || !Array.isArray(review.rejected) ||
        review.rejected.length !== review.revision || new Set(review.rejected).size !== review.revision ||
        review.revision > workflow.byId.size || review.revision < session.revision ||
        !review.rejected.every(id => workflow.byId.has(id))) fail('REVIEW_OUT_OF_SYNC');
    if (![...session.rejected].every(id => review.rejected.includes(id))) fail('REVIEW_OUT_OF_SYNC');
    if (review.revision === session.revision) return;
    session.rejected = new Set(review.rejected);
    session.revision = review.revision;
    for (const job of session.jobs.values()) {
      if (job.revision < session.revision && !job.confirmed) controllerError(job, 'REVIEW_OUT_OF_SYNC');
    }
  }

  function duplicate(session, sourceId, scope, leadId) {
    return business?.[session.actor].hasOpportunity(sourceId, leadId) || [...existing, ...session.saved.values()].some(item =>
      item.sourceIntelId === sourceId || (scope && item.scope && sameEvent(item.scope) === sameEvent(scope)));
  }

  function start(session, input, preview, isolatedLead) {
    const { kind, sourceId = '', question = '', priorId, settings, mode = 'standard', leadId, requestId, replyToPrior } = input;
    if (!ready || (live?.normal ? !preview : live && !live.available(session.actor, preview, kind, mode))) fail('MODEL_NOT_AUTHORIZED');
    if (isolatedLead && (kind !== 'lead' || sourceId !== isolatedLead.sourceId || question || priorId || leadId)) {
      fail('MODEL_SCOPE_DENIED');
    }
    if (!['standard', 'deep'].includes(mode) || session.context === 'operator' ||
        (kind === 'chat' && session.context && session.context !== mode) ||
        (mode === 'deep' && (!allowDeep || kind !== 'chat')) ||
        (historicalReplay && (kind !== 'chat' || priorId || leadId || mode !== 'standard'))) fail('MODEL_SCOPE_DENIED');
    if (!['chat', 'lead'].includes(kind) || typeof sourceId !== 'string' || typeof question !== 'string' ||
        (kind === 'chat' && (!question.trim() || question.length > 550)) || (kind === 'lead' && !sourceId)) fail('INVALID_REQUEST');
    if (sourceId && (!workflow.byId.has(sourceId) || session.rejected.has(sourceId))) fail('SOURCE_UNAVAILABLE');
    if ([...session.jobs.values()].some(job => job.state === 'running')) fail('REQUEST_IN_PROGRESS');
    const prior = priorId && session.jobs.get(priorId);
    if (priorId && (!prior || prior.kind !== 'chat' || prior.state !== 'done' || prior.revision !== session.revision)) fail('CONTEXT_EXPIRED');
    if (prior && kind === 'lead' && (prior.sourceId ? prior.sourceId !== sourceId
      : !prior.result.sources?.some(item => item.type === 'intel' && item.id === sourceId))) fail('CONTEXT_EXPIRED');
    let quotedLead;
    if (leadId !== undefined) {
      if (kind !== 'chat' || priorId || !business || typeof leadId !== 'string') fail('MODEL_SCOPE_DENIED');
      quotedLead = business[session.actor].quote(leadId);
      if (!quotedLead || quotedLead.sourceIntelId !== sourceId) fail('SOURCE_UNAVAILABLE');
    }
    if (kind === 'lead' && duplicate(session, sourceId)) fail('DUPLICATE_OPPORTUNITY');
    if ((!live?.normal && session.jobs.size >= budget) || remaining <= 0) fail('REQUEST_BUDGET_EXHAUSTED');
    const oldest = live?.normal && session.jobs.size >= budget &&
      [...session.jobs.values()].find(job => job.id !== priorId && !needsReceipt(job, now()));
    if (live?.normal && session.jobs.size >= budget && !oldest) fail('REQUEST_BUDGET_EXHAUSTED');
    const id = token();
    const details = { kind, sourceId, question, prior, mode, leadId, jobId: id, sessionId: session.id, attempt: budget - remaining,
      preview, requestId: isolatedLead?.requestId ?? requestId, isolatedLead,
      identityActive: live?.normal && (isolatedLead
        ? () => live.verification(session.id)?.fingerprint === isolatedLead.fingerprint
        : () => mobile.modelSubject(session.preview) === preview) };
    authorize?.(details);
    const grant = live?.authorize(details);
    if (!live?.managesBudget) remaining--;
    if (oldest) session.jobs.delete(oldest.id);
    const job = { id, kind, sourceId, requestId, question, grant, controller: new AbortController(), revision: session.revision, state: 'running', chunks: [] };
    session.jobs.set(id, job);
    const timer = setTimeout(() => { if (job.state === 'running') controllerError(job, 'DEADLINE_EXCEEDED'); },
      mode === 'deep' ? deepTimeoutMs : grant?.leadPipeline ? 2 * timeoutMs : timeoutMs);
    timer.unref();
    setImmediate(async () => {
      try {
        if (grant?.leadPipeline && (!workflow.autoSaveLead || !business?.[session.actor])) fail('BUSINESS_STORAGE_FAILED');
        const result = await workflow.run({ kind, sourceId, question, settings, mode, quotedLead, grant,
          replyToPrior: replyToPrior === true,
          prior: prior && { question: prior.question, answer: prior.result.answer,
            ...(kind === 'chat' && prior.result.chatContext ? { chatContext: prior.result.chatContext } : {}) },
          rejected: new Set(session.rejected), signal: job.controller.signal,
          reportUsage: usage => { live?.usage(grant, usage); recordUsage?.({ kind, ...usage }); },
          emit: text => {
            if (job.state !== 'running') return;
            if (job.chunks.length >= 650) fail('OUTPUT_BUDGET_EXCEEDED');
            job.chunks.push(text);
          } });
        if (job.state !== 'running') return;
        if (result.lead && duplicate(session, sourceId, result.lead.scope, result.lead._id)) fail('DUPLICATE_OPPORTUNITY');
        if (job.revision !== session.revision) fail('REVIEW_OUT_OF_SYNC');
        const store = workflow.autoSaveLead && result.lead && business?.[session.actor];
        if (store && live?.canSave && !live.canSave(grant)) fail('MODEL_SCOPE_DENIED');
        live?.terminal(grant, { result, previewChunks: job.chunks.length });
        if (store) {
          store.confirmLead(result.lead, session.mobile ? requestId : undefined, result.snapshotDigest);
          session.saved.set(result.lead._id, result.lead);
          job.confirmed = true;
          job.leadSaved = true;
        }
        job.result = result;
        if (result.chatContext?.sourceId) job.sourceId = result.chatContext.sourceId;
        job.state = 'done';
        job.finishedAt = now();
      } catch (error) {
        if (error.message === 'USAGE_NOT_VERIFIED' && !live?.managesBudget) remaining = 0;
        if (job.state === 'running') controllerError(job, knownErrors.has(error.message) ? error.message : 'WORKFLOW_FAILED');
      } finally {
        clearTimeout(timer);
      }
    });
    return historicalReplay ? { id, historicalReplay: true } : { id, ...(grant?.leadPipeline && { leadPipeline: true }) };
  }

  const server = createServer({ requestTimeout: 6000, headersTimeout: 5000, maxHeaderSize: 4096 }, async (req, res) => {
    try {
      const address = req.headers.host || '';
      const authorization = req.headers.authorization || '';
      const supplied = authorization.replace(/^Bearer /, '');
      const isMobile = req.url.startsWith('/mobile/');
      const route = isMobile ? req.url.slice('/mobile'.length) : req.url;
      const matches = key => tokenFormat.test(supplied) && key && timingSafeEqual(Buffer.from(supplied), Buffer.from(key));
      const preview = !isMobile && business && tokenFormat.test(supplied) && previewAccess?.(supplied) || false;
      const validHost = address === '127.0.0.1:' + req.socket.localPort || (preview && address === '127.0.0.1:17843');
      if (req.socket.remoteAddress !== '127.0.0.1' || !validHost ||
          req.method !== 'POST' || req.headers['content-type']?.split(';')[0] !== 'application/json') {
        return json(res, 403, { error: 'LOCAL_AUTH_REQUIRED' });
      }
      if (isMobile && (!mobile || !business || historicalReplay || !mobileRoutes.has(route))) {
        return json(res, 404, { error: 'INVALID_REQUEST' });
      }
      if (isMobile && route === '/login') {
        if (authorization) return json(res, 403, { error: 'MOBILE_AUTH_REQUIRED' });
        const result = await mobile.login(await body(req));
        return result ? json(res, 200, result) : json(res, 403, { error: 'MOBILE_AUTH_REQUIRED' });
      }
      const proof = isMobile ? mobile.authenticate(authorization) : preview;
      const actor = isMobile ? (proof ? 'owner' : null)
        : matches(access) ? 'owner' : business && matches(testAccess) ? 'test' : preview ? previewActor : null;
      if (!actor) return json(res, isMobile ? 401 : 403, { error: isMobile ? 'MOBILE_AUTH_REQUIRED' : 'LOCAL_AUTH_REQUIRED' });
      const input = await body(req);
      if (isMobile && mobile.authenticate(authorization) !== proof) return json(res, 401, { error: 'MOBILE_AUTH_REQUIRED' });
      const modelScope = live?.normal ? (isMobile && mobile.modelSubject(proof)) : proof;
      if (route === '/health') {
        let knowledgeReady = true;
        try { checkKnowledge?.(); } catch { knowledgeReady = false; }
        return json(res, knowledgeReady ? 200 : 503, { modelReady: modelReady(actor, preview), knowledgeReady });
      }
      const time = now();
      reclaim(time);
      const reviewSession = ['reviewDetail', 'submitReview'].includes(input.operation);
      const statelessMobile = isMobile && (route === '/probe' || route === '/business' && !reviewSession);
      const owns = session => session.actor === actor && session.preview === proof && session.mobile === isMobile;
      if (route === '/session') {
        const { clientKey, context } = input;
        if (clientKey !== undefined && (typeof clientKey !== 'string' || !sessionKeyPattern.test(clientKey)) ||
            context !== undefined && !sessionContexts.has(context)) fail('INVALID_REQUEST');
        const session = clientKey && [...sessions.values()].find(item =>
          !item.released && owns(item) && item.clientKey === clientKey && item.context === context);
        if (session) {
          session.lastActive = time;
          return json(res, 200, { session: session.id });
        }
        if (sessions.size >= sessionLimit) return json(res, 503, { error: 'SESSION_BUDGET_EXHAUSTED' });
        const id = token();
        sessions.set(id, { id, actor, preview: proof, mobile: isMobile, clientKey, context, revision: 0,
          rejected: new Set(), jobs: new Map(), saved: new Map(), lastActive: time });
        return json(res, 200, { session: id });
      }
      // A supplied session must still belong to this identity, even on routes that can omit it.
      const session = input.session && sessions.get(input.session);
      if ((!statelessMobile || input.session !== undefined) && (!session || !owns(session))) {
        return json(res, 401, { error: 'SESSION_EXPIRED' });
      }
      if (session?.released && !['/poll', '/cancel', '/confirm'].includes(route) &&
          !(route === '/sync' && input.release === true)) return json(res, 401, { error: 'SESSION_EXPIRED' });
      if (route === '/sync' && input.release === true) {
        session.released = true;
        for (const job of session.jobs.values()) {
          if (!job.polled) job.retainOnRelease = true;
        }
        reclaim(time);
        return json(res, 200, {});
      }
      if (session) session.lastActive = time;
      if (business) {
        const store = business[actor];
        if (store.isolatedBrief && (isMobile || route !== '/business')) {
          return json(res, 403, { error: 'INVALID_BUSINESS_OPERATION' });
        }
        if (route === '/business') {
          // Mobile authentication admits the verified Owner only. Local operator credentials remain loopback-only.
          const canOperate = isMobile ? mobile.canOperate?.(proof) === true : Boolean(matches(access) || matches(testAccess));
          if (reviewOperations.has(input.operation) && !canOperate) {
            return json(res, 403, { error: 'OPERATOR_ACCESS_REQUIRED' });
          }
          if (isMobile) {
            if (!mobileBusiness.has(input.operation)) return json(res, 403, { error: 'INVALID_BUSINESS_OPERATION' });
            if (input.operation === 'bootstrap') input.operation = 'previewBootstrap';
            if (input.operation === 'bootstrapPaged') input.operation = 'mobileBootstrap';
            if (input.operation === 'events') input.operation = 'previewEvents';
          }
          if (isMobile && input.operation === 'leadReceipt') {
            const { sourceId, requestId } = input.input || {};
            if (typeof sourceId !== 'string' || typeof requestId !== 'string' ||
                !/^[A-Za-z0-9_-]{16,64}$/.test(requestId)) fail('INVALID_REQUEST');
            if (!workflow.byId.has(sourceId) || store.rejected().includes(sourceId)) fail('SOURCE_UNAVAILABLE');
            const receipt = store.leadReceipt?.(sourceId, requestId);
            if (receipt) return json(res, 200, { result: receipt });
            for (const active of sessions.values()) {
              if (!active.mobile || active.preview !== proof) continue;
              const job = [...active.jobs.values()].find(item =>
                item.kind === 'lead' && item.sourceId === sourceId && item.requestId === requestId);
              if (job) return json(res, 200, { result: { state: job.state,
                ...(job.state === 'error' ? { error: job.error }
                  : job.state === 'done' && !job.result.lead ? { leadReview: job.result.leadReview } : {}) } });
            }
            return json(res, 200, { result: { state: 'unknown' } });
          }
          const result = store.isolatedBrief || store.asynchronousOperations
            ? await store.dispatch(input, input.session) : store.dispatch(input, input.session);
          if (reviewSession && input.operation === 'reviewDetail' && result?.session) session.reviewOpen = true;
          if (['previewBootstrap', 'mobileBootstrap'].includes(input.operation)) {
            return json(res, 200, { result: { ...result, canOperate } });
          }
          if (input.operation === 'submitReview' && !store.isolatedBrief) {
            const rejected = store.rejected().filter(id => workflow.byId.has(id));
            for (const active of sessions.values()) {
              if (active.actor === actor) applyReview(active, { revision: rejected.length, rejected });
            }
          }
          return json(res, result?.rejected && !store.isolatedBrief ? 400 : 200, { result });
        }
        if (session) {
          const rejected = store.rejected().filter(id => workflow.byId.has(id));
          applyReview(session, { revision: rejected.length, rejected });
        }
      }
      if (route === '/cancel') {
        const job = session.jobs.get(input.id);
        if (job?.state === 'running') controllerError(job, 'CANCELLED');
        return json(res, 200, {});
      }
      if (!business) applyReview(session, input.review);
      if (route === '/sync') return json(res, 200, { revision: session.revision });
      if (route === '/probe') {
        const query = '外部股权投资协同贷款';
        const knowledgeMatches = checkKnowledge ? workflow.searchKnowledge(query).length
          : (knowledgeProbe ??= workflow.searchKnowledge(query).length);
        if (!knowledgeMatches) fail('EVIDENCE_UNAVAILABLE');
        if (live?.normal && modelScope) {
          const standardReady = modelReady(actor, modelScope, 'chat', 'standard');
          const deepReady = allowDeep && modelReady(actor, modelScope, 'chat', 'deep');
          const leadReady = modelReady(actor, modelScope, 'lead', 'standard');
          return json(res, 200, { knowledgeMatches, modelReady: standardReady || deepReady || leadReady,
            standardReady, deepReady, leadReady, quota: live.quota(modelScope) });
        }
        const available = modelReady(actor, modelScope);
        return json(res, 200, { knowledgeMatches, modelReady: available,
          ...(available && allowDeep && modelReady(actor, proof, 'chat', 'deep') ? { deepReady: true } : {}),
          ...(historicalReplay ? { historicalReplay: true } : {}) });
      }
      if (route === '/start') {
        const isolatedLead = !isMobile && actor === 'test' && live?.normal ? live.verification?.(session.id) : null;
        return json(res, 200, start(session, input, modelScope || isolatedLead?.digest, isolatedLead));
      }
      const job = session.jobs.get(input.id);
      if (!job || job.revision !== session.revision) fail('REVIEW_OUT_OF_SYNC');
      if (route === '/poll') {
        if (job.state === 'error') {
          job.polled = true;
          return json(res, 200, { state: 'error', error: job.error });
        }
        const cursor = input.cursor;
        if (!Number.isInteger(cursor) || cursor < 0 || cursor > job.chunks.length) fail('INVALID_STREAM_CURSOR');
        if (job.state === 'done') job.polled = true;
        return json(res, 200, { state: job.state, chunks: job.chunks.slice(cursor),
          ...(job.state === 'done' ? { sources: job.result.sources, answer: job.result.answer, sections: job.result.sections,
            lead: job.result.lead, leadReview: job.result.leadReview, leadSaved: job.leadSaved } : {}) });
      }
      if (route === '/confirm' && job.kind === 'lead' && job.state === 'done' && job.result.lead) {
        const lead = job.result.lead;
        if (session.rejected.has(job.sourceId)) fail('SOURCE_UNAVAILABLE');
        if (job.confirmed) return json(res, 200, { lead });
        if (duplicate(session, job.sourceId, lead.scope, lead._id)) fail('DUPLICATE_OPPORTUNITY');
        business?.[actor].confirmLead(lead);
        live?.confirmed?.(job.grant, lead);
        session.saved.set(lead._id, lead);
        job.confirmed = true;
        return json(res, 200, { lead });
      }
      return json(res, 400, { error: 'INVALID_REQUEST' });
    } catch (error) {
      const code = error.message;
      return json(res, 400, { error: /^[A-Z_]{3,48}$/.test(code) ? code : 'INVALID_REQUEST' });
    }
  });
  server.once('close', () => clearInterval(cleanup));
  server.maxConnections = 12;
  return server;
}

function localAccess() {
  const file = 'miniprogram/demo-data/active-agent.js';
  const location = path.join(root, file);
  const git = args => execFileSync('git', ['--no-optional-locks', ...args], { cwd: root, encoding: 'utf8' }).trim();
  if (git(['ls-files', '--', file]) || !git(['check-ignore', '-v', '--', file]).endsWith(':/'+file+'\t'+file)) fail('LOCAL_PAIRING_NOT_ISOLATED');
  const read = () => {
    if (!fs.existsSync(location)) return null;
    const stat = fs.lstatSync(location);
    if (!stat.isFile() || fs.realpathSync(location) !== location || (stat.mode & 0o077)) fail('LOCAL_PAIRING_PERMISSIONS');
    const source = fs.readFileSync(location, 'utf8');
    if (source.length > 300) fail('LOCAL_PAIRING_INVALID');
    const match = source.match(/^'use strict';\n\/\/ Loopback pairing only, excluded from Git\.\nmodule.exports = (null|\{"access":"[a-f0-9]{64}"(?:,"native":(?:true|false))?\});\n$/);
    if (!match) fail('LOCAL_PAIRING_INVALID');
    return JSON.parse(match[1])?.access || null;
  };
  const existing = read();
  if (existing) return existing;
  writeAgentAccess(root, { access: token(), native: false });
  return read();
}

if (require.main === module) {
  try {
    const { values } = parseArgs({ options: {
      kb: { type: 'string' }, 'dataset-sha256': { type: 'string' }, 'dictionary-assets': { type: 'string' }
    } });
    if (!values.kb) fail('KB_PATH_REQUIRED');
    const dataset = historicalSnapshot(values['dataset-sha256']);
    const pack = discover(values.kb);
    for (const asset of [paths.search, paths.chunks, paths.inputSchema, paths.outputSchema]) pack.asset(asset);
    pack.verify();
    const provider = configuredProvider();
    const acceptance = provider && loadAcceptance(root, values['dataset-sha256'], pack);
    const official = require('../../miniprogram/demo-data/active-marketing');
    const legacy = require('../../miniprogram/demo-data/active-legacy-marketing');
    if (official.datasetVersion !== dataset.version || legacy.datasetVersion !== dataset.version ||
        legacy.datasetSha256 !== values['dataset-sha256']) fail('MARKETING_BASELINE_MISMATCH');
    const dictionaryReview = values['dictionary-assets']
      ? createHistoricalReview(dataset, openDictionaries(values['dictionary-assets']))
      : undefined;
    const workflow = createWorkflow({ pack, dataset, digest: values['dataset-sha256'], generate: provider,
      scope: acceptance?.scope, dictionaryReview });
    const server = createAgentServer({ access: localAccess(), workflow, existing: [...official.leads, ...legacy.leads],
      ready: provider, authorize: acceptance?.authorize, recordUsage: usage => console.log(JSON.stringify({ usage })) });
    server.on('error', () => { console.error('LOOPBACK_LISTENER_FAILED'); process.exitCode = 1; });
    server.listen(PORT, '127.0.0.1', () => {
      try { acceptance?.activate(); } catch {
        console.error('MODEL_ACCEPTANCE_ALREADY_ACTIVATED');
        server.close();
        process.exitCode = 1;
        return;
      }
      console.log(JSON.stringify({ port: PORT, knowledge: pack.identity.knowledge_version,
        modelReady: Boolean(provider), visible: workflow.byId.size }));
    });
  } catch (error) {
    console.error(/^[A-Z_]{3,48}$/.test(error.message) ? error.message : 'AGENT_STARTUP_FAILED');
    process.exitCode = 1;
  }
}

module.exports = { createAgentServer };
