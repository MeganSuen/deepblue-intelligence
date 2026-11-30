'use strict';
const { subjectOf } = require('./identity-context.cjs');
const { deny } = require('./errors.cjs');
const states = new WeakMap();
async function checkAuthorization(identity, store) {
  const subject = subjectOf(identity);
  let record;
  try {
    if (store?.mode !== identity.dataClass) deny('AUTH_STORE_ERROR');
    record = await store.readAuthorization(subject);
  } catch { deny('AUTH_STORE_ERROR'); }
  // Normalized port result, NOT an invented historical DB field.
  if (record !== null && (!record || record.subject !== subject || !['AUTHORIZED', 'DENIED'].includes(record.authorization) || typeof record.isAdmin !== 'boolean')) deny('AUTH_STORE_ERROR');
  const authorized = record?.authorization === 'AUTHORIZED';
  const state = Object.freeze({ state: authorized ? record.isAdmin === true ? 'ADMIN' : 'AUTHORIZED' : 'IDENTIFIED', authorized, admin: authorized && record.isAdmin === true });
  states.set(state, identity);
  return state;
}
function requireAuthorized(identity, state) {
  subjectOf(identity);
  if (states.get(state) !== identity || state.authorized !== true) deny('NOT_AUTHORIZED');
  return state;
}
function requireAdmin(identity, state) {
  requireAuthorized(identity, state);
  if (state.admin !== true) deny('ADMIN_REQUIRED');
}
module.exports = { checkAuthorization, requireAuthorized, requireAdmin };
