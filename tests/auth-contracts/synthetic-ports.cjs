'use strict';
const { deny } = require('../../server/cloudbase-recovery/security/errors.cjs');
const { quotaTransition } = require('../../server/cloudbase-recovery/security/transitions.cjs');
const clone = value => value === undefined ? undefined : structuredClone(value);
const key = (...parts) => JSON.stringify(parts);
function fixture(subject = 'user-A') {
  if (subject !== null && !['user-A', 'user-B', 'admin-A', 'unknown-A'].includes(subject)) throw Error('SYNTHETIC_ID_REQUIRED');
  let now = Date.parse('2026-09-20T12:00:00Z');
  const users = new Map([
    ['user-A', { subject: 'user-A', authorization: 'AUTHORIZED', isAdmin: false }],
    ['user-B', { subject: 'user-B', authorization: 'AUTHORIZED', isAdmin: false }],
    ['admin-A', { subject: 'admin-A', authorization: 'AUTHORIZED', isAdmin: true }]
  ]);
  const reservations = new Map(), reservationRequests = new Map(), usage = new Map();
  let sequence = 0, tail = Promise.resolve();
  const effects = { authorizationReads: 0, quotaReserves: 0, realWrites: 0, realReads: 0, realIdentityReads: 0, realPaidCalls: 0 };
  const failures = {};
  function fault(name) { if (failures[name]) throw Error('SYNTHETIC_INTERNAL_FAILURE'); }
  function atomic(operation) {
    const turn = tail.then(operation);
    tail = turn.catch(() => {});
    return turn;
  }
  const wrap = methods => ({ mode: 'SYNTHETIC', ...methods });
  const ports = {
    runtime: wrap({ currentIdentity: async () => { fault('identity'); return subject === null ? null : { subject }; } }),
    correlation: wrap({ forSubject: async actor => 'corr-' + ({ 'user-A': 'A', 'user-B': 'B', 'admin-A': 'C', 'unknown-A': 'D' })[actor] }),
    authorization: wrap({ readAuthorization: async actor => { effects.authorizationReads++; fault('authorization'); return clone(users.get(actor) || null); } }),
    clock: wrap({ now: () => now }),
    quota: wrap({
      reserveAtomic: input => atomic(() => {
        fault('quota'); effects.quotaReserves++;
        const request = key(input.subject, input.requestId);
        const oldId = reservationRequests.get(request);
        if (oldId) {
          const old = reservations.get(oldId);
          if (['subject', 'requestId', 'quotaType', 'units', 'binding'].some(k => old[k] !== input[k])) deny('REPLAY_REJECTED');
          return clone(old);
        }
        const counter = key(input.subject, input.window, input.quotaType), used = usage.get(counter) || 0;
        if (used + input.units > input.limit) deny('QUOTA_EXCEEDED');
        const record = { ...input, id: 'reservation-' + (++sequence), state: 'RESERVED', dispatch: 'NOT_SENT' };
        usage.set(counter, used + input.units); reservations.set(record.id, record); reservationRequests.set(request, record.id);
        return clone(record);
      }),
      transitionAtomic: (id, actor, operation) => atomic(() => {
        fault('quota'); const old = reservations.get(id);
        if (!old || old.subject !== actor) deny('QUOTA_ERROR');
        const updated = quotaTransition(old, operation);
        if (updated.state === 'RELEASED' && old.state !== 'RELEASED') {
          const counter = key(old.subject, old.window, old.quotaType);
          usage.set(counter, usage.get(counter) - old.units);
        }
        reservations.set(id, updated); return clone(updated);
      }),
      readSelf: async actor => {
        fault('quota'); const window = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
        return { standardLeft: 50 - (usage.get(key(actor, window, 'standard')) || 0), deepLeft: 5 - (usage.get(key(actor, window, 'deep')) || 0) };
      }
    })
  };
  return { ports, effects, failures, users, reservations, usage, setTime: value => { now = value; } };
}
module.exports = { fixture };
