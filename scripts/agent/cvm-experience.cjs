'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { timingSafeEqual } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { Readable, Transform } = require('node:stream');
const { digestPattern, hash, parse, readBounded, requireCondition: check } = require('../simbank/release.cjs');
const { standardAcceptanceProvider, scopedLeadProvider, limits, standardAcceptanceOutput, deepAcceptanceOutput } = require('./provider.cjs');
const { modelConnection, prices } = require('./cvm-live.cjs');
const { LIMITS, quotaWindow, quotaRemaining } = require('../../server/cloudbase-recovery/security/quota.cjs');

const permitFields = 'budgetUnits,digest,expiresAt,historySha256,issuedAt,maxCalls,scope';
const normalFields = 'budgetUnits,digest,historySha256,maxCalls,scope';
const baseScope = 'visible-history-simbank';
const leadPipelineScope = 'visible-history-simbank-lead-pipeline';
const maxLeadPipelineScope = 'visible-history-simbank-lead-max-pipeline';
const pipelineScopes = new Set([leadPipelineScope, maxLeadPipelineScope]);
const maxDuration = 30 * 60 * 1000; // Same lifetime as the existing DevTools access proof.
const quote = (kind, mode) => {
  const output = kind === 'lead' ? limits.lead : mode === 'deep' ? deepAcceptanceOutput : standardAcceptanceOutput;
  const { inputPrice, outputPrice } = prices(kind);
  return { output, inputPrice, outputPrice, reserve: limits.promptTokens * inputPrice + output * outputPrice };
};
const stagesFor = (active, kind, mode) => kind === 'lead' && pipelineScopes.has(active.scope)
  ? [['extract', quote(active.scope === maxLeadPipelineScope ? 'qwen4-max' : 'lead', 'standard')],
    ['advise', quote('qwen4-max', 'standard')]]
  : [[undefined, quote(kind, mode)]];

function openExperience({ history, config, data, env = process.env, upstream, now = Date.now }) {
  const normal = env.DEEPBLUE_CVM_EXPERIENCE === 'owner-normal-v1';
  if (!normal && env.DEEPBLUE_CVM_EXPERIENCE !== 'owner-preview-v1') return null;
  check(!env.DEEPBLUE_CVM_LIVE && env.CREDENTIALS_DIRECTORY, 'MODEL_SCOPE_DENIED');
  const { host, request: requestUpstream } = modelConnection(env, upstream);
  const key = readBounded(path.join(env.CREDENTIALS_DIRECTORY, 'dashscope'), 256).toString('utf8').trim();
  check(/^sk-[a-z0-9_-]{12,}$/i.test(key) && !key.startsWith('sk-sp-'), 'MODEL_SCOPE_DENIED');

  function permit() {
    try {
      const bytes = readBounded(path.join(config, normal ? 'owner-model-budget.json' : 'owner-experience.json'), 768);
      const value = parse(bytes);
      const time = now();
      check(Object.keys(value).sort().join() === (normal ? normalFields : permitFields) &&
        (value.scope === baseScope || (normal ? value.scope === maxLeadPipelineScope : pipelineScopes.has(value.scope))) &&
        value.historySha256 === history.digest && digestPattern.test(value.digest) && typeof value.digest === 'string' &&
        (normal || (Number.isSafeInteger(value.issuedAt) && Number.isSafeInteger(value.expiresAt) &&
          value.issuedAt <= time && time < value.expiresAt && value.expiresAt - value.issuedAt <= maxDuration)) &&
        Number.isSafeInteger(value.maxCalls) && value.maxCalls >= 0 && Number.isSafeInteger(value.budgetUnits) &&
        value.budgetUnits >= 0, 'MODEL_SCOPE_DENIED');
      return { ...value, fingerprint: hash(bytes) };
    } catch { return null; }
  }

  const db = new DatabaseSync(path.join(data, 'owner-experience.sqlite'), { timeout: 3000 });
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS permit (digest TEXT PRIMARY KEY, fingerprint TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS attempt (
      job TEXT PRIMARY KEY, digest TEXT NOT NULL, kind TEXT NOT NULL, mode TEXT NOT NULL,
      accepted_at INTEGER NOT NULL, reserved INTEGER NOT NULL, outbound_at INTEGER, terminal TEXT,
      manifest TEXT, request_sha256 TEXT, input_tokens INTEGER, output_tokens INTEGER, spent INTEGER
    ) STRICT;
    CREATE INDEX IF NOT EXISTS attempt_by_permit ON attempt(digest);
  `);
  // A restart may follow an interrupted HTTPS attempt. Keep its reservation and do not reopen that permit.
  db.prepare("UPDATE attempt SET terminal='INTERRUPTED' WHERE terminal IS NULL").run();
  const grants = new WeakSet();
  const record = db.prepare('SELECT outbound_at, spent, terminal, manifest FROM attempt WHERE job=?');
  const findPermit = db.prepare('SELECT fingerprint FROM permit WHERE digest=?');
  const totals = db.prepare(`SELECT count(*) AS calls, COALESCE(sum(COALESCE(spent,reserved)),0) AS used,
    COALESCE(max(outbound_at IS NOT NULL AND spent IS NULL AND terminal IS NOT NULL),0) AS unknown,
    COALESCE(max(terminal IS NULL),0) AS pending
    FROM attempt WHERE digest=? AND (outbound_at IS NOT NULL OR terminal IS NULL)`);
  if (normal) {
    const columns = new Set(db.prepare('PRAGMA table_info(attempt)').all().map(row => row.name));
    if (!columns.has('request_id')) db.exec('ALTER TABLE attempt ADD COLUMN request_id TEXT');
    if (!columns.has('quota_window')) db.exec('ALTER TABLE attempt ADD COLUMN quota_window TEXT');
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS attempt_request ON attempt(digest, request_id) WHERE request_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS attempt_quota ON attempt(digest, quota_window, kind, mode)`);
  }
  const quotaUse = normal && db.prepare(`SELECT mode,count(*) AS used FROM attempt
    WHERE digest=? AND quota_window=? AND kind='chat' AND (outbound_at IS NOT NULL OR terminal IS NULL) GROUP BY mode`);
  const findRequest = normal && db.prepare('SELECT 1 FROM attempt WHERE digest=? AND request_id=?');
  const insert = db.prepare(normal ? `INSERT INTO attempt (job,digest,kind,mode,accepted_at,reserved,request_id,quota_window)
    VALUES (?,?,?,?,?,?,?,?)` : `INSERT INTO attempt (job,digest,kind,mode,accepted_at,reserved) VALUES (?,?,?,?,?,?)`);

  // A protected one-call grant for the already authenticated loopback test session.
  // It uses the ordinary workflow, provider, and cumulative Owner ledger.
  function verification(sessionId) {
    if (!normal) return null;
    try {
      const bytes = readBounded(path.join(config, 'isolated-lead-check.json'), 512);
      const rule = parse(bytes);
      const time = now();
      if (Object.keys(rule).sort().join() !== 'expiresAt,requestSha256,sessionSha256,sourceId' ||
          rule.sessionSha256 !== hash(sessionId) || !digestPattern.test(rule.requestSha256) ||
          !/^[a-f0-9]{32}$/.test(rule.sourceId) || !Number.isSafeInteger(rule.expiresAt) ||
          rule.expiresAt <= time || rule.expiresAt - time > 10 * 60 * 1000) return null;
      const active = permit();
      const fingerprint = hash(bytes);
      return active && { ...rule, fingerprint, digest: active.digest, requestId: 'check-' + fingerprint.slice(0, 56) };
    } catch { return null; }
  }

  function quota(subject, timestamp = now()) {
    const { date, resetAt } = quotaWindow(timestamp);
    const balance = { ...LIMITS };
    for (const { mode, used } of quotaUse.all(subject, date)) balance[mode] = quotaRemaining(mode, used);
    return { ...balance, resetAt };
  }

  const grantStillActive = (grant, active = permit()) => active?.fingerprint === grant.active.fingerprint &&
    (!normal || grant.identityActive?.());

  function fits(active, stages) {
    const used = totals.get(active.digest);
    const previous = findPermit.get(active.digest);
    return (normal || ((!previous || previous.fingerprint === active.fingerprint) && !used.unknown && !used.pending)) &&
      used.calls + stages.length <= active.maxCalls &&
      stages.reduce((total, [, cost]) => total + cost.reserve, 0) <= active.budgetUnits - used.used;
  }

  function authorize({ kind, mode, jobId, preview, requestId, identityActive, isolatedLead }) {
    const active = permit();
    check(active && active.digest === preview && (!normal || identityActive?.()), 'MODEL_SCOPE_DENIED');
    check(normal || !pipelineScopes.has(active.scope) || mode === 'standard', 'MODEL_SCOPE_DENIED');
    const stages = stagesFor(isolatedLead ? { scope: baseScope } : active, kind, mode);
    const leadPipeline = stages.length === 2;
    if (normal) check(typeof requestId === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(requestId), 'INVALID_REQUEST');
    if (isolatedLead) check(normal && kind === 'lead' && stages[0][1].reserve <= 100000, 'MODEL_SCOPE_DENIED');
    const attempts = new Map(stages.map(([stage, cost]) => [stage, { cost, job: hash(stage ? jobId + ':' + stage : jobId) }]));
    const maxLeadExtraction = leadPipeline && active.scope === maxLeadPipelineScope;
    const grant = Object.freeze({ kind, mode, active, attempts, identityActive, isolatedLead, leadPipeline, maxLeadExtraction });
    db.exec('BEGIN IMMEDIATE');
    try {
      const time = now();
      if (normal) {
        check(!findRequest.get(active.digest, requestId), 'REPLAY_REJECTED');
        if (kind === 'chat') check(quota(active.digest, time)[mode] > 0, 'QUOTA_EXCEEDED');
        check(fits(active, stages), 'MODEL_BUDGET_EXHAUSTED');
      } else {
        check(fits(active, stages), 'MODEL_SCOPE_DENIED');
        db.prepare('INSERT OR IGNORE INTO permit VALUES (?,?)').run(active.digest, active.fingerprint);
      }
      for (const [stage, { job, cost }] of attempts) {
        const values = [job, active.digest, kind, stage ?? mode, time, cost.reserve];
        if (normal) values.push(stage === 'advise' ? null : requestId, kind === 'chat' ? quotaWindow(time).date : null);
        insert.run(...values);
      }
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    grants.add(grant);
    return grant;
  }

  async function* generate(input) {
    const { grant, kind, stage, mode = 'standard', manifest } = input;
    check(grants.has(grant) && grant.kind === kind && grant.mode === mode && digestPattern.test(manifest), 'MODEL_SCOPE_DENIED');
    const attempt = grant.attempts.get(stage);
    check(attempt, 'MODEL_SCOPE_DENIED');
    const reserved = record.get(attempt.job);
    check(reserved.outbound_at === null && !reserved.terminal, 'MODEL_SCOPE_DENIED');
    if (stage === 'advise') {
      const first = record.get(grant.attempts.get('extract').job);
      check(first.spent !== null && first.manifest === manifest && !first.terminal, 'MODEL_SCOPE_DENIED');
    }
    const request = async (url, options) => {
      const active = permit();
      check(grantStillActive(grant, active) && (normal || !totals.get(active.digest).unknown), 'MODEL_SCOPE_DENIED');
      const expiresAt = active.expiresAt;
      const signal = expiresAt ? AbortSignal.any([options.signal, AbortSignal.timeout(expiresAt - now())]) : options.signal;
      signal.throwIfAborted();
      const requestDigest = hash(options.body);
      const verification = grant.isolatedLead;
      let audit;
      if (verification) {
        check(requestDigest === verification.requestSha256, 'MODEL_SCOPE_DENIED');
        audit = path.join(data, '../verification', 'lead-check-' + verification.fingerprint.slice(0, 16));
        fs.mkdirSync(audit, { mode: 0o700 });
        fs.writeFileSync(path.join(audit, 'REQUEST.json'), options.body, { mode: 0o600, flag: 'wx' });
      }
      // Commit the attempt with the request and knowledge fingerprints before HTTPS can send anything.
      const result = db.prepare(`UPDATE attempt SET outbound_at=?, manifest=?, request_sha256=?
        WHERE job=? AND outbound_at IS NULL AND terminal IS NULL`).run(now(), manifest, requestDigest, attempt.job);
      check(result.changes === 1, 'MODEL_SCOPE_DENIED');
      const response = await requestUpstream(url, { ...options, signal });
      if (!audit) return response;
      fs.writeFileSync(path.join(audit, 'UPSTREAM.json'), JSON.stringify({ status: response.status, requestDigest }),
        { mode: 0o600, flag: 'wx' });
      if (!response.body) return response;
      const fd = fs.openSync(path.join(audit, 'MODEL.sse'), 'wx', 0o600);
      const incoming = Readable.fromWeb(response.body);
      let size = 0;
      const capture = new Transform({ transform(chunk, _, done) {
        try {
          size += chunk.length;
          check(size <= 192000, 'OUTPUT_BUDGET_EXCEEDED');
          fs.writeSync(fd, chunk);
          done(null, chunk);
        } catch (error) { done(error); }
      } });
      incoming.on('error', error => capture.destroy(error));
      capture.once('close', () => { incoming.destroy(); fs.closeSync(fd); });
      return new Response(Readable.toWeb(incoming.pipe(capture)), { status: response.status });
    };
    const provider = kind === 'lead' && stage !== 'advise' && !grant.maxLeadExtraction ? scopedLeadProvider({ key, host, request })
      : standardAcceptanceProvider({ key, host, request, allowDeep: kind === 'chat', leadStage: stage });
    yield* provider(input);
  }

  function usage(grant, { inputTokens, outputTokens, stage }) {
    if (!grants.has(grant)) return;
    const attempt = grant.attempts.get(stage);
    if (!attempt) return;
    const { output, inputPrice, outputPrice } = attempt.cost;
    if (!Number.isInteger(inputTokens) || inputTokens < 0 || inputTokens > limits.promptTokens ||
        !Number.isInteger(outputTokens) || outputTokens < 0 || outputTokens > output) return;
    db.prepare('UPDATE attempt SET input_tokens=?,output_tokens=?,spent=? WHERE job=? AND outbound_at IS NOT NULL AND spent IS NULL')
      .run(inputTokens, outputTokens, inputTokens * inputPrice + outputTokens * outputPrice, attempt.job);
  }

  function terminal(grant, { error }) {
    if (!grants.has(grant)) return;
    const attempts = [...grant.attempts.values()].map(({ job }) => ({ job, ...record.get(job) }));
    const missing = attempts.some(attempt => attempt.spent === null && (grant.leadPipeline || attempt.outbound_at !== null));
    const failure = error || (missing && 'USAGE_NOT_VERIFIED');
    const close = db.prepare('UPDATE attempt SET terminal=? WHERE job=? AND terminal IS NULL');
    for (const attempt of attempts) close.run(failure || 'DONE', attempt.job);
    if (missing && !error) throw new Error('USAGE_NOT_VERIFIED');
  }

  return { authorize, generate, usage, terminal, managesBudget: true, normal,
    canSave(grant) {
      return grants.has(grant) && grantStillActive(grant);
    },
    ...(normal ? { quota, verification } : {}),
    previewAccess(token) {
      if (normal) return null;
      const active = permit();
      return active && timingSafeEqual(Buffer.from(active.digest), Buffer.from(hash(token))) && active.digest;
    },
    available(actor, preview, kind, mode) {
      if (actor !== 'owner' || !preview) return false;
      const active = permit();
      const stages = active && stagesFor(active, kind ?? 'lead', mode);
      if (active?.digest !== preview || (!normal && pipelineScopes.has(active.scope) && mode === 'deep') ||
          !fits(active, stages)) return false;
      return !normal || kind !== 'chat' || quota(preview)[mode || 'standard'] > 0;
    },
    close: () => db.close()
  };
}

module.exports = { openExperience };
