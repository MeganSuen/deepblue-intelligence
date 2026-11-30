'use strict';
const { deny } = require('./errors.cjs');
const identities = new WeakMap();
async function identityContext(runtime, correlation, mode) {
  // R2 has no production binding: reject BEFORE consulting any real runtime.
  if (mode !== 'SYNTHETIC' || runtime?.mode !== 'SYNTHETIC' || correlation?.mode !== 'SYNTHETIC') deny('IDENTITY_REQUIRED');
  const result = await runtime.currentIdentity(); // No event/payload parameter by design.
  if (result === null) return Object.freeze({ state: 'ANONYMOUS', dataClass: 'SYNTHETIC' });
  if (!result || typeof result.subject !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(result.subject)) deny('IDENTITY_REQUIRED');
  const correlationId = await correlation.forSubject(result.subject);
  if (typeof correlationId !== 'string' || !/^corr-[A-Za-z0-9_-]{1,64}$/.test(correlationId) || correlationId === result.subject) deny('INTERNAL_AUTH_ERROR');
  const context = Object.freeze({ state: 'IDENTIFIED', dataClass: 'SYNTHETIC', correlationId });
  identities.set(context, { subject: result.subject });
  return context;
}
function subjectOf(identity) {
  const record = identities.get(identity);
  if (!record) deny('IDENTITY_REQUIRED');
  return record.subject;
}
function requireIdentity(identity) { subjectOf(identity); return identity; }
module.exports = { identityContext, requireIdentity, subjectOf };
