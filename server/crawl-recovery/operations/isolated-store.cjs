'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { categories, industries } = require('../../../miniprogram/utils/config');
const { replayBusiness } = require('../../../miniprogram/utils/business-state');
const review = require('../../../miniprogram/utils/intel-review');
const { analysisSections } = require('../workflow/analysis-guard.cjs');
const { shanghaiDate } = require('../brief/snapshot.cjs');

const tmp = path.resolve(__dirname, '../../../tmp');
const applicationId = 0x44425431;

function openIsolatedStore(directory) {
  const location = path.resolve(directory);
  const parent = path.dirname(location);
  if (!location.startsWith(tmp + path.sep) || fs.realpathSync(parent) !== parent) throw Error('ISOLATED_STATE_DIRECTORY_REQUIRED');
  try { fs.mkdirSync(location, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  const dir = fs.lstatSync(location);
  if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o077)) throw Error('ISOLATED_STATE_DIRECTORY_REQUIRED');

  const filename = path.join(location, 'manual-trigger.sqlite');
  let created = false;
  try {
    fs.closeSync(fs.openSync(filename, 'wx', 0o600));
    created = true;
  } catch (error) { if (error.code !== 'EEXIST') throw error; }
  const info = fs.lstatSync(filename);
  if (!info.isFile() || info.uid !== process.getuid() || info.nlink !== 1 || (info.mode & 0o077)) throw Error('ISOLATED_STATE_FILE_REQUIRED');
  const db = new DatabaseSync(filename, { timeout: 3000 });
  try {
    if (created) {
      db.exec(`
        BEGIN IMMEDIATE;
        PRAGMA application_id = ${applicationId};
        CREATE TABLE coordination (id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL);
        INSERT INTO coordination VALUES (1, '{}');
        CREATE TABLE batches (id TEXT PRIMARY KEY, receipt TEXT NOT NULL);
        CREATE TABLE candidates (id TEXT PRIMARY KEY, batch_id TEXT NOT NULL REFERENCES batches(id),
          url TEXT NOT NULL UNIQUE, document TEXT NOT NULL, review TEXT);
        COMMIT;
      `);
    }
    if (db.prepare('PRAGMA application_id').get().application_id !== applicationId) throw Error('ISOLATED_STATE_FILE_REQUIRED');
    db.exec('CREATE TABLE IF NOT EXISTS daily_brief (day TEXT PRIMARY KEY, document TEXT NOT NULL)');
  } catch (error) { db.close(); throw error; }

  function transaction(work, write = true) {
    db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function coordination() {
    return JSON.parse(db.prepare('SELECT value FROM coordination WHERE id = 1').get().value);
  }

  function bumpBriefRevision() {
    const state = coordination();
    state.briefRevision = (state.briefRevision ?? 0) + 1;
    db.prepare('UPDATE coordination SET value = ? WHERE id = 1').run(JSON.stringify(state));
  }

  function rows() {
    return db.prepare('SELECT document, review FROM candidates ORDER BY rowid DESC').all().map(row => ({
      document: JSON.parse(row.document), review: row.review === null ? null : JSON.parse(row.review)
    }));
  }

  function finish(token, clock, receipt, workflow) {
    return transaction(() => {
      const held = coordination().locks?.[token.environment];
      const now = clock();
      if (!held || held.fence !== token.fence || held.runId !== token.runId || held.expiresAt <= now) throw Error('LOCK_STALE');
      const insert = db.prepare('INSERT INTO candidates (id, batch_id, url, document) VALUES (?, ?, ?, ?)');
      const plans = receipt.status === 'STAGED_SYNTHETIC' ? workflow.results : [];
      db.prepare('INSERT INTO batches VALUES (?, ?)').run(token.runId, JSON.stringify(receipt));
      for (const row of plans.filter(row => row.storagePlan)) {
        const document = row.storagePlan.document;
        const date = new Date(now).toISOString();
        const [marker] = analysisSections(document.detail);
        const staged = {
          ...document, _id: token.runId + '-' + row.id, createdAt: date, source: document.sourcesDisplay,
          detail: document.detail.slice(0, marker.index).trim(),
          analysis: document.detail.slice(marker.index + marker[0].length).trim(),
          publishDate: document.publishTime.slice(0, 10), ingestedDate: shanghaiDate(now),
          published: false, dataClass: 'SYNTHETIC'
        };
        insert.run(staged._id, token.runId, document.originalUrl, JSON.stringify(staged));
      }
      const merges = receipt.status === 'STAGED_SYNTHETIC' ? workflow.merges : [];
      let merged = 0;
      for (const plan of merges.filter(plan => plan.operation === 'MERGE_SOURCES')) {
        const id = plan.targetId.startsWith('planned-') ? token.runId + '-' + plan.targetId.slice(8) : plan.targetId;
        const row = db.prepare('SELECT document FROM candidates WHERE id = ? AND review IS NULL').get(id);
        if (!row) continue; // Archived or already reviewed sources stay unchanged.
        const document = JSON.parse(row.document);
        if (document.sourceCount !== plan.precondition.sourceCount ||
            JSON.stringify(document.sources) !== JSON.stringify(plan.precondition.sources)) throw Error('STALE_MERGE_PLAN');
        db.prepare('UPDATE candidates SET document = ? WHERE id = ?')
          .run(JSON.stringify({ ...document, ...plan.patch, source: plan.patch.sourcesDisplay }), id);
        merged++;
      }
      if (merged > receipt.counts.merged) throw Error('STALE_MERGE_PLAN');
      receipt.counts.merged = merged;
      receipt.actual.dbCandidateWrites = receipt.counts.staged + merged;
      if (receipt.actual.dbCandidateWrites) bumpBriefRevision();
      db.prepare('UPDATE batches SET receipt = ? WHERE id = ?').run(JSON.stringify(receipt), token.runId);
      return receipt;
    });
  }

  function reviewState() {
    const records = rows();
    const state = review.initReview(records.map(row => row.document), 'isolated-manual-trigger');
    for (const { document, review: decision } of records) {
      if (decision) state.reviews.set(document._id, decision);
    }
    return { ...state, intel: [], briefs: {}, leads: [], todos: [], favorites: new Set() };
  }

  function projection() {
    return transaction(() => {
      const intel = rows().filter(row => row.review?.reviewStatus === 'kept')
        .map(row => ({ ...row.document, published: true, reviewStatus: 'kept' }));
      const briefs = briefDocuments();
      const date = briefs[0]?.date || intel[0]?.ingestedDate || '2000-01-01';
      return {
        dataset: { mode: 'SYNTHETIC', date, intel, leads: [], todos: [],
          ...(briefs.length && { briefs: Object.fromEntries(briefs.map(brief => [brief.date, brief])) }),
          brief: { date, featured: Object.fromEntries(categories.map(category => [category, []])),
            synthCards: Object.fromEntries(categories.map(category => [category, null])),
            briefBullets: Object.fromEntries(categories.map(category => [category, ''])) } },
        operations: { priority: {}, themes: [] }
      };
    });
  }

  function feed(operation, input) {
    if (!['intelPage', 'intelDetail', 'brief', 'briefSources'].includes(operation)) throw Error('ISOLATED_FEED_OPERATION_DENIED');
    const { core } = replayBusiness(projection(), []);
    return core.request(operation, input);
  }

  function briefDocuments() {
    return db.prepare('SELECT document FROM daily_brief ORDER BY day DESC').all().map(row => JSON.parse(row.document));
  }

  function saveBatchBrief(id, result) {
    const row = db.prepare('SELECT receipt FROM batches WHERE id = ?').get(id);
    const receipt = row && JSON.parse(row.receipt);
    if (receipt?.brief?.status !== 'PENDING') throw Error('BRIEF_BATCH_OUT_OF_SYNC');
    receipt.brief = result;
    if (result.status === 'FAILED') receipt.status = 'BRIEF_FAILED';
    db.prepare('UPDATE batches SET receipt = ? WHERE id = ?').run(JSON.stringify(receipt), id);
  }

  return Object.freeze({
    dataClass: 'SYNTHETIC',
    transact(work) {
      return transaction(() => {
        const state = coordination();
        const result = work(state);
        db.prepare('UPDATE coordination SET value = ? WHERE id = 1').run(JSON.stringify(state));
        return result;
      });
    },
    receipt(id) {
      const row = db.prepare('SELECT receipt FROM batches WHERE id = ?').get(id);
      return row ? JSON.parse(row.receipt) : null;
    },
    monitorSnapshot(now) {
      const today = shanghaiDate(now);
      const first = shanghaiDate(now - 6 * 86400000);
      return transaction(() => {
        const logs = db.prepare(`
          SELECT id, json_extract(receipt, '$.beijingDate') AS date,
            json_extract(receipt, '$.status') AS status, json_extract(receipt, '$.brief.status') AS briefStatus,
            json_extract(receipt, '$.counts.parsedDirect') AS directParsed,
            json_extract(receipt, '$.counts.parsedSearch') AS searchParsed,
            json_extract(receipt, '$.counts.staged') AS staged
          FROM batches WHERE date BETWEEN ? AND ? ORDER BY date DESC, rowid DESC LIMIT 7
        `).all(first, today).map(({ id, date, status, briefStatus, directParsed, searchParsed, staged }) => ({
          id, date, outcome: status === 'FAILED' ? 'crawlFailed' : status === 'BRIEF_FAILED' ? 'briefFailed' :
            briefStatus === 'PENDING' ? 'briefPending' : 'staged',
          directParsed: directParsed ?? 0, searchParsed: searchParsed ?? 0, staged: staged ?? 0
        }));
        const { totalIntel, todayIntel } = db.prepare(`
          SELECT count(*) AS totalIntel, count(CASE WHEN json_extract(document, '$.ingestedDate') = ? THEN 1 END) AS todayIntel
          FROM candidates
        `).get(today);
        return { totalIntel, todayIntel, logs, latestStatus: logs[0]?.outcome ?? 'empty' };
      }, false);
    },
    readSnapshot() {
      return { dataClass: 'SYNTHETIC', rows: rows().map(row => ({ ...row.document, ...row.review })) };
    },
    finish,
    configureBrief(options) {
      if (!options || Object.keys(options).some(key => !['priorityIndustries', 'themeIndustries'].includes(key))) {
        throw Error('INVALID_BRIEF_SETTINGS');
      }
      const { priorityIndustries = {}, themeIndustries = [] } = options;
      if (!priorityIndustries || Object.getPrototypeOf(priorityIndustries) !== Object.prototype ||
          Object.entries(priorityIndustries).some(([industry, weight]) => !industries.includes(industry) ||
            !Number.isSafeInteger(weight) || weight < 0) || !Array.isArray(themeIndustries) ||
          new Set(themeIndustries).size !== themeIndustries.length || themeIndustries.some(industry => !industries.includes(industry))) {
        throw Error('INVALID_BRIEF_SETTINGS');
      }
      return transaction(() => {
        const state = coordination();
        const next = { priorityIndustries, themeIndustries };
        if (JSON.stringify(state.briefOptions) === JSON.stringify(next)) return;
        state.briefOptions = next;
        state.briefRevision = (state.briefRevision ?? 0) + 1;
        db.prepare('UPDATE coordination SET value = ? WHERE id = 1').run(JSON.stringify(state));
      });
    },
    briefSnapshot() {
      return transaction(() => {
        const state = coordination();
        return {
          revision: state.briefRevision ?? 0,
          options: state.briefOptions,
          briefs: briefDocuments(),
          rows: rows().map(({ document, review: decision }) => ({
            ...document, ...decision, version: 0, recordKind: 'INTELLIGENCE', contentPassed: true,
            publishTime: document.publishTime.length === 10 ? document.publishTime + 'T00:00:00+08:00' : document.publishTime
          }))
        };
      });
    },
    commitBrief(revision, { document, demotedId, runId, result }) {
      return transaction(() => {
        if ((coordination().briefRevision ?? 0) !== revision) throw Error('BRIEF_SNAPSHOT_CHANGED');
        if (demotedId) {
          const row = db.prepare('SELECT document FROM candidates WHERE id = ?').get(demotedId);
          if (!row) throw Error('BRIEF_TARGET_NOT_FOUND');
          const next = { ...JSON.parse(row.document), briefDemoted: true };
          db.prepare('UPDATE candidates SET document = ? WHERE id = ?').run(JSON.stringify(next), demotedId);
        }
        if (document) db.prepare('INSERT INTO daily_brief VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET document = excluded.document')
          .run(document.date, JSON.stringify(document));
        if (document || demotedId) bumpBriefRevision();
        if (runId) saveBatchBrief(runId, result);
      });
    },
    failBatchBrief: (id, result) => transaction(() => saveBatchBrief(id, result)),
    projection,
    listReview: input => review.listReview(reviewState(), input),
    reviewDetail: input => review.reviewDetail(reviewState(), input),
    applyReview(input, now) {
      return transaction(() => {
        const next = review.applyReview(reviewState(), input, now, categories).reviews.get(input.id);
        db.prepare('UPDATE candidates SET review = ? WHERE id = ?').run(JSON.stringify(next), input.id);
        bumpBriefRevision();
        return next;
      });
    },
    feed,
    close: () => db.close()
  });
}

module.exports = { openIsolatedStore };
