'use strict';
const { fixture: r2Fixture } = require('../auth-contracts/synthetic-ports.cjs');
const { createBusinessService } = require('../../server/cloudbase-recovery/business/engine.cjs');
const { check } = require('../../server/cloudbase-recovery/business/contracts.cjs');
const clone = value => structuredClone(value);
const {createHash}=require('node:crypto');
const wrap = value => ({ mode: 'SYNTHETIC', ...value });
const CASES = Object.freeze({
  tech: { entityType:'enterprise', entityName:'SYNTHETIC_TECH', confidence:0.95, worthy:true, sufficient:true, urgency:'high' },
  pr: { entityType:'enterprise', entityName:'SYNTHETIC_PR', confidence:0.9, worthy:false, sufficient:true, urgency:'low' },
  policy: { entityType:'none', entityName:null, confidence:0.8, worthy:true, sufficient:true, urgency:'medium' },
  investor: { entityType:'investor', entityName:'SYNTHETIC_INVESTOR', confidence:0.9, worthy:true, sufficient:true, urgency:'medium' },
  park: { entityType:'park', entityName:'SYNTHETIC_PARK', confidence:0.9, worthy:true, sufficient:true, urgency:'low' },
  insufficient: { entityType:'enterprise', entityName:'SYNTHETIC_UNCERTAIN', confidence:0.4, worthy:true, sufficient:false, urgency:'medium' }
});
function fixture(actor = 'user-A', options = {}) {
  const base = r2Fixture(actor); let now = Date.parse('2026-09-20T12:00:00Z'), selected = options.case || 'tech', tail = Promise.resolve();
  const calls = [], failures = {}, counters = { businessCommits:0, realModel:0, bocha:0, cloudReads:0, cloudWrites:0, realUserReads:0, smtp:0, sourceFetches:0 };
  const document = { title:'合成企业扩建事件', description:'合成公开事件说明', urgency:'urgent', products:['financing'], targetType:'企业', actionSuggestion:'核实公开事件及主体信息', action_suggestion:'核实公开事件及主体信息', deadlineHint:'本月内', park:'', subjectCompany:'SYNTHETIC_TECH', intelTitle:'合成技术事件', sourceSite:'', infoDate:'2026-09-20', hasChain:false, hasSasac:false, sourceIntelId:'intel-tech', source:'情报页', status:'pending', createdAt:'TRUSTED_SERVER_DATE_FUTURE' };
  const card = (id, extra = {}) => ({ id, title:'合成技术事件', text:'合成企业发布技术扩建事件，存在公开服务需求证据。', evidenceMarkers:['ev-event','ev-service'], infoDate:'2026-09-20', dataClass:'SYNTHETIC', published:true, ...extra });
  let snapshot = { dataClass:'SYNTHETIC', complete:true, epoch:0,
    profiles:['user-A','user-B','admin-A'].map(owner => ({ owner, version:0, display:{nickname:'合成用户',preferences:{city:'全国',industries:[],businessRole:'researcher'}} })),
    intel:[card('intel-tech'),card('intel-hidden',{isHidden:true}),card('intel-rejected',{rejected:true}),card('intel-deleted',{deleted:true})],
    conversations:[card('conversation-A',{owner:'user-A'}),card('conversation-B',{owner:'user-B'})],
    leads:['A','B'].map(x=>({id:'lead-'+x,owner:'user-'+x,version:0,deleted:false,createdAt:now,document:clone(document)})),
    todos:['A','B'].map(x=>({id:'todo-'+x,owner:'user-'+x,version:0,deleted:false,sourceLeadId:null,createdAt:now,document:{title:'合成跟进任务',description:'核实合成事件',targetOrg:'SYNTHETIC_TECH',targetContact:'',products:[],deadline:'',location:'',remark:'',related_lead_title:'',source:'手动创建',completed:false,createdAt:'TRUSTED_SERVER_DATE_FUTURE'}})),
    favorites:[],reads:[],feedback:[],ledger:[] };
  const ports = { ...base.ports, ids:wrap({forIntent:value=>'synthetic-'+createHash('sha256').update(JSON.stringify(value)).digest('hex')}), clock:wrap({now:()=>now}),
    store:wrap({snapshotSelf:async()=>{if(failures.store)throw Error('fixture');return clone(snapshot);}}),
    leadSemantic:wrap({
      recognizeSubject:async payload=>{calls.push({method:'recognizeSubject',payload:clone(payload)});if(failures.recognize)throw Error('fixture');const x=CASES[selected];return {entityType:x.entityType,entityName:x.entityName,confidence:x.confidence,evidenceMarkers:x.entityType==='none'?[]:['ev-event']};},
      assessWorthiness:async payload=>{calls.push({method:'assessWorthiness',payload:clone(payload)});if(failures.worthiness)throw Error('fixture');const x=CASES[selected];return {meaningfulEvent:x.worthy,actionableRelevance:x.worthy,evidenceSufficient:x.sufficient,evidenceMarkers:['ev-event','ev-service']};},
      draftLead:async payload=>{calls.push({method:'draftLead',payload:clone(payload)});if(failures.draft)throw Error('fixture');return {title:'合成服务跟进机会',description:'由两个合成证据支持的待核实服务机会',urgency:CASES[selected].urgency,services:[{category:options.service || 'financing',evidenceMarkers:['ev-service']}],actionSuggestion:{action:'verify_public_event',evidenceMarkers:['ev-event']},deadlineHint:options.deadlineHint,lifecycle:options.lifecycle || 'UNKNOWN'};}
    }),
    dictionaries:Object.fromEntries(['park','chain','sasac','investor'].map(name=>[name,wrap({lookup:async()=>selected===name || options.allDictionary ? [{id:'dict-'+name,label:'SYNTHETIC_'+name.toUpperCase(),evidenceMarkers:['ev-event'],dataClass:'SYNTHETIC'}] : []})]))
  };
  const business = createBusinessService({ports,mode:'SYNTHETIC'});
  async function commit(plan, fault) { const work = tail.then(async()=>{const result=await business.previewSyntheticCommit(plan,clone(snapshot));if(fault==='staged'||fault==='beforeCommit')throw Error('SYNTHETIC_TRANSACTION_FAILURE');snapshot=result.next;if(result.outcome!=='ALREADY_APPLIED')counters.businessCommits++;return clone(result.result);});tail=work.catch(()=>{});return work; }
  return { ...base, ports, business, calls, counters, failures, options, commit, get snapshot(){return clone(snapshot);}, change(fn){fn(snapshot);}, setTime(value){now=value;base.setTime(value);}, selectCase(value){check(Object.hasOwn(CASES,value));selected=value;}, now:()=>now };
}
const leadRequest = (overrides={}) => ({requestId:'generate-A',sourceType:'intel',sourceId:'intel-tech',...overrides});
const mutation = (overrides={}) => ({requestId:'mutation-A',targetId:'lead-A',expectedVersion:0,...overrides});
module.exports = { fixture, CASES, leadRequest, mutation, wrap };
