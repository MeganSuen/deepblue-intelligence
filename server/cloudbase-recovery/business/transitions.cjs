'use strict';
const c = require('./contracts.cjs');
const { profile } = require('./preferences.cjs');
const { validDate, deadlineHint } = require('./deadline.cjs');
const { SERVICES } = require('./lead.cjs');
const TODO_FIELDS = Object.freeze(['title', 'description', 'targetOrg', 'targetContact', 'deadline', 'location', 'remark', 'products']);
function todoPatch(input, create = false) {
  c.fields(input, TODO_FIELDS); c.check(Object.keys(input).length > 0); if (create) c.text(input.title, 100);
  const out = {}; for (const [k, v] of Object.entries(input)) {
    if (k === 'products') { c.check(Array.isArray(v) && v.length <= 5 && new Set(v).size === v.length); v.forEach(x => c.schema.oneOf(x, SERVICES)); out[k] = [...v]; }
    else if (k === 'deadline') out[k] = v === '' ? '' : validDate(v);
    else out[k] = c.text(v, k === 'title' ? 100 : ['description', 'remark'].includes(k) ? 1000 : 128, k === 'title' ? 1 : 0);
  } return out;
}
function leadPatch(input) {
  c.fields(input, ['title', 'description', 'urgency', 'products']); c.check(Object.keys(input).length > 0);
  const out = {}; for (const [k, v] of Object.entries(input)) {
    if (k === 'urgency') out[k] = c.schema.oneOf(v, ['urgent', 'normal', 'watch']);
    else if (k === 'products') { c.check(Array.isArray(v) && v.length <= 5 && new Set(v).size === v.length); v.forEach(x => c.schema.oneOf(x, SERVICES)); out[k] = [...v]; }
    else out[k] = c.text(v, k === 'title' ? 100 : 1000);
  } return out;
}
function feedback(input) {
  c.fields(input, ['content', 'contact', 'attachments']);
  const base = c.schema.feedback({ content: input.content, contact: input.contact }); c.check(base.content.trim().length > 0);
  const attachments = input.attachments ?? []; c.check(Array.isArray(attachments) && attachments.length <= 3);
  for (const a of attachments) { c.fields(a, ['attachmentId', 'mediaType', 'bytes']); c.id(a.attachmentId); c.schema.oneOf(a.mediaType, ['image/jpeg', 'image/png', 'application/pdf']); c.check(Number.isSafeInteger(a.bytes) && a.bytes > 0 && a.bytes <= 5 * 1024 * 1024); }
  c.check(new Set(attachments.map(x => x.attachmentId)).size === attachments.length);
  return { ...base, attachments: structuredClone(attachments) };
}
function parse(action, input) {
  const fields = { 'profile.edit': ['patch', 'expectedVersion'], 'favorite.add': ['intelId'], 'favorite.remove': ['intelId'], 'read.mark': ['intelId'], 'lead.accept': ['targetId', 'expectedVersion'], 'lead.ignore': ['targetId', 'expectedVersion'], 'lead.edit': ['targetId', 'expectedVersion', 'patch'], 'todo.create': ['patch'], 'todo.edit': ['targetId', 'expectedVersion', 'patch'], 'todo.toggle': ['targetId', 'expectedVersion', 'completed'], 'todo.delete': ['targetId', 'expectedVersion'], 'feedback.submit': ['feedback'] };
  c.check(Object.hasOwn(fields, action), 'ACTION_NOT_ALLOWED'); c.fields(input, ['requestId', ...fields[action]]); c.schema.noIdentityClaims(input); c.schema.requestId(input.requestId);
  const out = structuredClone(input);
  if (fields[action].includes('expectedVersion')) c.schema.version(input.expectedVersion);
  if (fields[action].includes('targetId')) c.id(input.targetId);
  if (fields[action].includes('intelId')) c.id(input.intelId);
  if (action === 'profile.edit') out.patch = profile(input.patch);
  if (action === 'lead.edit') out.patch = leadPatch(input.patch);
  if (action === 'todo.create' || action === 'todo.edit') out.patch = todoPatch(input.patch, action === 'todo.create');
  if (action === 'todo.toggle') c.check(typeof input.completed === 'boolean');
  if (action === 'feedback.submit') out.feedback = feedback(input.feedback);
  return c.freeze(out);
}
function visible(row) { return row && row.published === true && !row.deleted && !row.isHidden && !row.rejected; }
function byNewest(a, b) { return b.createdAt - a.createdAt || a.id.localeCompare(b.id); }
function own(row, actor) { c.check(row, 'RESOURCE_MISSING'); c.check(row.owner === actor, 'NOT_OWNER'); return row; }
function todoFromLead(lead, id, now) {
  const d = lead.document;
  return { id, owner: lead.owner, version: 0, deleted: false, sourceLeadId: lead.id, createdAt: now, document: {
    title: ('跟进：' + d.title).slice(0, 100), description: d.action_suggestion || d.description,
    related_lead_title: d.title, sourceIntelId: d.sourceIntelId, targetOrg: d.subjectCompany || '', targetContact: '', products: [...d.products],
    deadline: deadlineHint(d.deadlineHint, now), location: '', remark: '', source: d.source, completed: false, createdAt: 'TRUSTED_SERVER_DATE_FUTURE'
  } };
}
// Pure reducer. Returns a candidate synthetic snapshot; never writes a store.
function transition(snapshot, intent) {
  c.check(snapshot.dataClass === 'SYNTHETIC', 'REAL_DATA_DENIED');
  const next = structuredClone(snapshot), { actor, action, input, binding, now } = intent;
  const previous = next.ledger.find(x => x.actor === actor && x.requestId === input.requestId);
  if (previous) { c.check(previous.binding === binding, 'REPLAY_REJECTED'); return { next, outcome: 'ALREADY_APPLIED', result: previous.result, operations: [] }; }
  let result, operations = [];
  if (action.startsWith('lead.') || (action.startsWith('todo.') && action !== 'todo.create')) {
    const table = action.startsWith('lead.') ? next.leads : next.todos, row = own(table.find(x => x.id === input.targetId), actor);
    c.check(!row.deleted, 'RESOURCE_DELETED'); c.check(row.version === input.expectedVersion, 'CONFLICT');
    if (action.startsWith('lead.')) {
      c.check(row.document.status === 'pending', 'LEAD_STATE_INVALID');
      if (action === 'lead.accept') {
        c.check(!next.todos.some(x => x.sourceLeadId === row.id), 'TODO_ALREADY_EXISTS');
        const todoId = c.id(intent.creationId); c.check(!next.todos.some(x => x.id === todoId), 'TODO_ALREADY_EXISTS');
        next.todos.push(todoFromLead(row, todoId, now)); row.document.status = 'adopted'; result = { targetId: row.id, todoId, status: 'adopted', version: row.version + 1 };
        operations.push('CAS_LEAD_ADOPTED', 'CREATE_EXACTLY_ONE_TODO');
      } else if (action === 'lead.ignore') { row.document.status = 'ignored'; operations.push('CAS_LEAD_IGNORED'); }
      else { Object.assign(row.document, input.patch); operations.push('CAS_LEAD_EDIT_PENDING'); }
    } else {
      if (action === 'todo.delete') row.deleted = true;
      else if (action === 'todo.toggle') row.document.completed = input.completed;
      else Object.assign(row.document, input.patch);
      operations.push('CAS_OWNED_TODO');
    }
    row.version++; result ||= { targetId: row.id, version: row.version, status: row.deleted ? 'DELETED' : row.document.status || (row.document.completed ? 'COMPLETED' : 'OPEN') };
  } else if (action === 'todo.create') {
    const id = c.id(intent.creationId); c.check(!next.todos.some(x => x.id === id), 'CONFLICT');
    next.todos.push({ id, owner: actor, version: 0, deleted: false, sourceLeadId: null, createdAt: now, document: { title: '', description: '', targetOrg: '', targetContact: '', products: [], deadline: '', location: '', remark: '', related_lead_title: '', source: '手动创建', completed: false, createdAt: 'TRUSTED_SERVER_DATE_FUTURE', ...input.patch } });
    result = { targetId: id, version: 0 }; operations.push('CREATE_SELF_TODO');
  } else if (action === 'profile.edit') {
    const row = own(next.profiles.find(x => x.owner === actor), actor); c.check(row.version === input.expectedVersion, 'CONFLICT'); const patch = structuredClone(input.patch); if (patch.preferences) patch.preferences = { ...row.display.preferences, ...patch.preferences }; Object.assign(row.display, patch); row.version++; result = { version: row.version }; operations.push('PATCH_SELF_DISPLAY_ONLY');
  } else if (action.startsWith('favorite.') || action === 'read.mark') {
    const card = next.intel.find(x => x.id === input.intelId); if (action !== 'favorite.remove') c.check(visible(card), 'INTEL_UNAVAILABLE');
    const table = action === 'read.mark' ? next.reads : next.favorites; let row = table.find(x => x.owner === actor && x.intelId === input.intelId);
    if (!row) { row = { id: (action === 'read.mark' ? 'read-' : 'favorite-') + input.requestId, owner: actor, intelId: input.intelId, active: false, createdAt: now, readAt: now }; table.push(row); }
    row.active = action !== 'favorite.remove'; result = { intelId: input.intelId, active: row.active }; operations.push(action === 'read.mark' ? 'INSERT_SELF_READ_IF_ABSENT' : 'SET_SELF_FAVORITE');
  } else if (action === 'feedback.submit') {
    const id = c.id(intent.creationId); next.feedback.push({ id, owner: actor, content: input.feedback.content, contact: input.feedback.contact, images: input.feedback.attachments, createdAt: now }); result = { targetId: id, notification: 'DISABLED', state: 'PLANNED' }; operations.push('CREATE_SELF_FEEDBACK');
  } else if (action === 'generateLead') {
    const id = c.id(intent.creationId); c.check(!next.leads.some(x => x.id === id), 'CONFLICT'); next.leads.push({ id, owner: actor, version: 0, deleted: false, createdAt: now, document: structuredClone(intent.document) }); result = { targetId: id, status: 'pending', version: 0 }; operations.push('CREATE_SELF_LEAD');
  } else c.check(false, 'ACTION_NOT_ALLOWED');
  operations.push('APPEND_REQUEST_LEDGER'); next.ledger.push({ actor, requestId: input.requestId, binding, result }); next.epoch++;
  return { next, outcome: 'PLANNED', result, operations };
}
module.exports = { TODO_FIELDS, todoPatch, leadPatch, feedback, parse, visible, byNewest, own, transition };
