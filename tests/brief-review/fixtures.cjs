'use strict';
const crypto=require('node:crypto');
const {fixture}=require('../auth-contracts/synthetic-ports.cjs');
const {CATEGORIES,check,hash}=require('../../server/crawl-recovery/brief/contracts.cjs');
const {METHODS,SYNTH_CONTRACTS}=require('../../server/crawl-recovery/brief/semantic.cjs');
const {isIssued}=require('../../server/cloudbase-recovery/management/atomic.cjs');
const {createSyntheticDictionary}=require('../../server/crawl-recovery/dictionary/interface.cjs');
const dict=require('../../server/crawl-recovery/dictionary/synthetic-fixtures.cjs');
const NOW=Date.parse('2026-09-20T04:00:00Z');
function records(){return Array.from({length:20},(_,i)=>{
  const category=i<9?'政策':i<14?'同业':'行业';
  const row={_id:'SYNTHETIC_'+String(i).padStart(2,'0'),version:0,dataClass:'SYNTHETIC',recordKind:'INTELLIGENCE',contentPassed:true,categoryL1:category,category,
    title:'合成测试事项 '+i,summary:'仅供离线测试的虚构摘要 '+i,detail:'仅供离线测试的虚构事实 '+i,
    importance:i%3===0?'important':'normal',industries:[['集成电路','人工智能','生物医药'][i%3]],city:['全国','上海','北京','苏州'][i%4],
    createdAt:'2026-09-20T01:00:00Z',publishTime:'2026-09-19T01:00:00Z',published:true,rejected:false,isHidden:false,reviewStatus:'pending',crawlRunId:'SYNTHETIC_RUN'};
  if(i===7)row.title='合成测试事项 6';if(i===8)row.qualityFailed=true;
  if(i===9)Object.assign(row,{rejected:true,reviewStatus:'rejected',rejectReasons:['LOW_QUALITY']});
  if(i===10)row.reviewStatus='kept';if(i===12)row.isHidden=true;if(i===14)row.briefDemoted=true;
  if(i===16)row.isMockData=true;if(i===17)row.synthetic=true;if(i===18)row.industries=Array.from({length:8},(_,n)=>'合成行业'+n);
  return row;
});}
const hashPort={mode:'SYNTHETIC',digest:value=>crypto.createHash('sha256').update(value).digest('hex')};
class FakeSemantic {
  constructor(){this.mode='SYNTHETIC';this.calls=[];this.overrides={};}
  async respond(method,input){this.calls.push({method,input:structuredClone(input)});
    if(Object.hasOwn(this.overrides,method)){const value=this.overrides[method];if(value instanceof Error)throw value;return typeof value==='function'?value(input):structuredClone(value);}
    if(method==='rankCategory')return {keep:input.candidates.map((_,i)=>i)};
    if(method.startsWith('synthesize')) {const c=SYNTH_CONTRACTS[input.category];return {title:'合成'+c.name,summary:'合成类别摘要',detail:'合成类别事实',facts:Object.fromEntries(c.facts.map(k=>[k,'合成事实 '+k])),assessment:Object.fromEntries(c.checks.map(k=>[k,true])),sourceIds:input.items.map(r=>r._id)};}
    if(method.startsWith('analyze'))return {text:'合成独立视角 '+method,perspective:input.perspective,sourceIds:input.items.map(r=>r._id)};
    if(method==='generateBullets')return {bullets:Object.fromEntries(CATEGORIES.map(c=>[c,input.synthCards[c]&&input.featured[c].length?'合成要点 '+c:''])),sourceIds:Object.fromEntries(CATEGORIES.map(c=>[c,input.synthCards[c]?input.featured[c].map(r=>r._id):[]]))};
    if(method.startsWith('evaluate')) {const cat=method.includes('Policy')?'政策':method.includes('Peer')?'同业':'行业';const keys=cat==='政策'?['policyAction','technologyFinanceRelevance','scopeSupported']:cat==='同业'?['bankAction','technologyFinanceRelevance','observableMechanism']:['materialEvent','technologyChainRelevance','scopeSupported'];return {relevant:true,subject:cat==='政策'?'政府':cat==='同业'?'银行':'企业',categoryL2:cat==='政策'?'科技政策':cat==='同业'?'产品发布':'集成电路·技术突破',industries:['集成电路'],city:'上海',assessment:Object.fromEntries(keys.map(k=>[k,true]))};}
    if(method==='generateTags')return {subjectCompany:'合成芯源公司',district:'',park:'',eventFingerprint:'SYNTHETIC_EVENT_'+input.id};
    throw Error('UNSCRIPTED_METHOD');
  }
}
for(const method of Object.keys(METHODS))FakeSemantic.prototype[method]=function(input){return this.respond(method,input);};
class SyntheticAtomicStore {
  constructor(rows,security){this.mode='SYNTHETIC';this.rows=structuredClone(rows);this.briefs=[];this.epoch=0;this.replays=new Set();this.security=security;this.failAt=null;this.writes=0;this.complete=true;}
  snapshot(){return structuredClone({dataClass:'SYNTHETIC',complete:this.complete,epoch:this.epoch,rows:this.rows,briefs:this.briefs});}
  hasReplay(id){return this.replays.has(id);}
  async simulate(plan){
    // No await in the critical section: all validation and staging precede the only commit.
    check(isIssued(plan),'UNISSUED_PLAN');
    const admin=this.security.users.get('admin-A');check(admin?.authorization==='AUTHORIZED'&&admin?.isAdmin===true,'ADMIN_REQUIRED');
    check(plan.audit.actorCorrelationId==='corr-C','ACTOR_MISMATCH');
    check(!this.replays.has(plan.id),'REPLAY_REJECTED');check(this.security.ports.clock.now()<plan.expiresAt,'EXPIRED');check(plan.expectedEpoch===this.epoch,'CONFLICT');
    for(const read of plan.reads){const row=(read.table==='intel'?this.rows:this.briefs).find(r=>r._id===read.id);
      check((row?.version??null)===read.expectedVersion && hash(hashPort,row??null)===read.beforeHash && (row?.reviewStatus??null)===read.expectedState,'CONFLICT');}
    const nextRows=structuredClone(this.rows),nextBriefs=structuredClone(this.briefs);
    plan.mutations.forEach((m,i)=>{check(this.failAt!==i,'SYNTHETIC_COMMIT_FAILURE');const table=m.table==='intel'?nextRows:nextBriefs,index=table.findIndex(r=>r._id===m.id),old=table[index];
      const next=m.table==='brief'?{_id:m.id,version:(old?.version??-1)+1,document:structuredClone(m.after)}:{...old,...structuredClone(m.after),version:old.version+1};
      if(index<0)table.push(next);else table[index]=next;
    });check(this.failAt!=='beforeCommit','SYNTHETIC_COMMIT_FAILURE');
    this.rows=nextRows;this.briefs=nextBriefs;this.epoch++;this.replays.add(plan.id);this.writes+=plan.mutations.length;
    return {simulation:true,writesPermitted:false};
  }
}
function rig(subject='admin-A',rows=records(),options={}) {
  const security=fixture(subject);security.setTime(NOW);const semantic=new FakeSemantic(),store=new SyntheticAtomicStore(rows,security);
  const ports={...security.ports,store,semantic,hash:hashPort,dictionary:createSyntheticDictionary(dict)};
  return {security,ports,store,semantic,
    brief:require('../../server/crawl-recovery/brief/engine.cjs').createBriefService(ports,options),
    review:require('../../server/cloudbase-recovery/management/review.cjs').createReviewService(ports),
    management:require('../../server/cloudbase-recovery/management/intel.cjs').createManagementService(ports,options),
    retag:require('../../server/cloudbase-recovery/management/retag.cjs').createRetagService(ports,options)
  };
}
async function seeded(options={}){const r=rig('admin-A',records(),options),out=await r.brief.generate({requestId:'seed'});check(out.ok,'SEED_FAILED');await r.store.simulate(out.plan);r.semantic.calls=[];return r;}
function managementInput(r,extra={}){
  const brief=r.store.briefs[0];
  const id=brief.document.featured.政策[0],row=r.store.rows.find(row=>row._id===id);
  return {requestId:'manage',date:brief._id,category:'政策',target:id,expectedVersion:row.version,expectedBriefVersion:brief.version,...extra};
}
module.exports={NOW,records,hashPort,FakeSemantic,SyntheticAtomicStore,rig,seeded,managementInput};
