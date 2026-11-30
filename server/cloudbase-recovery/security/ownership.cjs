'use strict';
const { subjectOf } = require('./identity-context.cjs');
const { requireAdmin } = require('./authorization.cjs');
const { policyFor } = require('./action-policy.cjs');
const { deny } = require('./errors.cjs');
function requireOwner(identity, resourceOwner, state, policy) {
  const subject = subjectOf(identity);
  if (typeof resourceOwner !== 'string' || !resourceOwner) deny('OWNERSHIP_ERROR');
  if (subject === resourceOwner) return;
  if (policy?.adminOverride === true && policyFor(policy.action) === policy) { requireAdmin(identity, state); return; }
  deny('NOT_OWNER');
}
async function loadOwned(identity, state, policy, port, id) {
  let resource;
  try { if (port?.mode !== identity.dataClass) deny('OWNERSHIP_ERROR'); resource = await port.read(id); }
  catch { deny('OWNERSHIP_ERROR'); }
  if (!resource || resource.id !== id) deny('OWNERSHIP_ERROR');
  requireOwner(identity, resource.owner, state, policy);
  return resource;
}
module.exports = { requireOwner, loadOwned };
