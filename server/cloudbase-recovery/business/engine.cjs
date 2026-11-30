'use strict';
const c = require('./contracts.cjs');
const { createBoundary } = require('./guard.cjs');
const { policyFor } = require('../security/action-policy.cjs');
const t = require('./transitions.cjs');
const lead = require('./lead.cjs');
const { preferences } = require('./preferences.cjs');
const KINDS = Object.freeze({ 'profile.edit': 'ProfileUpdatePlan', 'favorite.add': 'FavoritePlan', 'favorite.remove': 'FavoritePlan', 'read.mark': 'ReadPlan', 'lead.accept': 'LeadAcceptTransactionPlan', 'lead.ignore': 'LeadActionPlan', 'lead.edit': 'LeadActionPlan', 'todo.create': 'TodoMutationPlan', 'todo.edit': 'TodoMutationPlan', 'todo.toggle': 'TodoMutationPlan', 'todo.delete': 'TodoMutationPlan', 'feedback.submit': 'FeedbackPlan', generateLead: 'MarketingLeadPlan' });
function createBusinessService({ ports = {}, mode = 'DENY' } = {}) {
  const guard = createBoundary(ports, mode), issued = new WeakMap(); let semanticCalls = 0;
  async function snapshot(state) {
    c.synthetic(ports.store); const snap = await ports.store.snapshotSelf(state.actor); c.check(snap?.dataClass === 'SYNTHETIC' && snap.complete === true && Number.isSafeInteger(snap.epoch) && snap.epoch >= 0, 'SNAPSHOT_INVALID');
    for (const key of ['profiles', 'intel', 'conversations', 'leads', 'todos', 'favorites', 'reads', 'feedback', 'ledger']) c.check(Array.isArray(snap[key]) && snap[key].length <= 1000, 'SNAPSHOT_INVALID');
    return structuredClone(snap);
  }
  function build(state, snap, intent, extra = {}) {
    if (['todo.create', 'generateLead', 'feedback.submit', 'lead.accept'].includes(intent.action)) {
      c.synthetic(ports.ids);
      intent.creationId = c.id(ports.ids.forIntent({ actor: state.opaqueActor, action: intent.action, reference: intent.action === 'lead.accept' ? intent.input.targetId : intent.input.requestId }));
    }
    const decision = t.transition(snap, intent);
    const changes = [];
    if (decision.outcome !== 'ALREADY_APPLIED') {
      for (const table of ['leads', 'todos']) for (const row of decision.next[table]) {
        const old = snap[table].find(x => x.id === row.id);
        if ((!old || c.canonical(old) !== c.canonical(row)) && row.owner === state.actor) changes.push({ table: table === 'leads' ? 'marketing_leads' : 'marketing_todos', targetId: row.id, version: row.version, deleted: row.deleted, document: structuredClone(row.document), ownerBinding: 'TRUSTED_ACTOR_ONLY' });
      }
      if (intent.action.startsWith('favorite.') || intent.action === 'read.mark') changes.push({ table: intent.action === 'read.mark' ? 'user_reads' : 'user_favorites', intelId: intent.input.intelId, active: decision.result.active, ownerBinding: 'TRUSTED_ACTOR_ONLY' });
    }
    const plan = c.plan(KINDS[intent.action], { action: intent.action, requestId: intent.input.requestId, opaqueActor: state.opaqueActor, expectedEpoch: snap.epoch, expectedVersion: intent.input.expectedVersion ?? null, atomicity: 'ALL_OR_NOTHING', operations: decision.operations, changes, outcome: decision.outcome, result: decision.result, ownership: 'R2_SELF_ONLY', ...extra });
    issued.set(plan, { state, intent: c.freeze(structuredClone(intent)), before: c.canonical(snap) }); return c.freeze({ ok: true, plan, ...c.flags() });
  }
  async function prepare(action, input) {
    try {
      const state = await guard.identity(); const policy = policyFor(action); c.check(Object.hasOwn(KINDS, action) && action !== 'generateLead', 'ACTION_NOT_ALLOWED');
      const parsed = t.parse(action, input), now = c.now(ports.clock), snap = await snapshot(state);
      if (policy.ownershipRequired === 'RESOURCE') { const row = (action.startsWith('lead.') ? snap.leads : snap.todos).find(x => x.id === parsed.targetId); c.check(row, 'RESOURCE_MISSING'); guard.owner(state, row.owner); }
      const binding = c.canonical({ action, input: parsed });
      if (action === 'feedback.submit') {
        for (const attachment of parsed.feedback.attachments) {
          c.synthetic(ports.attachments);
          const metadata = await ports.attachments.readMetadata(attachment.attachmentId);
          c.check(metadata && metadata.attachmentId === attachment.attachmentId && metadata.visibility === 'PRIVATE' && metadata.dataClass === 'SYNTHETIC', 'ATTACHMENT_UNAVAILABLE');
          guard.owner(state, metadata.owner);
          c.check(metadata.mediaType === attachment.mediaType && metadata.bytes === attachment.bytes, 'ATTACHMENT_METADATA_MISMATCH');
        }
        c.synthetic(ports.rateLimit); const rate = await ports.rateLimit.reserveAtomic({ actor: state.actor, requestId: parsed.requestId, binding, limit: 3, window: Math.floor(now / 3600000) }); c.check(rate?.allowed === true, 'RATE_LIMITED');
      }
      await guard.refresh(state);
      // R2 paid lead.accept policy covered the retired title model. R4 uses only R2 auth/ownership, zero paid work or quota consumption.
      return build(state, snap, { action, input: parsed, binding, actor: state.actor, now }, action === 'feedback.submit' ? { notification: 'DISABLED', attachmentPolicy: 'PRIVATE_METADATA_ONLY_NO_URL', feedback: parsed.feedback } : action === 'profile.edit' ? { displayPatch: parsed.patch, persistence: 'NO_NEW_COLLECTION_PROPOSED' } : {});
    } catch (error) { return c.failure(error); }
  }
  async function generateLead(input) {
    let state, receipt, dispatched = false;
    try {
      state = await guard.identity(); policyFor('generateLead'); c.fields(input, ['requestId', 'sourceType', 'sourceId']); c.schema.noIdentityClaims(input); c.schema.requestId(input.requestId); c.schema.oneOf(input.sourceType, ['intel', 'conversation']); c.id(input.sourceId);
      const snap = await snapshot(state), source = (input.sourceType === 'intel' ? snap.intel : snap.conversations).find(x => x.id === input.sourceId);
      c.check(t.visible(source) && source.dataClass === 'SYNTHETIC', 'SOURCE_UNAVAILABLE'); if (input.sourceType === 'conversation') guard.owner(state, source.owner);
      c.text(source.text, 4000); c.text(source.title, 100); c.check(Array.isArray(source.evidenceMarkers) && source.evidenceMarkers.length >= 1 && source.evidenceMarkers.length <= 8, 'EVIDENCE_REQUIRED'); source.evidenceMarkers.forEach(c.id);
      const binding = c.canonical({ action: 'generateLead', input }), now = c.now(ports.clock);
      const replay = snap.ledger.find(x => x.actor === state.actor && x.requestId === input.requestId);
      if (replay) { c.check(replay.binding === binding, 'REPLAY_REJECTED'); return build(state, snap, { actor: state.actor, action: 'generateLead', input, binding, now }); }
      receipt = await guard.reserve(state, 'generateLead', input.requestId, binding); c.check(receipt.state === 'RESERVED', 'REPLAY_REJECTED');
      let calls = 0;
      async function call(method, payload) {
        c.check(calls < 3 && semanticCalls < 30, 'SEMANTIC_BUDGET_EXCEEDED'); c.synthetic(ports.leadSemantic);
        if (!dispatched) { await guard.dispatch(state, receipt); dispatched = true; }
        calls++; semanticCalls++; return guard.semantic(state, ports.leadSemantic, method, payload);
      }
      const evidence = [...source.evidenceMarkers], recognized = lead.subject(await call('recognizeSubject', { text: source.text, evidenceMarkers: evidence }), evidence);
      const dicts = await lead.dictionaries(ports.dictionaries || {}, recognized, evidence);
      const worth = lead.worthiness(await call('assessWorthiness', { subject: recognized, text: source.text, evidenceMarkers: evidence, dictionaries: dicts }), recognized, evidence);
      if (worth !== 'WORTH_DOING') { await guard.settle(state, receipt, true); return c.freeze({ ok: true, decision: worth, plan: null, ...c.flags() }); }
      const draft = await call('draftLead', { subject: recognized, text: source.text, evidenceMarkers: evidence, dictionaries: dicts, allowedServices: lead.SERVICES, lifecycle: 'UNKNOWN' });
      const output = lead.leadDocument(draft, recognized, dicts, { ...source, type: input.sourceType }, evidence, now);
      await guard.settle(state, receipt, true); receipt = null;
      if (output.review) return c.freeze({ ok: true, decision: 'NEEDS_REVIEW', plan: null, ...c.flags() });
      await guard.refresh(state);
      return build(state, snap, { action: 'generateLead', input: structuredClone(input), binding, actor: state.actor, now, document: output.document }, { document: output.document, subject: recognized, lifecycle: output.lifecycle, serviceMatches: output.serviceMatches, deadline: output.deadline, sourceReference: { type: input.sourceType, id: input.sourceId }, decision: worth, dictionaries: dicts });
    } catch (error) { if (receipt) { try { await guard.settle(state, receipt, dispatched); } catch { return c.failure({ code: 'QUOTA_ERROR' }); } } return c.failure(error.code === 'SEMANTIC_ERROR' ? { code: 'LEAD_GENERATION_ERROR' } : error, 'LEAD_GENERATION_ERROR'); }
  }
  async function view(action, input = {}) {
    try {
      const state = await guard.identity(); policyFor(action); const snap = await snapshot(state); let value;
      const rows = name => snap[name].filter(x => x.owner === state.actor);
      if (action === 'favorite.list') {
        const list = rows('favorites').filter(x => x.active).sort(t.byNewest).map(x => { const card = snap.intel.find(i => i.id === x.intelId); return { intelId: x.intelId, available: !!t.visible(card), title: t.visible(card) ? c.text(card.title, 100) : null }; }); value = { kind: 'FavoritesView', ...c.page(list, input) };
      } else if (action === 'stats.get') { c.fields(input, []); const now = c.now(ports.clock); value = { kind: 'UserStats', readCount: new Set(rows('reads').filter(x => x.active && x.readAt >= now - 7 * 86400000 && x.readAt <= now).map(x => x.intelId)).size, favCount: new Set(rows('favorites').filter(x => x.active).map(x => x.intelId)).size }; }
      else if (action === 'todo.list') value = { kind: 'TodosView', ...c.page(rows('todos').filter(x => !x.deleted).sort((a, b) => Number(a.document.completed) - Number(b.document.completed) || t.byNewest(a, b)).map(x => ({ id: x.id, version: x.version, sourceLeadId: x.sourceLeadId, status: x.document.completed ? 'COMPLETED' : 'OPEN', ...x.document })), input) };
      else if (action === 'lead.list') value = { kind: 'LeadsView', ...c.page(rows('leads').filter(x => !x.deleted && x.document.status === 'pending').sort(t.byNewest).map(x => ({ id: x.id, version: x.version, ...x.document })), input) };
      else if (action === 'profile.get') { c.fields(input, []); const row = t.own(snap.profiles.find(x => x.owner === state.actor), state.actor); value = { nickname: c.text(row.display.nickname, 20), preferences: preferences(row.display.preferences), version: row.version }; }
      else if (action === 'quota.get') { c.fields(input, []); c.synthetic(ports.quota); const q = await ports.quota.readSelf(state.actor); c.check(q && Number.isInteger(q.standardLeft) && q.standardLeft >= 0 && q.standardLeft <= 50 && Number.isInteger(q.deepLeft) && q.deepLeft >= 0 && q.deepLeft <= 5, 'QUOTA_ERROR'); value = { standardLeft: q.standardLeft, deepLeft: q.deepLeft }; }
      else c.check(false, 'ACTION_NOT_ALLOWED');
      return c.freeze({ ok: true, ...value, ...c.flags() });
    } catch (error) { return c.failure(error); }
  }
  async function readState(input) {
    try { const state = await guard.identity(); c.fields(input, ['intelId']); c.id(input.intelId); const snap = await snapshot(state), row = snap.reads.find(x => x.owner === state.actor && x.intelId === input.intelId); return c.freeze({ ok: true, kind: 'ReadState', intelId: input.intelId, read: row?.active === true, available: !!t.visible(snap.intel.find(x => x.id === input.intelId)), ...c.flags() }); } catch (error) { return c.failure(error); }
  }
  // Pure candidate verification for the injected in-memory test transaction. No executor exists.
  async function previewSyntheticCommit(plan, current) {
    const issuedPlan = issued.get(plan); c.check(mode === 'SYNTHETIC' && issuedPlan && current.dataClass === 'SYNTHETIC', 'PLAN_NOT_ISSUED');
    await guard.refresh(issuedPlan.state);
    const old = current.ledger.find(x => x.actor === issuedPlan.intent.actor && x.requestId === issuedPlan.intent.input.requestId);
    c.check(old || c.canonical(current) === issuedPlan.before, 'CONFLICT');
    return t.transition(current, issuedPlan.intent);
  }
  function execute() { c.check(false, 'PRODUCTION_ADAPTER_ABSENT'); }
  return Object.freeze({ prepare, generateLead, view, readState, previewSyntheticCommit, execute, metrics: () => c.freeze({ semanticCalls, ...c.flags() }) });
}
module.exports = { createBusinessService, KINDS };
