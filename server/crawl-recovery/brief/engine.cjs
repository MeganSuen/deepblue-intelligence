'use strict';
const { CATEGORIES, ROLES, check, unique, categoryOf, eligible, syntheticRows } = require('./contracts.cjs');
const { inputSnapshot } = require('./snapshot.cjs');
const { candidates, rankedPool } = require('./scoring.cjs');
const { synthesize, bulletsFor } = require('./semantic.cjs');
const { createGuard } = require('../../cloudbase-recovery/management/guard.cjs');
const { atomicPlan, readExpectation } = require('../../cloudbase-recovery/management/atomic.cjs');
const schema = require('../../cloudbase-recovery/security/schemas.cjs');
function snapshotOf(ports) {
  const snap=ports.store.snapshot(); check(snap?.dataClass==='SYNTHETIC' && snap.complete===true,'INCOMPLETE_SNAPSHOT'); syntheticRows(snap.rows);return snap;
}
function readsFor(snap,date,ports) {
  return [...snap.rows.map(r=>readExpectation('intel',r._id,r,ports.hash)),readExpectation('brief',date,snap.briefs.find(b=>b._id===date),ports.hash)];
}
function validateDocument(doc, rows) {
  check(Object.keys(doc).sort().join(',')===['date','stats','featured','pool','synthCards','briefBullets','updatedAt'].sort().join(','),'BRIEF_SCHEMA_INVALID');
  const map=new Map(rows.map(r=>[r._id,r])), all=[];
  for(const cat of CATEGORIES) {
    unique(doc.pool[cat],10); unique(doc.featured[cat],5);
    check(doc.featured[cat].every((id,i)=>doc.pool[cat][i]===id),'FEATURED_NOT_POOL_PREFIX');
    check(doc.pool[cat].every(id=>map.has(id) && eligible(map.get(id)) && categoryOf(map.get(id))===cat),'INELIGIBLE_REFERENCE'); all.push(...doc.pool[cat]);
    const card=doc.synthCards[cat];
    if(!doc.featured[cat].length) check(card===null && doc.briefBullets[cat]==='','EMPTY_CATEGORY_INVALID');
    else check(card && ['title','summary','detail'].every(k=>typeof card[k]==='string' && card[k]) && ROLES.every(r=>typeof card.aiAnalysis?.[r]==='string' && card.aiAnalysis[r]) && typeof doc.briefBullets[cat]==='string' && doc.briefBullets[cat], 'INCOMPLETE_BRIEF');
  }
  unique(all);
}
async function buildBrief(snapshot, previous, call, now, options = {}) {
  const { force } = options;
  const featured={},pool={};
  for(const cat of CATEGORIES) {
    const rows=candidates(snapshot.cards.filter(r=>categoryOf(r)===cat),cat,now,options);
    pool[cat]=rows.length>5?rankedPool(rows,(await call('rankCategory',{category:cat,candidates:rows,max:10,themeIndustries:options.themeIndustries||[],contract:{deduplicateSameEvent:true,retainThemeInTop5WhenPresent:cat==='行业'}})).keep):rows;
    featured[cat]=pool[cat].slice(0,5);
    if(cat==='行业' && rows.some(r=>(r.industries||[]).some(i=>(options.themeIndustries||[]).includes(i)))) check(featured[cat].some(r=>(r.industries||[]).some(i=>(options.themeIndustries||[]).includes(i))),'THEME_DIVERSITY_INVALID');
  }
  const ids=groups=>Object.fromEntries(CATEGORIES.map(c=>[c,groups[c].map(r=>r._id)]));
  const featuredIds=ids(featured), poolIds=ids(pool);
  // Legacy ordering: scoring + ranking ALWAYS precede the ordered-ID comparison.
  const old=previous;
  const unchanged=old?.featured && old?.pool && CATEGORIES.every(c=>Array.isArray(old.featured[c]) && old.featured[c].length===featuredIds[c].length && old.featured[c].every((id,i)=>id===featuredIds[c][i]));
  if(unchanged && !force) return {skipped:true,date:snapshot.date,stats:snapshot.stats,featured:featuredIds,pool:poolIds};
  const synthCards={},roleStatus={};
  for(const cat of CATEGORIES) {const result=await synthesize(cat,featured[cat],call,options);synthCards[cat]=result.card;roleStatus[cat]=result.roles;}
  const briefBullets=await bulletsFor(featured,synthCards,call);
  const document={date:snapshot.date,stats:snapshot.stats,featured:featuredIds,pool:poolIds,synthCards,briefBullets,updatedAt:{futureServerDate:true}};
  validateDocument(document,snapshot.cards);
  return {skipped:false,document,roleStatus};
}
function createBriefService(ports={}, options={}) {
  const guard=createGuard(ports);
  async function generate(input) {
    return guard.run('brief.ai',input,async({call,now,actor})=>{
      schema.fields(input,['requestId','date','force']); check(input.force===undefined || typeof input.force==='boolean');
      const snap=snapshotOf(ports), snapshot=inputSnapshot(snap.rows,{date:input.date,complete:snap.complete});
      const previous=snap.briefs.find(b=>b._id===snapshot.date)?.document;
      const result=await buildBrief(snapshot,previous,call,now,{...options,force:input.force});
      if(result.skipped) return result;
      const {document,roleStatus}=result;
      const plan=atomicPlan({kind:'DailyBriefWritePlan',id:input.requestId,epoch:snap.epoch,reads:readsFor(snap,snapshot.date,ports),mutations:[{table:'brief',id:snapshot.date,operation:'SET',after:document}],actor,createdAt:now},ports.hash);
      return {skipped:false,plan,document,roleStatus};
    },{budget:options.budget});
  }
  return Object.freeze({generate});
}
module.exports={createBriefService,snapshotOf,readsFor,validateDocument,buildBrief};
