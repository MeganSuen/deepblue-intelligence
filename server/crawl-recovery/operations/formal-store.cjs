'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { hash } = require('../../../scripts/simbank/release.cjs');
const { FORMAL_APPLICATION_ID } = require('../../../scripts/agent/operational-feed.cjs');
const { analysisSections } = require('../workflow/analysis-guard.cjs');
const { shanghaiDate } = require('../brief/snapshot.cjs');

function openFormalStore(directory) {
  if (fs.realpathSync(directory) !== directory || (fs.statSync(directory).mode & 0o077)) throw Error('PRIVATE_OPERATIONS_REQUIRED');
  const filename = path.join(directory, 'operations.sqlite');
  let created = false;
  try { fs.closeSync(fs.openSync(filename, 'wx', 0o600)); created = true; }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const file = fs.lstatSync(filename);
  if (!file.isFile() || file.nlink !== 1 || file.uid !== process.getuid() || (file.mode & 0o077)) throw Error('PRIVATE_OPERATIONS_REQUIRED');
  const db = new DatabaseSync(filename, { timeout: 3000, enableForeignKeyConstraints: true });
  try {
    if (created) db.exec(`
      PRAGMA journal_mode=WAL;
      BEGIN IMMEDIATE;
      PRAGMA application_id=${FORMAL_APPLICATION_ID};
      CREATE TABLE batches (id TEXT PRIMARY KEY, receipt TEXT NOT NULL) STRICT;
      CREATE TABLE candidates (id TEXT PRIMARY KEY, batch_id TEXT NOT NULL REFERENCES batches(id), url TEXT NOT NULL UNIQUE,
        document TEXT NOT NULL) STRICT;
      CREATE TABLE daily_brief (day TEXT PRIMARY KEY, document TEXT NOT NULL) STRICT;
      CREATE TABLE operation (id TEXT PRIMARY KEY, action TEXT NOT NULL, finished INTEGER NOT NULL DEFAULT 0) STRICT;
      CREATE UNIQUE INDEX single_active_worker ON operation(finished) WHERE finished=0;
      CREATE TABLE attempt (id INTEGER PRIMARY KEY, permit TEXT NOT NULL, fingerprint TEXT NOT NULL,
        kind TEXT NOT NULL, request_sha256 TEXT NOT NULL, reserved INTEGER NOT NULL, actual INTEGER) STRICT;
      CREATE TABLE retag (digest TEXT PRIMARY KEY, plan TEXT NOT NULL, applied INTEGER NOT NULL DEFAULT 0) STRICT;
      COMMIT;
    `);
    if (db.prepare('PRAGMA application_id').get().application_id !== FORMAL_APPLICATION_ID) throw Error('OPERATIONS_SOURCE_INVALID');
  } catch (error) { db.close(); throw error; }
  function transact(work) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = work(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  const readParts = stmt => db.prepare(stmt).all().map(row => JSON.parse(row.document));
  const rows = () => readParts('SELECT document FROM candidates ORDER BY rowid');
  function begin(id, action) {
    db.prepare('INSERT INTO operation(id,action) VALUES (?,?)').run(id, action);
    return () => db.prepare('UPDATE operation SET finished=1 WHERE id=? AND finished=0').run(id);
  }
  function reserve(permit, kind, request, units) {
    return transact(() => {
      const used = db.prepare(`SELECT count(CASE WHEN kind=? THEN 1 END) AS calls,
        coalesce(sum(coalesce(actual,reserved)),0) AS spent,
        coalesce(max(fingerprint<>?),0) AS changed, coalesce(max(actual IS NULL),0) AS unknown
        FROM attempt WHERE permit=?`).get(kind, permit.fingerprint, permit.id);
      if (used.changed || used.unknown || used.calls >= permit.caps[kind] || used.spent + units > permit.budgetUnits) {
        throw Error('OPERATIONS_BUDGET_DENIED');
      }
      return db.prepare('INSERT INTO attempt(permit,fingerprint,kind,request_sha256,reserved) VALUES(?,?,?,?,?)')
        .run(permit.id, permit.fingerprint, kind, hash(request), units).lastInsertRowid;
    });
  }
  function saveCrawl(receipt, workflow, now, provenance, reviewed = new Set()) {
    return transact(() => {
      const insertBatch = db.prepare('INSERT INTO batches VALUES (?,?)');
      const insert = db.prepare('INSERT INTO candidates VALUES (?,?,?,?)');
      const patch = db.prepare('UPDATE candidates SET document=? WHERE id=?');
      insertBatch.run(receipt.runId, JSON.stringify(receipt));
      if (receipt.status === 'FAILED') return;
      const plans = workflow.results.filter(row => row.storagePlan);
      for (const { id, storagePlan } of plans) {
        const doc = storagePlan.document;
        const [loc] = analysisSections(doc.detail);
        const _id = 'live-intel-' + hash(receipt.runId + ':' + id).slice(0, 32);
        const sources = doc.sources.map(source => ({ ...source, url: provenance.get(source.id + '\0' + source.name) || doc.originalUrl }));
        const row = { ...doc, ...(storagePlan.reportedFinancing && { reportedFinancing: storagePlan.reportedFinancing }), reportedCity: storagePlan.reportedCity, sources, _id, dataClass: 'PRODUCTION', admission: 'APPROVED_PRIVATE', qualityPassed: true,
          recordKind: 'INTELLIGENCE', contentPassed: true, source: doc.sourcesDisplay,
          detail: doc.detail.slice(0, loc.index).trim(), analysis: doc.detail.slice(loc.index + loc[0].length).trim(),
          createdAt: new Date(now).toISOString(), publishDate: doc.publishTime.slice(0,10), ingestedDate: shanghaiDate(now) };
        insert.run(_id, receipt.runId, doc.originalUrl, JSON.stringify(row));
      }
      for (const plan of workflow.merges) {
        if (plan.operation !== 'MERGE_SOURCES') continue;
        const id = plan.targetId.startsWith('planned-') ? 'live-intel-' + hash(receipt.runId + ':' + plan.targetId.slice(8)).slice(0, 32) : plan.targetId;
        if (reviewed.has(id)) continue;
        const found = db.prepare('SELECT document FROM candidates WHERE id=?').get(id);
        if (!found) continue; // Historical custody is immutable.
        const doc = JSON.parse(found.document);
        const identity = sources => sources.map(({ name, id }) => ({ name, id }));
        if (doc.sourceCount !== plan.precondition.sourceCount ||
            JSON.stringify(identity(doc.sources)) !== JSON.stringify(identity(plan.precondition.sources))) throw Error('STALE_MERGE_PLAN');
        const sources = plan.patch.sources.map(source => ({ ...source,
          url: doc.sources.find(existing => existing.id === source.id && existing.name === source.name)?.url ||
            provenance.get(source.id + '\0' + source.name) || doc.originalUrl }));
        patch.run(JSON.stringify({ ...doc, ...plan.patch, sources, source: plan.patch.sourcesDisplay }), id);
        receipt.counts.merged++;
      }
      db.prepare('UPDATE batches SET receipt=? WHERE id=?').run(JSON.stringify(receipt), receipt.runId);
    });
  }
  function saveBrief(document, receipt) {
    transact(() => {
      if (document) db.prepare(`INSERT INTO daily_brief VALUES (?,?) ON CONFLICT(day) DO UPDATE SET document=excluded.document`)
        .run(document.date, JSON.stringify({ ...document, dataClass: 'PRODUCTION', qualityPassed: true }));
      if (receipt) db.prepare('UPDATE batches SET receipt=? WHERE id=?').run(JSON.stringify(receipt), receipt.runId);
    });
  }
  return { rows, begin, reserve, saveCrawl, saveBrief,
    requireCapacity(permit,calls,units) {
      const used=db.prepare(`SELECT count(CASE WHEN kind='model' THEN 1 END) AS calls,
        coalesce(sum(coalesce(actual,reserved)),0) AS spent,coalesce(max(fingerprint<>? OR actual IS NULL),0) AS blocked
        FROM attempt WHERE permit=?`).get(permit.fingerprint,permit.id);
      if (used.blocked||used.calls+calls>permit.caps.model||used.spent+units>permit.budgetUnits) throw Error('OPERATIONS_BUDGET_DENIED');
    },
    settle: (id, units) => db.prepare('UPDATE attempt SET actual=? WHERE id=? AND actual IS NULL').run(units, id),
    briefs: () => readParts('SELECT document FROM daily_brief ORDER BY day DESC').map(({ dataClass, qualityPassed, ...doc }) => doc),
    saveRetag: (digest, plan) => db.prepare('INSERT INTO retag(digest,plan) VALUES (?,?)').run(digest, JSON.stringify(plan)),
    applyRetag(digest, verify) {
      return transact(() => {
        const row = db.prepare('SELECT plan,applied FROM retag WHERE digest=?').get(digest);
        if (!row || row.applied) throw Error('RETAG_PLAN_UNAVAILABLE');
        const plan = JSON.parse(row.plan);
        const patches = verify(plan, rows());
        const held = plan.records.filter(record => record.disposition === 'hold').map(record => record.id);
        for (const item of patches) db.prepare('UPDATE candidates SET document=? WHERE id=?').run(JSON.stringify(item), item._id);
        db.prepare('UPDATE retag SET applied=1 WHERE digest=?').run(digest);
        return { status: 'SAVED', updated: patches.length, ...(held.length && { held }) };
      });
    },
    close: () => db.close() };
}
module.exports = { openFormalStore };
