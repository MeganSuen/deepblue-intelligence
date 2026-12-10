'use strict';
const { CATEGORIES, check, unique, eligible, categoryOf } = require('../../crawl-recovery/brief/contracts.cjs');
const { synthesize, bulletsFor } = require('../../crawl-recovery/brief/semantic.cjs');
const { snapshotOf, readsFor, validateDocument } = require('../../crawl-recovery/brief/engine.cjs');
const { createGuard } = require('./guard.cjs');
const { atomicPlan, isIssued, readExpectation } = require('./atomic.cjs');
const { reviewPatch } = require('./review.cjs');
const schema=require('../security/schemas.cjs');
const DISPOSITIONS=Object.freeze({excludeTheme:'RESTORE',importItems:'OWNER_ONLY_OFFLINE_TOOL',briefPrep:'SAFE_REPLACEMENT',briefCommit:'SAFE_REPLACEMENT',removeFromBrief:'SAFE_REPLACEMENT',briefDemote:'SAFE_REPLACEMENT'});
async function recomputeCategory(previous, cat, rows, call, options = {}) {
  const byId=new Map(rows.map(row=>[row._id,row]));
  const document=structuredClone(previous);
  unique(document.pool[cat],10);
  document.pool[cat]=document.pool[cat].filter(id=>byId.has(id) && eligible(byId.get(id)) && categoryOf(byId.get(id))===cat);
  document.featured[cat]=document.pool[cat].slice(0,5);
  const featured={};for(const c of CATEGORIES) {
    unique(document.featured[c],5);
    featured[c]=document.featured[c].map(id=>{const r=byId.get(id);check(r && eligible(r) && categoryOf(r)===c,'OTHER_CATEGORY_STALE');return r;});
  }
  const synthesized=await synthesize(cat,featured[cat],call,options);document.synthCards[cat]=synthesized.card;
  document.briefBullets=await bulletsFor(featured,document.synthCards,call);document.updatedAt={futureServerDate:true};
  validateDocument(document,rows);
  return {document,roleStatus:synthesized.roles};
}
function createManagementService(ports={},options={}) {
  const guard=createGuard(ports),prepared=new WeakSet();
  function prepare(action,input) { return guard.run(action,input,async({call,now,actor})=>{
    check(['intel.removeFromBrief','intel.briefDemote','intel.briefPrep'].includes(action),'ACTION_NOT_ALLOWED');
    schema.fields(input,['requestId','date','category','target','expectedVersion','expectedBriefVersion','removeType','rejectReasons']);
    check(CATEGORIES.includes(input.category),'INVALID_CATEGORY');schema.opaque(input.target);
    const mode=action==='intel.briefDemote'?'demote':action==='intel.removeFromBrief'?'remove':input.removeType;
    check(['remove','demote','recompute'].includes(mode),'INVALID_REMOVE_TYPE');
    const snap=snapshotOf(ports),record=snap.rows.find(r=>r._id===input.target),brief=snap.briefs.find(b=>b._id===input.date);
    check(record && brief,'TARGET_NOT_FOUND');check(record.version===input.expectedVersion && brief.version===input.expectedBriefVersion,'CONFLICT');
    check(categoryOf(record)===input.category && brief.document.pool?.[input.category]?.includes(record._id),'TARGET_NOT_IN_POOL');
    check(!snap.briefs.some(b=>b._id!==input.date && Object.values(b.document.pool || {}).some(ids=>ids.includes(record._id))),'MULTI_BRIEF_RECOMPUTE_REQUIRED');
    const patch=mode==='demote'?{briefDemoted:true}:mode==='remove'?reviewPatch(record,'rejected',input.rejectReasons,now):null;
    const rows=snap.rows.map(r=>r._id===record._id?{...r,...patch}:r),cat=input.category;
    const {document,roleStatus}=await recomputeCategory(brief.document,cat,rows,call,options);
    const mutations=[];if(patch) mutations.push({table:'intel',id:record._id,operation:'PATCH',after:patch});
    mutations.push({table:'brief',id:input.date,operation:'SET',after:document});
    const plan=atomicPlan({kind:'PartialBriefRecomputePlan',id:input.requestId,epoch:snap.epoch,reads:readsFor(snap,input.date,ports),mutations,actor,createdAt:now},ports.hash);prepared.add(plan);
    return {plan,document,changedCategory:cat,globalRecomputed:['briefBullets','updatedAt'],roleStatus};
  },{paidAction:'brief.recompute',partial:true,budget:options.budget});}
  function commit(input,plan) {return guard.run('intel.briefCommit',input,async()=>{
    schema.fields(input,['requestId']);check(isIssued(plan)&&prepared.has(plan),'UNPREPARED_COMMIT');check(ports.clock.now()<plan.expiresAt,'EXPIRED');
    check(ports.store.snapshot().epoch===plan.expectedEpoch,'CONFLICT');return {plan};
  });}
  function excludeTheme(input) {return guard.run('intel.excludeTheme',input,async({now,actor})=>{
    schema.fields(input,['requestId','target','expectedVersion']);const snap=snapshotOf(ports),row=snap.rows.find(r=>r._id===input.target);check(row && row.version===input.expectedVersion,'CONFLICT');
    return {plan:atomicPlan({kind:'IntelManagementPlan',id:input.requestId,epoch:snap.epoch,reads:[readExpectation('intel',row._id,row,ports.hash)],mutations:[{table:'intel',id:row._id,operation:'PATCH',after:{themeExcluded:true}}],actor,createdAt:now},ports.hash)};
  });}
  function importItems(input) {return guard.run('intel.importItems',input,async()=>{check(false,'OWNER_ONLY_OFFLINE_TOOL');});}
  return Object.freeze({prepare,commit,excludeTheme,importItems});
}
module.exports={DISPOSITIONS,createManagementService,recomputeCategory};
