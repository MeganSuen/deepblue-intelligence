'use strict';
const { requireAuthorized } = require('./authorization.cjs');
const { subjectOf } = require('./identity-context.cjs');
const { deny, SecurityError } = require('./errors.cjs');
const { requestId, opaque, oneOf } = require('./schemas.cjs');
const LIMITS = Object.freeze({ standard: 50, deep: 5 });
const DAY = 86400000;
const BEIJING_OFFSET = 8 * 3600000;
function quotaWindow(now) {
  if (!Number.isSafeInteger(now) || now < 0) deny('QUOTA_ERROR');
  const shifted = now + BEIJING_OFFSET;
  return { date: new Date(shifted).toISOString().slice(0, 10), resetAt: (Math.floor(shifted / DAY) + 1) * DAY - BEIJING_OFFSET };
}
function quotaRemaining(tier, used) {
  if (!Object.hasOwn(LIMITS, tier) || !Number.isSafeInteger(used) || used < 0) deny('QUOTA_ERROR');
  return Math.max(0, LIMITS[tier] - used);
}
function quotaError(error) {
  if (error instanceof SecurityError && ['QUOTA_EXCEEDED', 'REPLAY_REJECTED', 'ACTION_NOT_ALLOWED'].includes(error.code)) throw error;
  deny('QUOTA_ERROR');
}
function createQuotaService(store, clock) {
  const receipts = new WeakMap();
  function validate(row, expected) {
    if (!row || !['RESERVED', 'COMMITTED', 'RELEASED'].includes(row.state) ||
        !['NOT_SENT', 'DISPATCHED', 'ACCEPTED'].includes(row.dispatch) ||
        Object.keys(expected).some(key => row[key] !== expected[key])) deny('QUOTA_ERROR');
    opaque(row.id);
    if (row.state === 'RELEASED' && row.dispatch !== 'NOT_SENT') deny('QUOTA_ERROR');
  }
  async function reserve(identity, authorization, input) {
    requireAuthorized(identity, authorization);
    const subject = subjectOf(identity);
    requestId(input.requestId); oneOf(input.quotaType, Object.keys(LIMITS));
    if (!Number.isSafeInteger(input.units) || input.units < 1 || input.units > LIMITS[input.quotaType] ||
        typeof input.binding !== 'string' || !input.binding || input.binding.length > 20000) deny('INVALID_INPUT');
    try {
      if (store?.mode !== identity.dataClass || clock?.mode !== identity.dataClass) deny('QUOTA_ERROR');
      const { date: window } = quotaWindow(clock.now());
      const expected = { subject, requestId: input.requestId, quotaType: input.quotaType, units: input.units, binding: input.binding };
      const row = await store.reserveAtomic({ ...expected, window, limit: LIMITS[input.quotaType] });
      // A replay across midnight retains its ORIGINAL window.
      validate(row, expected);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(row.window)) deny('QUOTA_ERROR');
      if (row.state === 'RELEASED') deny('REPLAY_REJECTED');
      const receipt = Object.freeze({ id: row.id, state: row.state, window: row.window, quotaType: row.quotaType });
      receipts.set(receipt, { identity, subject, id: row.id, expected });
      return receipt;
    } catch (error) { quotaError(error); }
  }
  async function transition(identity, authorization, receipt, operation) {
    requireAuthorized(identity, authorization);
    const bound = receipts.get(receipt);
    if (!bound || bound.identity !== identity || bound.subject !== subjectOf(identity)) deny('REPLAY_REJECTED');
    oneOf(operation, ['DISPATCH', 'ACCEPT', 'COMMIT', 'RELEASE']);
    try {
      if (store?.mode !== identity.dataClass) deny('QUOTA_ERROR');
      const row = await store.transitionAtomic(bound.id, bound.subject, operation);
      validate(row, { ...bound.expected, id: bound.id });
      if (operation === 'DISPATCH' && (row.state !== 'RESERVED' || row.dispatch !== 'DISPATCHED')) deny('QUOTA_ERROR');
      if (operation === 'ACCEPT' && row.dispatch !== 'ACCEPTED') deny('QUOTA_ERROR');
      if (operation === 'COMMIT' && row.state !== 'COMMITTED') deny('QUOTA_ERROR');
      if (operation === 'RELEASE' && row.state !== 'RELEASED') deny('QUOTA_ERROR');
      return Object.freeze({ id: row.id, state: row.state, dispatch: row.dispatch });
    } catch (error) { quotaError(error); }
  }
  return Object.freeze({ reserve, transition });
}
module.exports = { LIMITS, quotaWindow, quotaRemaining, createQuotaService };
