'use strict';
function opaque(v){if(typeof v!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(v)||['__proto__','constructor','prototype'].includes(v))throw Error('OPAQUE_ID_REQUIRED');return v;}
function storePort(store){if(store?.dataClass!=='SYNTHETIC'||typeof store.transact!=='function')throw Error('SYNTHETIC_ATOMIC_STORE_REQUIRED');return store;}
class RunIdAllocator {
 #store;constructor(store){this.#store=storePort(store);}
 async allocate(environment,requestId){opaque(environment);if(environment.length>64)throw Error('ENVIRONMENT_ID_TOO_LONG');opaque(requestId);return this.#store.transact(state=>{state.runs??={};state.sequence??=0;const key=environment+':'+requestId;
 if(state.runs[key])return state.runs[key];if(Object.keys(state.runs).length>=50000||!Number.isSafeInteger(state.sequence)||state.sequence>=Number.MAX_SAFE_INTEGER)throw Error('RUN_ID_CAP');
 const id='run_'+environment+'_'+(++state.sequence);state.runs[key]=id;return id;});}
}
class CrawlerRunLock {
 #store;#clock;#lease;
 constructor(store,clock,{leaseMs=60000}={}){this.#store=storePort(store);if(typeof clock!=='function'||!Number.isSafeInteger(leaseMs)||leaseMs<1000||leaseMs>300000)throw Error('LEASE_INVALID');this.#clock=clock;this.#lease=leaseMs;}
 #now(state){const n=this.#clock();if(!Number.isSafeInteger(n)||n<0||n<(state.lockClock??0))throw Error('CLOCK_REWIND');state.lockClock=n;return n;}
 acquire(environment,runId){opaque(environment);opaque(runId);return this.#store.transact(state=>{const now=this.#now(state);state.locks??={};state.spent??={};state.fence??=0;
 if(state.spent[environment+':'+runId])throw Error('LOCK_REPLAY');const old=state.locks[environment];if(old&&old.expiresAt>now)throw Error('LOCK_OVERLAP');if(Object.keys(state.spent).length>=50000)throw Error('LOCK_LEDGER_CAP');
 if(!Number.isSafeInteger(state.fence)||state.fence>=Number.MAX_SAFE_INTEGER)throw Error('FENCE_INVALID');
 const lock={environment,runId,fence:++state.fence,expiresAt:now+this.#lease};state.locks[environment]=lock;state.spent[environment+':'+runId]=true;return Object.freeze({...lock});});}
 verify(token){return this.#store.transact(state=>{const now=this.#now(state),held=state.locks?.[token.environment];if(!held||held.fence!==token.fence||held.runId!==token.runId||held.expiresAt<=now)throw Error('LOCK_STALE');return true;});}
 renew(token){return this.#store.transact(state=>{const now=this.#now(state),held=state.locks?.[token.environment];if(!held||held.fence!==token.fence||held.runId!==token.runId||held.expiresAt<=now)throw Error('LOCK_STALE');held.expiresAt=now+this.#lease;return {...held};});}
 release(token){return this.#store.transact(state=>{const held=state.locks?.[token.environment];if(!held||held.fence!==token.fence||held.runId!==token.runId)return false;delete state.locks[token.environment];return true;});}
}
module.exports={RunIdAllocator,CrawlerRunLock,opaque,storePort};
