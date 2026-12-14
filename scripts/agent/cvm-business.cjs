'use strict';

const { DatabaseSync } = require('node:sqlite');
const { replayBusiness, todoPolicyVersion } = require('../../miniprogram/utils/business-state');
const { archiveModule } = require('../../miniprogram/utils/dataset-fingerprint');
const { digestPattern, hash, inside, parse, readBounded, requireCondition: check } = require('../simbank/release.cjs');

const readOps = new Set(['settings', 'regionChoices', 'industryThemes', 'listIntel', 'intelPage', 'intelAvailable', 'intelCopy',
  'listFavorites', 'listReading', 'browsingStats', 'isFavorite', 'getStats', 'hasUnreadIntel', 'brief', 'briefSources', 'briefDate', 'marketingReady',
  'listLeads', 'getLead', 'leadMatch', 'pendingLeadIntelIds', 'reviewList', 'reviewDetail', 'listTodos', 'getTodo']);
const writeOps = new Set(['saveSettings', 'completeWelcome', 'toggleFavorite', 'selectBriefDate', 'editLead', 'adoptLead', 'ignoreLead',
  'saveTodo', 'completeTodo', 'deleteTodo', 'submitReview', 'excludeTheme']);
const dispatchError = /^[A-Z_]{3,48}$/;
const requestId = /^[a-zA-Z0-9_-]{16,96}$/;
const categories = require('../../miniprogram/utils/config').categories;

function openHistory(directory, digest) {
  check(digestPattern.test(digest), 'HISTORICAL_DIGEST_REQUIRED');
  function load(expected = digest) {
    check(expected === digest, 'HISTORICAL_DIGEST_MISMATCH');
    const bytes = readBounded(inside(directory, 'history-' + digest + '.json'), 32 * 1024 * 1024);
    check(hash(bytes) === digest, 'HISTORICAL_DIGEST_MISMATCH');
    const data = parse(bytes);
    check(data.schema === 1 && data.dataset?.mode === 'HISTORICAL' && Array.isArray(data.dataset.intel) &&
      data.dataset.intel.every(row => row.admission === 'APPROVED_PRIVATE'), 'HISTORICAL_MODE_REQUIRED');
    return data;
  }
  return { data: load(), digest, readSnapshot: expected => load(expected).dataset };
}

function openCityParks(config) {
  const bytes = readBounded(inside(config, 'city-parks-2026-08-14.json'), 16 * 1024);
  check(hash(bytes) === 'a8e34dcadf33c3b981d43278c8174ea848e779524342232e8efbdb7cca89344c', 'CITY_PARKS_HASH_MISMATCH');
  return parse(bytes).cityParks;
}

function openIntelAnalysis(directory, digest, history) {
  if (!digest) return new Map();
  check(digestPattern.test(digest), 'ANALYSIS_DIGEST_INVALID');
  const bytes = readBounded(inside(directory, 'intel-analysis-' + digest + '.json'), 2 * 1024 * 1024);
  check(hash(bytes) === digest, 'ANALYSIS_DIGEST_MISMATCH');
  const asset = parse(bytes);
  const allowed = new Set(history.data.dataset.intel.map(row => row._id));
  const analysis = new Map();
  check(asset.schema === 1 && asset.baselineSha256 === history.digest && Array.isArray(asset.entries), 'ANALYSIS_BASELINE_MISMATCH');
  for (const { id, analysis: text } of asset.entries) {
    check(allowed.has(id) && !analysis.has(id) && typeof text === 'string' && text.trim() && text.length <= 2000,
      'ANALYSIS_ENTRY_INVALID');
    analysis.set(id, text);
  }
  return analysis;
}

function mobileBootstrap(snapshot) {
  const { dataset, official, legacy } = snapshot;
  const cards = new Set(Object.values(dataset.briefs).flatMap(brief => Object.values(brief.featured).flat()));
  for (const lead of [...(official?.leads ?? []), ...(legacy?.leads ?? [])]) cards.add(lead.sourceIntelId);
  // Keep the reference index for visibility, brief integrity and existing lead links.
  // Text for the general feed is read from the authorized page and detail operations.
  const intel = dataset.intel.map(({ _id, admission, title, source, publishDate, ingestedDate, category, city, district, park,
    importance, industries, briefDemoted, themeExcluded, rejected, isHidden, isReverseExample, reviewStatus,
    summary, sources }) => ({
    _id, admission, title, publishDate, ingestedDate, category, city, district, park, importance, industries, briefDemoted, themeExcluded,
    rejected, isHidden, isReverseExample, reviewStatus,
    ...(cards.has(_id) ? { source, summary, sources } : {})
  }));
  const compact = { ...dataset, intel };
  const compactLegacy = legacy?.datasetSha256 === hash(archiveModule(dataset))
    ? { ...legacy, datasetSha256: hash(archiveModule(compact)) } : null;
  return { ...snapshot, dataset: compact, legacy: compactLegacy };
}

const { withEvidence } = require('./history-ranking.cjs');

function openBusiness(filename, history, cityParks, analysis = new Map(), clock = () => new Date(),
  { operationsFeed, briefCall, openBriefCall, canRecompute, rankingEvidence } = {}) {
  const { dataset, operations, official, legacy } = history.data;
  const snapshot = { dataset, operations, official, legacy, ...(cityParks ? { cityParks } : {}) };
  const db = new DatabaseSync(filename, { enableForeignKeyConstraints: true, timeout: 3000 });
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS baseline (id INTEGER PRIMARY KEY CHECK(id=1), digest TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS event (
      seq INTEGER PRIMARY KEY, command TEXT NOT NULL UNIQUE, operation TEXT NOT NULL,
      input TEXT NOT NULL, at TEXT NOT NULL, result TEXT NOT NULL
    ) STRICT;
  `);
  db.prepare('INSERT OR IGNORE INTO baseline VALUES (1, ?)').run(history.digest);
  check(db.prepare('SELECT digest FROM baseline WHERE id=1').get().digest === history.digest, 'BUSINESS_BASELINE_MISMATCH');
  const all = db.prepare('SELECT operation, input, at FROM event ORDER BY seq');
  const find = db.prepare('SELECT operation, input, result FROM event WHERE command=?');
  const insert = db.prepare('INSERT INTO event(command, operation, input, at, result) VALUES (?, ?, ?, ?, ?)');
  const cursor = db.prepare('SELECT coalesce(max(seq),0) AS last FROM event');
  const lastBrief = db.prepare("SELECT input FROM event WHERE operation='applyBriefRevision' AND json_extract(input,'$.date')=? ORDER BY seq DESC LIMIT 1");
  const dataVersion = db.prepare('PRAGMA data_version');
  let cached;
  let cachedVersion;
  let cachedSource;
  let mobileSnapshot;
  const pendingBriefs = new Set();

  function compose(live) {
    if (!live) return snapshot;
    const ids = new Set(dataset.intel.map(row => row._id));
    check(live.intel.every(row => !ids.has(row._id)) &&
      Object.keys(live.briefs).every(day => !Object.hasOwn(dataset.briefs, day)), 'OPERATIONS_ARCHIVE_COLLISION');
    const briefs = { ...live.briefs, ...dataset.briefs };
    const combined = { ...dataset, intel: [...dataset.intel, ...live.intel], briefs,
      date: Object.keys(briefs).sort().at(-1) || dataset.date, liveBriefDates: Object.keys(live.briefs),
      liveBriefVersions: Object.fromEntries(Object.entries(live.briefs).map(([day, brief]) => [day, hash(JSON.stringify(brief))])) };
    return { ...snapshot, dataset: combined,
      legacy: legacy?.datasetSha256 === hash(archiveModule(dataset)) ? { ...legacy, datasetSha256: hash(archiveModule(combined)) } : null,
      operationalRevision: live.revision, monitorAvailable: true, briefManagement: Boolean(briefCall || canRecompute?.()) };
  }

  function source() {
    if (operationsFeed && cachedSource?.revision !== operationsFeed.revision()) {
      cachedSource = operationsFeed.snapshot(clock().getTime());
      mobileSnapshot = undefined;
      cached = undefined;
    }
    return cachedSource;
  }

  const entries = () => all.all().map(entry => ({ ...entry, input: JSON.parse(entry.input) }));
  function replay() {
    const operational = source();
    const { data_version: version } = dataVersion.get();
    if (!cached || version !== cachedVersion) {
      const evidence = new Map([...(rankingEvidence || []), ...(operational?.evidence || [])]);
      cached = replayBusiness({ ...compose(operational), rankingEvidence: evidence }, entries(), clock);
      cachedVersion = version;
    }
    return cached;
  }

  function hasOpportunity(sourceId, id) {
    return replay().core.request('pendingLeadIntelIds').includes(sourceId) ||
      [...all.iterate()].some(event => {
        if (event.operation !== 'storeAgentLead') return false;
        const lead = JSON.parse(event.input);
        return lead.sourceIntelId === sourceId || lead._id === id;
      });
  }

  function commit(operation, input, command, save = null) {
    const text = JSON.stringify(input);
    db.exec('BEGIN IMMEDIATE');
    try {
      const previous = find.get(command);
      if (previous) {
        // Earlier adoption receipts predate the internal policy marker.
        const oldAdoption = operation === 'adoptLead' && previous.input === JSON.stringify({ id: input.id });
        check(previous.operation === operation && (previous.input === text || oldAdoption), 'COMMAND_ID_CONFLICT');
        db.exec('COMMIT');
        return JSON.parse(previous.result);
      }
      if (save && operation !== 'storeAgentLead') check(cursor.get().last === save.event && source()?.revision === save.source, 'BRIEF_SNAPSHOT_CHANGED');
      if (operation === 'completeWelcome' && replay().core.request('welcomeCompleted')) {
        db.exec('COMMIT');
        return null;
      }
      if (operation === 'storeAgentLead') {
        check(replay().core.request('intelAvailable', { id: input.sourceIntelId }), 'SOURCE_UNAVAILABLE');
        check(!hasOpportunity(input.sourceIntelId, input._id), 'DUPLICATE_OPPORTUNITY');
      }
      const at = clock().toISOString();
      const result = replay().apply(operation, input, at);
      const receipt = save?.receipt ?? (operation === 'editLead' || operation === 'saveTodo' ? { _id: result._id }
        : operation === 'intelDetail' ? null : result ?? null);
      insert.run(command, operation, text, at, JSON.stringify(receipt));
      db.exec('COMMIT');
      return receipt;
    } catch (error) {
      cached = undefined;
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function briefDraft(date) {
    const base = source()?.briefs;
    if (!base || !Object.hasOwn(base, date)) return null;
    const raw = base[date];
    const revised = lastBrief.get(date);
    const saved = revised && JSON.parse(revised.input);
    return saved?.origin === hash(JSON.stringify(raw)) ? saved.document : raw;
  }

  async function reviseBrief({ date, category, id, demote }, command) {
    const old = find.get(command);
    if (old) {
      const receipt = JSON.parse(old.result);
      check(receipt.date === date && receipt.category === category && receipt.target === (id || null) &&
        Boolean(JSON.parse(old.input).demotedId) === Boolean(demote), 'COMMAND_ID_CONFLICT');
      return receipt;
    }
    const live = source();
    const draft = briefDraft(date);
    check(draft && categories.includes(category), 'BRIEF_TARGET_NOT_FOUND');
    if (demote) check(draft.pool[category].includes(id) && replay().core.request('intelAvailable', { id }), 'BRIEF_TARGET_NOT_FOUND');
    if (!briefCall && !canRecompute?.()) return { status: 'PENDING', code: 'BRIEF_RECOMPUTE_NOT_AUTHORIZED' };
    if (pendingBriefs.has(date)) return { status: 'PENDING', code: 'BRIEF_REQUEST_IN_FLIGHT' };
    const observed = { event: cursor.get().last, source: live.revision };
    const core = replay().core;
    const alreadyDemoted = new Set(entries().filter(event => event.operation === 'applyBriefRevision')
      .map(event => event.input.demotedId).filter(Boolean));
    const rows = live.intel.filter(row => row.ingestedDate === date && core.request('intelAvailable', { id: row._id }))
      .map(row => ({ ...withEvidence(row, live.evidence), recordKind: 'INTELLIGENCE', contentPassed: true,
        briefDemoted: row.briefDemoted || (demote && row._id === id) || alreadyDemoted.has(row._id) }));
    pendingBriefs.add(date);
    let operation;
    try {
      const { statsFor } = require('../../server/crawl-recovery/brief/snapshot.cjs');
      const { recomputeCategory } = require('../../server/cloudbase-recovery/management/intel.cjs');
      const { unavailable, reviewWithheld, ...rawBrief } = draft;
      if (openBriefCall) operation = openBriefCall('mobile-brief-' + hash(command).slice(0,48));
      const { document } = await recomputeCategory(rawBrief, category, rows, operation?.call ?? briefCall, { combinedRoles: true });
      operation?.verify();
      document.stats = statsFor(rows);
      document.updatedAt = clock().toISOString();
      const receipt = { status: 'SAVED', date, category, target: id || null };
      const origin = hash(JSON.stringify(live.briefs[date]));
      return commit('applyBriefRevision', { date, document, demotedId: demote ? id : null, origin }, command, { ...observed, receipt });
    } catch {
      return { status: 'FAILED', code: 'BRIEF_RECOMPUTE_FAILED' };
    } finally {
      pendingBriefs.delete(date);
      operation?.close();
    }
  }

  function dispatch({ operation, input = {}, command }, session) {
    check(input && Object.getPrototypeOf(input) === Object.prototype, 'INVALID_BUSINESS_INPUT');
    if (operation === 'previewBootstrap') return { ...compose(source()), events: entries() };
    if (operation === 'mobileBootstrap') {
      const live = source();
      mobileSnapshot ??= mobileBootstrap(compose(live));
      return { ...mobileSnapshot, events: entries(), ...(live && { briefManagement: Boolean(briefCall || canRecompute?.()) }) };
    }
    if (operation === 'operationalRevision') return source()?.revision ?? null;
    if (operation === 'getMonitorData') {
      check(operationsFeed && Object.keys(input).length === 0, 'OPERATIONS_MONITOR_UNAVAILABLE');
      return operationsFeed.snapshot(clock().getTime()).monitor;
    }
    if (operation === 'previewEvents') return entries();
    if (operation === 'intelDetail') {
      check(typeof input.id === 'string' && replay().core.request('intelAvailable', { id: input.id }), 'SOURCE_UNAVAILABLE');
      commit(operation, { id: input.id }, 'read:' + input.id);
      const result = replay().core.request(operation, { id: input.id });
      return analysis.has(input.id) ? { ...result, analysis: analysis.get(input.id) } : result;
    }
    if (readOps.has(operation)) {
      const result = replay().core.request(operation, input);
      if (operation === 'intelCopy' && input.kind === 'content' && analysis.has(input.id)) {
        return result + '\n\n【AI 分析，仅供参考】\n' + analysis.get(input.id);
      }
      if (operation === 'reviewDetail') {
        const text = analysis.get(result.record._id);
        return { ...result, session, ...(text && { record: { ...result.record, analysis: text } }) };
      }
      return result;
    }
    if (operation === 'briefDemote' || operation === 'briefRecompute') {
      check(operationsFeed && typeof command === 'string' && requestId.test(command) &&
        Object.keys(input).sort().join(',') === (operation === 'briefDemote' ? 'category,date,id' : 'category,date'),
        'INVALID_BUSINESS_OPERATION');
      return reviseBrief({ ...input, demote: operation === 'briefDemote' }, 'brief:' + command);
    }
    check(writeOps.has(operation) && typeof command === 'string' && requestId.test(command), 'INVALID_BUSINESS_OPERATION');
    if (operation === 'adoptLead') {
      check(Object.keys(input).length === 1 && typeof input.id === 'string', 'INVALID_BUSINESS_INPUT');
      input = { id: input.id, todoPolicy: todoPolicyVersion };
    }
    if (operation === 'submitReview') {
      check(input.session === session, 'REVIEW_OUT_OF_SYNC');
      const { session: ignored, ...fields } = input;
      input = fields;
    }
    try {
      const receipt = commit(operation, input, 'client:' + command);
      if (operation !== 'submitReview' || input.transition !== 'rejected') return receipt;
      const previousBrief = find.get('review-brief:' + command);
      if (previousBrief) return { brief: JSON.parse(previousBrief.result) };
      const target = source()?.intel.find(row => row._id === input.id);
      const draft = target && briefDraft(target.ingestedDate);
      if (!draft?.pool[target.category]?.includes(target._id)) return receipt;
      return reviseBrief({ date: target.ingestedDate, category: target.category, id: target._id }, 'review-brief:' + command)
        .then(brief => ({ brief }));
    } catch (error) {
      if (dispatchError.test(error.message)) throw error;
      if (/^[\u3400-\u9fff，。A-Za-z ]+$/.test(error.message)) return { rejected: error.message };
      throw new Error('BUSINESS_STORAGE_FAILED');
    }
  }
  return {
    dispatch, asynchronousOperations: Boolean(operationsFeed), rejected: () => replay().core.rejected(),
    quote(id) {
      try { return replay().core.request('getLead', { id }); } catch { return null; }
    },
    hasOpportunity,
    leadReceipt(sourceId, requestId) {
      const saved = find.get('lead-request:' + requestId);
      if (saved?.operation !== 'storeAgentLead') return null;
      const lead = JSON.parse(saved.input);
      return lead.sourceIntelId === sourceId && replay().core.request('intelAvailable', { id: sourceId })
        ? { state: 'done', leadSaved: true, leadId: lead._id } : null;
    },
    confirmLead(lead, requestId, snapshotDigest) {
      check(typeof lead?._id === 'string' && /^live-[a-f0-9]{64}$/.test(lead._id), 'INVALID_LEAD_EVIDENCE');
      const command = /^[A-Za-z0-9_-]{16,64}$/.test(requestId ?? '') ? 'lead-request:' + requestId : 'lead:' + lead._id;
      if (snapshotDigest) check(/^[a-f0-9]{64}$/.test(snapshotDigest), 'INVALID_LEAD_EVIDENCE');
      commit('storeAgentLead', lead, command, snapshotDigest ? { receipt: { snapshotDigest } } : null);
    },
    close: () => db.close()
  };
}

module.exports = { openHistory, openBusiness, openCityParks, openIntelAnalysis };
