'use strict';

const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { CATEGORIES, check, categoryOf } = require('../../server/crawl-recovery/brief/contracts.cjs');
const { validateDocument } = require('../../server/crawl-recovery/brief/engine.cjs');
const { dayRange, shanghaiDate, statsFor, currentBrief } = require('../../server/crawl-recovery/brief/snapshot.cjs');

const FORMAL_APPLICATION_ID = 0x44424f50;
const statuses = new Set(['SAVED', 'FAILED', 'BRIEF_FAILED', 'BRIEF_PENDING']);
const formal = row => row?.dataClass === 'PRODUCTION' && row.synthetic !== true && row.mock !== true && !Object.hasOwn(row, 'isMockData');
const isReceipt = row => formal(row) && row.productionExecution === true &&
  typeof row.runId === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(row.runId) &&
  typeof row.beijingDate === 'string' && /^\d{4}-\d\d-\d\d$/.test(row.beijingDate) && statuses.has(row.status);
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
const { effectiveFields } = require('../dictionaries/context.cjs');
const { displayIntel } = require('../../miniprogram/utils/intel-enrichment');
const webUrl = value => typeof value === 'string' && /^https?:\/\/[^\s]+$/i.test(value);

function openOperationalFeed(filename, dictionaries) {
  const file = fs.lstatSync(filename);
  check(file.isFile() && fs.realpathSync(filename) === filename && file.nlink === 1, 'OPERATIONS_SOURCE_INVALID');
  const db = new DatabaseSync(filename, { readOnly: true, timeout: 3000 });
  try {
    check(db.prepare('PRAGMA application_id').get().application_id === FORMAL_APPLICATION_ID, 'OPERATIONS_SOURCE_INVALID');
    const batchRows = db.prepare('SELECT id, receipt FROM batches ORDER BY rowid DESC');
    const candidateRows = db.prepare('SELECT id, batch_id, document FROM candidates');
    const dayRows = db.prepare('SELECT day, document FROM daily_brief');
    const version = db.prepare('PRAGMA data_version');
    const revision = () => version.get().data_version;
    function snapshot(now) {
      db.exec('BEGIN');
      try {
        const rev = revision();
        const batches = batchRows.all().flatMap(row => {
          const receipt = JSON.parse(row.receipt);
          if (!isReceipt(receipt) || row.id !== receipt.runId) return [];
          dayRange(receipt.beijingDate);
          return [receipt];
        });
        const admittedRuns = new Set(batches.filter(row => row.status !== 'FAILED').map(row => row.runId));
        const evidence = new Map();
        const intel = candidateRows.all().flatMap(({ id, batch_id, document }) => {
          const row = JSON.parse(document);
          if (!admittedRuns.has(batch_id) || !formal(row) || row.qualityPassed !== true || row.qualityFailed === true ||
              row.admission !== 'APPROVED_PRIVATE' || row._id !== id || !/^live-intel-[A-Za-z0-9_-]{1,64}$/.test(id)) return [];
          check(row.ingestedDate === shanghaiDate(row.createdAt) && CATEGORIES.includes(row.category) &&
            row.category === categoryOf(row) && ['title', 'summary', 'detail'].every(key => typeof row[key] === 'string' && row[key].trim()) &&
            Array.isArray(row.industries) && Array.isArray(row.sources) && row.sources.every(source =>
              typeof source?.name === 'string' && webUrl(source.url)) && (!row.originalUrl || webUrl(row.originalUrl)), 'OPERATIONS_INTEL_INVALID');
          dayRange(row.publishDate);
          statsFor([row]); // Validate industry keys under the original brief contract.
          const { subject, eventFingerprint, eventChainId, sourceCount, publishTime } = row;
          evidence.set(id, { subject, eventFingerprint, eventChainId, sourceCount, publishTime,
            ...effectiveFields(row, dictionaries) });
          const card = displayIntel(row);
          delete card.publishTime; // Retain the precise timestamp only in operational evidence.
          return [{ ...card,
            sources: row.sources.map(({ name, url }) => ({ name, url })) }];
        });
        const active = intel.filter(row => !row.rejected && !row.isHidden && !row.isReverseExample && row.reviewStatus !== 'rejected');
        const briefRows = active.map(row => ({ ...row, recordKind: 'INTELLIGENCE', contentPassed: true }));
        const briefs = Object.fromEntries(dayRows.all().flatMap(({ day, document }) => {
          const parsed = JSON.parse(document);
          if (!formal(parsed) || parsed.qualityPassed !== true) return [];
          const { dataClass, qualityPassed, ...brief } = parsed;
          check(brief.date === day, 'OPERATIONS_BRIEF_INVALID');
          dayRange(day);
          const rows = briefRows.filter(row => row.ingestedDate === day);
          validateDocument(brief, rows);
          return [[day, currentBrief(brief, rows)]];
        }));
        const today = shanghaiDate(now);
        const start = shanghaiDate(now - 6 * 86400000);
        const logs = batches.filter(row => start <= row.beijingDate && row.beijingDate <= today)
          .sort((a, b) => b.beijingDate.localeCompare(a.beijingDate)).slice(0, 7)
          .map(row => ({ id: row.runId, date: row.beijingDate,
            outcome: ({ FAILED: 'crawlFailed', BRIEF_FAILED: 'briefFailed', BRIEF_PENDING: 'briefPending', SAVED: 'staged' })[row.status],
            directParsed: count(row.counts?.parsedDirect), searchParsed: count(row.counts?.parsedSearch), staged: count(row.counts?.staged) }));
        db.exec('COMMIT');
        return { revision: rev, intel, evidence, briefs, monitor: { totalIntel: intel.length,
          todayIntel: intel.filter(row => row.ingestedDate === today).length, logs, latestStatus: logs[0]?.outcome ?? 'empty' } };
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
    return { revision, snapshot, close: () => db.close() };
  } catch (error) {
    db.close();
    throw error;
  }
}

module.exports = { FORMAL_APPLICATION_ID, openOperationalFeed };
