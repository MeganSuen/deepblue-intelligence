'use strict';

const { CATEGORIES, check } = require('../brief/contracts.cjs');
const { dayRange, inputSnapshot, statsFor, shanghaiDate } = require('../brief/snapshot.cjs');
const { buildBrief, validateDocument } = require('../brief/engine.cjs');
const { briefBudget } = require('../brief/budget.cjs');
const { METHODS } = require('../brief/semantic.cjs');
const { recomputeCategory } = require('../../cloudbase-recovery/management/intel.cjs');
const { briefDispatch } = require('./brief-fixture.cjs');

function validRows(rows) {
  return rows.filter(row => !row.rejected && !row.isHidden && !row.isReverseExample && row.reviewStatus !== 'rejected');
}

function forDate(rows, date) {
  return validRows(rows).filter(row => shanghaiDate(row.createdAt) === date);
}

function semantic(ports, partial = false) {
  check(ports.store?.dataClass === 'SYNTHETIC' && ports.briefModel?.dataClass === 'SYNTHETIC' &&
    typeof ports.briefModel.read === 'function', 'REAL_DATA_DENIED');
  const budget = briefBudget({ total: partial ? 2 : 7 });
  const methods = [];
  const chunks = new Set();
  return {
    async call(method, payload) {
      budget.consume(METHODS[method], partial);
      methods.push(method);
      const { category, items } = payload;
      let background;
      if (items && ports.knowledge) {
        const query = [category, ...items.map(row => row.title)].join(' ').replace(/[\u0000-\u001f]/g, ' ').slice(0, 180);
        background = ports.knowledge.retrieve(query).slice(0, 2).map(hit => ({ id: hit.chunk_id, text: hit.text.slice(0, 280) }));
        for (const row of background) chunks.add(row.id);
      }
      return ports.briefModel.read(method, {
        ...structuredClone(payload), dispatch: briefDispatch(method, category),
        ...(background && { background })
      });
    },
    receipt: () => ({ methods, knowledgeChunks: [...chunks], semanticCalls: budget.snapshot().total, realCalls: 0 })
  };
}

function codeOf(error) {
  return /^[A-Z][A-Z0-9_]+$/.test(error.code || error.message) ? error.code || error.message : 'BRIEF_FAILED';
}

async function generateBrief(input, ports) {
  const { store, clock } = ports;
  const now = clock();
  const operation = semantic(ports);
  let date = input.date;
  try {
    if (ports.briefOptions !== undefined) store.configureBrief(ports.briefOptions);
    const state = store.briefSnapshot();
    const rows = validRows(state.rows);
    if (date !== undefined) dayRange(date);
    const hasRows = date === undefined ? rows.length > 0 : forDate(rows, date).length > 0;
    if (!hasRows) {
      const result = { status: 'NO_VALID_INTEL', date: date ?? null, ...operation.receipt() };
      store.commitBrief(state.revision, { runId: input.runId, result });
      return result;
    }
    const snapshot = inputSnapshot(rows, { date, manual: true });
    date = snapshot.date;
    const previous = state.briefs.find(brief => brief.date === date);
    const brief = await buildBrief(snapshot, previous, operation.call, now, {
      ...state.options, combinedRoles: true, force: input.force
    });
    let document = brief.document;
    if (brief.skipped) {
      // Refresh counts and remaining reserves without regenerating unchanged cards.
      if (JSON.stringify(previous.pool) !== JSON.stringify(brief.pool) ||
          JSON.stringify(previous.stats) !== JSON.stringify(brief.stats)) {
        document = { ...previous, pool: brief.pool, stats: brief.stats };
      }
    }
    if (document) {
      document.updatedAt = new Date(clock()).toISOString();
      validateDocument(document, snapshot.cards);
      ports.knowledge?.verify();
    }
    const result = { status: brief.skipped ? 'FEATURED_UNCHANGED' : 'SAVED',
      date, metadataUpdated: Boolean(brief.skipped && document), ...operation.receipt() };
    store.commitBrief(state.revision, { document, runId: input.runId, result });
    return result;
  } catch (error) {
    const result = { status: 'FAILED', date: date ?? null, code: codeOf(error), ...operation.receipt() };
    if (input.runId) store.failBatchBrief(input.runId, result);
    return result;
  }
}

async function updateBrief(input, ports) {
  const { store, clock } = ports;
  const operation = semantic(ports, true);
  try {
    dayRange(input.date);
    check(CATEGORIES.includes(input.category) && ['demote', 'recompute'].includes(input.action), 'INVALID_BRIEF_ACTION');
    const state = store.briefSnapshot();
    const previous = state.briefs.find(brief => brief.date === input.date);
    const target = state.rows.find(row => row._id === input.id && row.categoryL1 === input.category);
    check(previous && target && shanghaiDate(target.createdAt) === input.date, 'TARGET_NOT_FOUND');
    const demoting = input.action === 'demote';
    if (demoting) check(!target.rejected && !target.briefDemoted && previous.pool[input.category].includes(target._id), 'TARGET_NOT_IN_POOL');
    const rows = forDate(state.rows, input.date).map(row => demoting && row._id === input.id ? { ...row, briefDemoted: true } : row);
    const { document } = await recomputeCategory(previous, input.category, rows, operation.call, { combinedRoles: true });
    document.stats = statsFor(rows);
    document.updatedAt = new Date(clock()).toISOString();
    ports.knowledge?.verify();
    const result = { status: 'SAVED', date: input.date, changedCategory: input.category, ...operation.receipt() };
    store.commitBrief(state.revision, { document, demotedId: demoting ? input.id : undefined, result });
    return result;
  } catch (error) {
    return { status: 'FAILED', code: codeOf(error), ...operation.receipt() };
  }
}

async function applyIntelReview(input, ports) {
  const { store, clock } = ports;
  const saved = store.applyReview(input, new Date(clock()).toISOString());
  if (input.transition !== 'rejected') return saved;
  const state = store.briefSnapshot();
  const target = state.rows.find(row => row._id === input.id);
  const date = shanghaiDate(target.createdAt);
  const previous = state.briefs.find(brief => brief.date === date);
  if (!previous) return saved;
  const category = target.categoryL1;
  if (previous.pool[category].includes(input.id)) {
    return { ...saved, brief: await updateBrief({ date, category, id: input.id, action: 'recompute' }, ports) };
  }
  try {
    const document = { ...previous, stats: statsFor(forDate(state.rows, date)), updatedAt: new Date(clock()).toISOString() };
    store.commitBrief(state.revision, { document });
    return { ...saved, brief: { status: 'METADATA_UPDATED', date, realCalls: 0 } };
  } catch (error) {
    return { ...saved, brief: { status: 'FAILED', date, code: codeOf(error), realCalls: 0 } };
  }
}

module.exports = { generateBrief, updateBrief, applyIntelReview };
