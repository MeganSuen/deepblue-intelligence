'use strict';
const { check, freeze, hash, unique, validContent, CATEGORIES } = require('../../crawl-recovery/brief/contracts.cjs');
const { snapshotOf } = require('../../crawl-recovery/brief/engine.cjs');
const { policyStage2 } = require('../../crawl-recovery/workflow/stage2-policy.cjs');
const { peerStage2 } = require('../../crawl-recovery/workflow/stage2-peer.cjs');
const { industryStage2 } = require('../../crawl-recovery/workflow/stage2-industry.cjs');
const { tagging } = require('../../crawl-recovery/workflow/tagging.cjs');
const { createGuard } = require('./guard.cjs');
const { atomicPlan, readExpectation } = require('./atomic.cjs');
const schema=require('../security/schemas.cjs');
const RETAG_FIELDS=Object.freeze(['subject','subjectCompany','district','park','eventFingerprint','chainHits','sasacHits','industries','city','reportedCity','categoryL2']);
const project=row=>Object.fromEntries(RETAG_FIELDS.map(k=>[k,row[k]??null]));
async function planRetagFields(row,call,dictionary,options={}) {
  const article={title:row.title,content:(row.summary||'')+'\n'+(row.detail||'').split('【AI 分析')[0]};
  const context={id:row._id,article,sources:[],dictionaryContext:dictionary.context({...article,city:row.city})};
  const evaluate=({政策:policyStage2,同业:peerStage2,行业:industryStage2})[row.categoryL1];
  const extracted=await evaluate(context,call,dictionary);
  const tags=await tagging({...context,card:{title:row.title,summary:row.summary,detail:row.detail},extracted},call,dictionary);
  const industries=[...new Set([...extracted.industries,...(row.bochaCategory==='theme'?(row.industries||[]).filter(i=>(options.themeIndustries||[]).includes(i)):[])])];
  const afterFields={subject:extracted.subject,subjectCompany:tags.subjectCompany,district:tags.district,park:tags.park,eventFingerprint:tags.eventFingerprint,chainHits:tags.chainHits,sasacHits:tags.sasacHits,industries,city:extracted.city,reportedCity:extracted.reportedCity,categoryL2:extracted.categoryL2};
  check(Object.keys(afterFields).every(k=>RETAG_FIELDS.includes(k)),'RETAG_FIELD_DENIED');
  return afterFields;
}
function createRetagService(ports={},options={}) {
  const guard=createGuard(ports),plans=new WeakSet(),approvals=new WeakMap();
  function verify(plan,now) {
    check(plans.has(plan),'UNKNOWN_RETAG_PLAN');const {planHash,...body}=plan;
    check(planHash===hash(ports.hash,body),'PLAN_HASH_MISMATCH');check(now<plan.expiresAt,'EXPIRED');return plan;
  }
  function dryRun(input) {return guard.run('retag.dryRun',input,async({call,now})=>{
    schema.fields(input,['requestId','scope','ttlMs']);
    const ttl=input.ttlMs??3600000;check(Number.isInteger(ttl)&&ttl>0&&ttl<=3600000,'INVALID_EXPIRY');
    schema.fields(input.scope,['kind','ids','runId']);check(['all','ids','runId'].includes(input.scope.kind),'INVALID_SCOPE');
    if(input.scope.kind==='ids') {unique(input.scope.ids,20);check(input.scope.ids.length>0,'INVALID_SCOPE');input.scope.ids.forEach(schema.opaque);}
    if(input.scope.kind==='runId')schema.opaque(input.scope.runId);
    const snap=snapshotOf(ports);
    const selected=snap.rows.filter(r=>input.scope.kind==='all'||input.scope.kind==='ids'&&input.scope.ids.includes(r._id)||input.scope.kind==='runId'&&r.crawlRunId===input.scope.runId);
    if(input.scope.kind==='ids')check(selected.length===input.scope.ids.length,'INCOMPLETE_SCOPE');
    const rows=selected.filter(r=>validContent(r)&&!r.manualImport&&r.crawlRunId&&(r.summary?.trim()||r.detail?.trim())&&CATEGORIES.includes(r.categoryL1));
    check(rows.length>0&&rows.length<=20,'INVALID_SCOPE');
    check(ports.dictionary?.provenance?.knownSourceStatus==='SYNTHETIC','DICTIONARY_PORT_DENIED');
    const records=[];
    for(const row of rows) {
      const afterFields=await planRetagFields(row,call,ports.dictionary,options);
      records.push({target:row._id,expectedVersion:row.version,beforeHash:hash(ports.hash,row),before:project(row),afterFields});
    }
    const body={kind:'RetagPlan',planId:input.requestId,scope:structuredClone(input.scope),records,createdAt:now,expiresAt:now+ttl,dataClass:'SYNTHETIC',writesPermitted:false};
    const plan=freeze({...body,planHash:hash(ports.hash,body)});plans.add(plan);return {plan,skipped:selected.length-rows.length};
  },{budget:options.budget});}
  function approve(input,plan) {return guard.run('retag.apply',input,async({now,actor})=>{
    schema.fields(input,['requestId','exactPlanHash','humanDecision']);verify(plan,now);
    check(input.humanDecision==='APPROVE' && input.exactPlanHash===plan.planHash,'EXPLICIT_EXACT_HASH_APPROVAL_REQUIRED');
    check(!ports.store.hasReplay(plan.planId),'REPLAY_REJECTED');
    const approval=freeze({kind:'RetagApproval',id:input.requestId,planHash:plan.planHash,actorCorrelationId:actor,approvedAt:now,expiresAt:plan.expiresAt,dataClass:'SYNTHETIC'});
    approvals.set(approval,plan);return {approval};
  });}
  function apply(input,plan,approval) {return guard.run('retag.apply',input,async({now,actor})=>{
    schema.fields(input,['requestId']);verify(plan,now);
    check(approvals.get(approval)===plan && approval.planHash===plan.planHash,'APPROVAL_MISMATCH');
    check(now<approval.expiresAt,'EXPIRED');check(!ports.store.hasReplay(plan.planId),'REPLAY_REJECTED');
    const snap=snapshotOf(ports),reads=[],mutations=[];
    for(const rec of plan.records) {
      const row=snap.rows.find(r=>r._id===rec.target);
      check(row && row.version===rec.expectedVersion && hash(ports.hash,row)===rec.beforeHash,'CONFLICT');
      check(Object.keys(rec.afterFields).length===RETAG_FIELDS.length && Object.keys(rec.afterFields).every(k=>RETAG_FIELDS.includes(k)),'RETAG_FIELD_DENIED');
      reads.push(readExpectation('intel',row._id,row,ports.hash));mutations.push({table:'intel',id:row._id,operation:'PATCH',after:rec.afterFields});
    }
    return {plan:atomicPlan({kind:'DeterministicRetagApplyPlan',id:plan.planId,epoch:snap.epoch,reads,mutations,actor,createdAt:now,expiresAt:plan.expiresAt,approvalHash:plan.planHash},ports.hash)};
  });}
  return Object.freeze({dryRun,approve,apply});
}
module.exports={RETAG_FIELDS,createRetagService,planRetagFields};
