'use strict';
const { check, freeze, unique, timestamp, realCandidate } = require('../../crawl-recovery/brief/contracts.cjs');
const { dayRange, shanghaiDate } = require('../../crawl-recovery/brief/snapshot.cjs');
const { createGuard } = require('./guard.cjs');
const { atomicPlan, readExpectation } = require('./atomic.cjs');
const { snapshotOf } = require('../../crawl-recovery/brief/engine.cjs');
const schema=require('../security/schemas.cjs');
// Stable codes, in the exact ordinal order of frozen R:7-17. No private explanatory text.
const REJECT_REASONS=Object.freeze(['NOT_TECH_RELATED','FACT_DISTORTION','MISCLASSIFIED','POOR_AI_WRITING','DUPLICATE','LOW_QUALITY','OUT_OF_REGION','LOW_MATERIALITY','UNRELIABLE_SOURCE']);
function reasons(values=[]) { unique(values,9);check(values.every(r=>REJECT_REASONS.includes(r)),'UNKNOWN_REJECT_REASON');return [...values]; }
function reviewPatch(row, transition, values, now) {
  check(['pending','kept','rejected'].includes(row.reviewStatus),'INVALID_REVIEW_STATE');
  check((transition==='kept' && row.reviewStatus==='pending' && row.rejected!==true) || (transition==='rejected' && ['pending','kept'].includes(row.reviewStatus)), 'INVALID_REVIEW_TRANSITION');
  if(transition==='kept') return {reviewStatus:'kept',reviewedAt:now};
  return {reviewStatus:'rejected',reviewedAt:now,rejected:true,isReverseExample:true,rejectReasons:reasons(values)};
}
function createReviewService(ports={}) {
  const guard=createGuard(ports);
  function plan(action,input) { return guard.run(action,input,async({now,actor})=>{
    check(['review.keep','review.reject','review.judge'].includes(action),'ACTION_NOT_ALLOWED');
    schema.fields(input,['requestId','target','expectedVersion','expectedState','rejectReasons','verdict']);
    schema.opaque(input.target);schema.version(input.expectedVersion);
    if(action==='review.judge') check(input.verdict==='rejected','INVALID_VERDICT');
    const snap=snapshotOf(ports),row=snap.rows.find(r=>r._id===input.target);check(row && realCandidate(row),'TARGET_NOT_FOUND');
    check(row.version===input.expectedVersion && row.reviewStatus===input.expectedState,'CONFLICT');
    const transition=action==='review.keep'?'kept':'rejected';
    if(transition==='rejected') check(!snap.briefs.some(b=>Object.values(b.document.pool || {}).some(ids=>ids.includes(row._id))),'BRIEF_RECOMPUTE_REQUIRED');
    const patch=reviewPatch(row,transition,input.rejectReasons,now);
    return {plan:atomicPlan({kind:'ReviewActionPlan',id:input.requestId,epoch:snap.epoch,reads:[readExpectation('intel',row._id,row,ports.hash)],mutations:[{table:'intel',id:row._id,operation:'PATCH',after:patch,requestedTransition:transition}],actor,createdAt:now},ports.hash)};
  });}
  function list(input) { return guard.run('review.list',input,async()=>{
    schema.fields(input,['requestId','page','pageSize','keyword']);const page=input.page??1,size=input.pageSize??10,keyword=input.keyword??'';
    check(Number.isInteger(page)&&page>=1&&Number.isInteger(size)&&size>=1&&size<=100&&typeof keyword==='string'&&keyword.length<=100,'INVALID_LIST_INPUT');
    const rows=snapshotOf(ports).rows.filter(r=>r.recordKind==='INTELLIGENCE' && r.isMockData!==true && !r.synthetic && !r.mock);
    if(!rows.length) return {list:[],total:0,stats:{pending:0,reviewed:0},rejectStats:{}};
    const start=dayRange(shanghaiDate(Math.max(...rows.map(r=>timestamp(r.createdAt))))).start;
    const today=rows.filter(r=>timestamp(r.createdAt)>=start),kw=keyword.trim().toLowerCase();
    const selected=today.filter(r=>r.reviewStatus==='pending' && r.published===true && [r.title,r.summary,r.detail,r.sourcesDisplay,r.source,...(r.sources||[]).map(s=>s.name)].some(v=>String(v||'').toLowerCase().includes(kw))).sort((a,b)=>timestamp(b.createdAt)-timestamp(a.createdAt) || a._id.localeCompare(b._id));
    const rejectStats=Object.fromEntries(REJECT_REASONS.map(r=>[r,0]));for(const r of today.filter(r=>r.reviewStatus==='rejected'))for(const code of r.rejectReasons||[]) if(Object.hasOwn(rejectStats,code))rejectStats[code]++;
    return freeze({list:selected.slice((page-1)*size,page*size).map(r=>({_id:r._id,version:r.version,reviewStatus:r.reviewStatus})),total:selected.length,stats:{pending:selected.length,reviewed:today.filter(r=>r.reviewStatus!=='pending').length},rejectStats});
  });}
  return Object.freeze({plan,list});
}
module.exports={REJECT_REASONS,reasons,reviewPatch,createReviewService};
