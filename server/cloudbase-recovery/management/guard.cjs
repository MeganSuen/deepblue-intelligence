'use strict';
const { identityContext } = require('../security/identity-context.cjs');
const { checkAuthorization, requireAdmin } = require('../security/authorization.cjs');
const { createQuotaService } = require('../security/quota.cjs');
const { policyFor } = require('../security/action-policy.cjs');
const schema = require('../security/schemas.cjs');
const { check, freeze, hash } = require('../../crawl-recovery/brief/contracts.cjs');
const { briefBudget } = require('../../crawl-recovery/brief/budget.cjs');
const { METHODS } = require('../../crawl-recovery/brief/semantic.cjs');
function createGuard(ports = {}) {
  const quota=createQuotaService(ports.quota,ports.clock);
  async function admin() {
    const identity=await identityContext(ports.runtime,ports.correlation,'SYNTHETIC');
    const authorization=await checkAuthorization(identity,ports.authorization); requireAdmin(identity,authorization);
    return {identity,authorization};
  }
  async function run(action,input,work,{paidAction=action,partial=false,budget={}}={}) {
    let state,receipt,dispatched=false;
    try {
      state=await admin(); schema.noIdentityClaims(input); schema.requestId(input.requestId);
      const policy=policyFor(action); check(policy.adminRequired,'ADMIN_POLICY_REQUIRED');
      const paid=policyFor(paidAction); check(paid.adminRequired,'ADMIN_POLICY_REQUIRED');
      check(ports.clock?.mode==='SYNTHETIC' && ports.store?.mode==='SYNTHETIC','PORT_DENIED');
      const now=ports.clock.now(); check(Number.isSafeInteger(now) && now>=0,'INVALID_TIME');
      const meter=briefBudget(budget);
      if(paid.quotaRequired) receipt=await quota.reserve(state.identity,state.authorization,{requestId:input.requestId,quotaType:'standard',units:1,binding:hash(ports.hash,{action,paidAction,input})});
      async function call(method,payload) {
        check(receipt && Object.hasOwn(METHODS,method),'SEMANTIC_PORT_DENIED');
        check(ports.semantic?.mode==='SYNTHETIC' && typeof ports.semantic[method]==='function','SEMANTIC_PORT_DENIED');
        meter.consume(METHODS[method],partial);
        // Revalidate revocation before every dispatch, including later calls in the same run.
        const auth=await checkAuthorization(state.identity,ports.authorization); requireAdmin(state.identity,auth);
        if(!dispatched) { await quota.transition(state.identity,auth,receipt,'DISPATCH'); dispatched=true; }
        try { return await ports.semantic[method](freeze(structuredClone(payload))); }
        catch { const error=new Error('SEMANTIC_ERROR');error.code='SEMANTIC_ERROR';throw error; }
      }
      const result=await work({call,now,actor:state.identity.correlationId,ports});
      if(receipt) await quota.transition(state.identity,state.authorization,receipt,dispatched?'COMMIT':'RELEASE');
      return freeze({ok:true,...result,budget:meter.snapshot(),writesPermitted:false,realSuccess:false});
    } catch(error) {
      if(receipt) { try { await quota.transition(state.identity,state.authorization,receipt,dispatched?'COMMIT':'RELEASE'); } catch { return freeze({ok:false,code:'QUOTA_ERROR',writesPermitted:false}); } }
      return freeze({ok:false,code:error.code || 'CONTRACT_ERROR',...(error.roleStatus?{roleStatus:error.roleStatus}:{}),writesPermitted:false});
    }
  }
  return Object.freeze({run,admin});
}
module.exports={createGuard};
