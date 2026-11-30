'use strict';
const { identityContext, subjectOf } = require('../security/identity-context.cjs');
const { checkAuthorization, requireAuthorized } = require('../security/authorization.cjs');
const { requireOwner } = require('../security/ownership.cjs');
const { createQuotaService } = require('../security/quota.cjs');
const { policyFor } = require('../security/action-policy.cjs');
const c = require('./contracts.cjs');
function createBoundary(ports = {}, mode = 'DENY') {
  const quota = createQuotaService(ports.quota, ports.clock);
  async function identity(allowPending = false) {
    c.check(mode === 'SYNTHETIC', 'PRODUCTION_ADAPTER_ABSENT');
    const identity = await identityContext(ports.runtime, ports.correlation, mode);
    const authorization = await checkAuthorization(identity, ports.authorization);
    if (!allowPending) requireAuthorized(identity, authorization);
    return { identity, authorization, actor: subjectOf(identity), opaqueActor: identity.correlationId };
  }
  async function refresh(state) { const auth = await checkAuthorization(state.identity, ports.authorization); requireAuthorized(state.identity, auth); return auth; }
  function owner(state, owner) { requireOwner(state.identity, owner, state.authorization); }
  async function reserve(state, action, requestId, binding) {
    const policy = policyFor(action); c.check(policy.quotaRequired, 'QUOTA_POLICY_REQUIRED');
    return quota.reserve(state.identity, await refresh(state), { requestId, quotaType: action === 'agent.deep' ? 'deep' : 'standard', units: 1, binding });
  }
  async function settle(state, receipt, dispatched) { return quota.transition(state.identity, state.authorization, receipt, dispatched ? 'COMMIT' : 'RELEASE'); }
  async function dispatch(state, receipt) { return quota.transition(state.identity, await refresh(state), receipt, 'DISPATCH'); }
  async function semantic(state, port, method, payload) {
    await refresh(state); c.synthetic(port); c.check(typeof port[method] === 'function', 'SEMANTIC_PORT_DISABLED');
    try { return await port[method](c.freeze(structuredClone(payload))); } catch { c.check(false, 'SEMANTIC_ERROR'); }
  }
  return Object.freeze({ identity, refresh, owner, reserve, settle, dispatch, semantic });
}
module.exports = { createBoundary };
