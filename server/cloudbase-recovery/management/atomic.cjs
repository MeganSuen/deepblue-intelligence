'use strict';
const { check, freeze, hash, unique } = require('../../crawl-recovery/brief/contracts.cjs');
const issued=new WeakSet();
const KINDS=Object.freeze(['DailyBriefWritePlan','ReviewActionPlan','PartialBriefRecomputePlan','DeterministicRetagApplyPlan','IntelManagementPlan']);
function atomicPlan({kind,id,epoch,reads,mutations,actor,createdAt,expiresAt=createdAt+3600000,approvalHash=null}, hashPort) {
  check(KINDS.includes(kind) && Number.isSafeInteger(epoch) && epoch>=0,'ATOMIC_PLAN_INVALID');
  check(Array.isArray(reads) && Array.isArray(mutations) && mutations.length>0 && mutations.length<=1000,'ATOMIC_PLAN_INVALID');
  unique(mutations.map(m=>m.table+':'+m.id)); unique(reads.map(m=>m.table+':'+m.id));
  check(mutations.every(m=>['intel','brief'].includes(m.table) && reads.some(r=>r.table===m.table && r.id===m.id)),'ATOMIC_READSET_REQUIRED');
  const data={kind,atomicity:'ALL_OR_NOTHING',id,expectedEpoch:epoch,reads,mutations,audit:{actorCorrelationId:actor,createdAt},expiresAt,approvalHash,dataClass:'SYNTHETIC',writesPermitted:false};
  const result=freeze({...structuredClone(data),planHash:hash(hashPort,data)}); issued.add(result);return result;
}
function isIssued(plan) { return issued.has(plan) && plan.writesPermitted===false; }
function readExpectation(table,id,row,hashPort) { return {table,id,expectedVersion:row?.version ?? null,beforeHash:hash(hashPort,row ?? null),expectedState:row?.reviewStatus ?? null}; }
function executeProduction() { check(false,'PRODUCTION_EXECUTION_DENIED'); }
module.exports={atomicPlan,isIssued,readExpectation,executeProduction,KINDS};
