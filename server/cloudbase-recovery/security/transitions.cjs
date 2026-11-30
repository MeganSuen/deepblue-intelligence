'use strict';
const { deny } = require('./errors.cjs');
const { version } = require('./schemas.cjs');
// Pure decision function, called inside the reference adapter's single atomic critical section.
// Future production transactions must re-read ownership, authorization and version before applying.
function commandTransition(current, intent) {
  const { action, actor, targetId, expectedVersion } = intent;
  const row = current && { ...current };
  const self = () => { if (!row || !row.owner) deny('OWNERSHIP_ERROR'); if (row.owner !== actor) deny('NOT_OWNER'); };
  const cas = () => { if (!row) deny('ACTION_NOT_ALLOWED'); version(row.version); if (row.version !== expectedVersion) deny('REPLAY_REJECTED'); };
  if (action === 'pending.apply') {
    if (intent.alreadyAuthorized || row) return { kind: 'NOOP', row };
    return { kind: 'UPSERT', row: { id: targetId, owner: actor, status: 'pending', version: 0 } };
  }
  if (action === 'pending.approve' || action === 'pending.reject') {
    if (!row || !row.owner || row.owner === actor) deny('ACTION_NOT_ALLOWED');
    cas(); if (row.status !== 'pending') deny('ACTION_NOT_ALLOWED');
    return { kind: 'UPSERT', row: { ...row, status: action.endsWith('approve') ? 'approved' : 'rejected', version: row.version + 1 }, authorizeSubject: action.endsWith('approve') ? row.owner : null };
  }
  if (action === 'favorite.add' || action === 'favorite.remove' || action === 'read.mark') {
    if (row) self();
    const active = action !== 'favorite.remove';
    if (row?.active === active) return { kind: 'NOOP', row };
    return { kind: 'UPSERT', row: { id: targetId, owner: actor, intelId: intent.intelId, active, version: (row?.version || 0) + 1 } };
  }
  if (action === 'todo.create') {
    if (row) deny('REPLAY_REJECTED');
    return { kind: 'UPSERT', row: { id: targetId, owner: actor, completed: false, version: 0, ...intent.patch } };
  }
  if (action.startsWith('todo.') || action.startsWith('lead.')) {
    self(); cas(); if (row.deleted) deny('ACTION_NOT_ALLOWED');
    if (action.startsWith('lead.') && row.status !== 'pending') deny('ACTION_NOT_ALLOWED');
    const updated = { ...row, version: row.version + 1 };
    if (action === 'todo.toggle') updated.completed = intent.completed; // Explicit desired state, never blind inversion.
    if (action === 'todo.delete') updated.deleted = true; // Synthetic tombstone preserves idempotent replay.
    if (action.endsWith('.edit')) Object.assign(updated, intent.patch);
    if (action === 'lead.ignore') updated.status = 'ignored';
    if (action === 'lead.accept') updated.status = 'adopted';
    return { kind: 'UPSERT', row: updated, createTodoForLead: action === 'lead.accept' ? { id: 'todo-from-' + row.id, owner: actor, completed: false, version: 0, sourceLeadId: row.id } : null };
  }
  return { kind: 'GATE_ONLY', row: null }; // R3 review/intel business state machine deliberately absent.
}
function quotaTransition(row, operation) {
  if (!row) deny('QUOTA_ERROR');
  if (operation === 'RELEASE') {
    if (row.state === 'COMMITTED' || row.dispatch !== 'NOT_SENT') deny('REPLAY_REJECTED');
    return { ...row, state: 'RELEASED' };
  }
  if (operation === 'COMMIT') {
    if (row.state === 'RELEASED' || row.dispatch === 'NOT_SENT') deny('REPLAY_REJECTED');
    return { ...row, state: 'COMMITTED' };
  }
  if (row.state !== 'RESERVED') deny('REPLAY_REJECTED');
  if (operation === 'DISPATCH') {
    if (row.dispatch !== 'NOT_SENT') deny('REPLAY_REJECTED');
    return { ...row, dispatch: 'DISPATCHED' };
  }
  if (operation === 'ACCEPT') {
    if (!['DISPATCHED', 'ACCEPTED'].includes(row.dispatch)) deny('REPLAY_REJECTED');
    return { ...row, dispatch: 'ACCEPTED' };
  }
  deny('ACTION_NOT_ALLOWED');
}
module.exports = { commandTransition, quotaTransition };
