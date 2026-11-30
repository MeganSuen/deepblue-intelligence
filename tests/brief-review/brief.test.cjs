'use strict';
const {test,assert}=require('./test.cjs');
const {NOW,records,rig,seeded}=require('./fixtures.cjs');
const {resolveDate,dayRange,inputSnapshot,statsFor,shanghaiDate}=require('../../server/crawl-recovery/brief/snapshot.cjs');
const {score,candidates,rankedPool}=require('../../server/crawl-recovery/brief/scoring.cjs');
const {CATEGORIES}=require('../../server/crawl-recovery/brief/contracts.cjs');
const {executeProduction}=require('../../server/cloudbase-recovery/management/atomic.cjs');
test('date defaults to latest real intelligence day, without rewriting old dates to today',()=>{
  assert.equal(resolveDate(records()).date,'2026-09-20');const rows=records().map(r=>({...r,createdAt:'2026-08-13T20:00:00Z'}));assert.equal(resolveDate(rows).date,'2026-08-14');
});
test('UTC crossing does not prematurely change Shanghai date; Beijing crossing does',()=>{
  assert.equal(shanghaiDate('2026-09-19T23:59:59Z'),shanghaiDate('2026-09-20T00:00:00Z'));
  assert.equal(shanghaiDate('2026-09-19T15:59:59Z'),'2026-09-19');assert.equal(shanghaiDate('2026-09-19T16:00:00Z'),'2026-09-20');
  const range=dayRange('2026-09-20');assert.equal(range.start,Date.parse('2026-09-19T16:00:00Z'));assert.equal(range.end-range.start,86400000);
});
test('date resolver excludes mock, synthetic and even isMockData=false per frozen exists(false)',()=>{
  const rows=records().slice(0,4).map((r,i)=>({...r,createdAt:i?'2026-10-01T00:00:00Z':r.createdAt}));rows[1].isMockData=false;rows[2].mock=true;rows[3].synthetic=true;assert.equal(resolveDate(rows).date,'2026-09-20');
});
test('no real data, invalid dates, ambiguous timezone and real custody fail closed',()=>{
  assert.throws(()=>resolveDate([]),/NO_REAL_DATA/);assert.throws(()=>resolveDate(records().map(r=>({...r,isMockData:true}))),/NO_REAL_DATA/);
  for(const d of ['2026-02-30','2026-13-01','today'])assert.throws(()=>dayRange(d));
  assert.throws(()=>resolveDate([{...records()[0],createdAt:'2026-09-20T00:00:00'}]),/INVALID_TIME/);
  assert.throws(()=>resolveDate([{...records()[0],dataClass:'REAL'}]),/SYNTHETIC_REQUIRED/);
});
test('snapshot selects exact day, valid content only, excludes all forbidden featured flags',()=>{
  const rows=records();rows[0].createdAt='2026-09-19T15:59:59Z';rows[1].createdAt='2026-09-20T16:00:00Z';
  const snapshot=inputSnapshot(rows,{date:'2026-09-20'}),ids=snapshot.cards.map(r=>r._id);
  for(const i of [0,1,8,9,12,14,16,17])assert(!ids.includes(rows[i]._id));assert(Object.isFrozen(snapshot.cards));
  assert.throws(()=>inputSnapshot(rows,{complete:false}),/INCOMPLETE/);
});
test('legacy stats include excluded review/hidden/demoted rows, but no failed content/mock records',()=>{
  const out=inputSnapshot(records());assert.equal(out.stats.total,17);assert.equal(out.stats.byCategory.政策,8);assert.equal(out.stats.byCategory.同业,5);assert.equal(out.stats.byCategory.行业,4);
});
test('hot tracks retain duplicate occurrence semantics, generic threshold 8, stable ties and missing tags',()=>{
  const rows=[{category:'政策',industries:['A','A','B']},{category:'同业',industries:['B','C']},{category:'行业'},{category:'行业',industries:Array(8).fill('G')}];
  const result=statsFor(rows);assert.deepEqual(result.hotTracks,[{name:'A',count:2},{name:'B',count:2},{name:'C',count:1}]);assert.deepEqual(statsFor(rows.reverse()),result);
  assert.equal(statsFor([{category:'政策',industries:['A','B','C','D','E','F','G']}]).hotTracks.length,5);assert.deepEqual(statsFor([]).byCategory,{政策:0,同业:0,行业:0});
});
test('historical default scorer uses fixed clock, national/all roles/empty preference and no jitter',()=>{
  const row={...records()[0],importance:'normal',city:'全国',publishTime:NOW,industries:['人工智能']};
  assert.equal(score(row,NOW),95);assert.equal(score({...row,importance:'important'},NOW),135);
  assert.equal(score({...row,city:'上海'},NOW),79);assert.equal(score({...row,city:'江苏省'},NOW),80);
  assert.equal(score(row,NOW,{priorityIndustries:{人工智能:7}}),102);
  for(let i=0;i<30;i++)assert.equal(score(row,NOW),95);
});
test('scoring restores role, region, preference, priority max, age thresholds and theme penalties',()=>{
  const row={...records()[0],importance:'normal',city:'上海',publishTime:NOW,industries:['A','B']};
  assert.equal(score(row,NOW,{businessRole:'总行管理层',userCity:'上海',userIndustries:['A','B'],priorityIndustries:{A:2,B:6}}),119);
  assert.equal(score({...row,city:'合成外地'},NOW,{businessRole:'总行管理层'}),65);
  for(const [age,bonus] of [[1,15],[1.1,10],[3,10],[3.1,5],[7,5],[7.1,0]])assert.equal(score({...row,city:'',publishTime:NOW-age*86400000},NOW),60+bonus);
  const industry={...row,categoryL1:'行业',manualImport:true,industries:Array(8).fill('A')};assert.equal(score(industry,NOW,{themeMode:true})-score(industry,NOW),150);
});
test('candidate pool max10 and ties independent of input order; duplicate IDs rejected',()=>{
  const rows=Array.from({length:14},(_,i)=>({...records()[1],_id:'SYNTHETIC_X'+String(i).padStart(2,'0')}));
  const a=candidates(rows,'政策',NOW),b=candidates([...rows].reverse(),'政策',NOW);assert.equal(a.length,10);assert.deepEqual(a,b);assert.throws(()=>candidates([rows[0],rows[0]],'政策',NOW));
  for(const flag of ['rejected','isHidden','briefDemoted'])assert.throws(()=>candidates([{...rows[0],[flag]:true}],'政策',NOW),/INELIGIBLE/);
});
test('industry theme two representatives are a prefix, not a fabricated total-two cap',()=>{
  const rows=Array.from({length:12},(_,i)=>({...records()[19],_id:'SYNTHETIC_T'+i,industries:[i<4?'THEME':'OTHER'],importance:i<4?'normal':'important'}));
  const pool=candidates(rows,'行业',NOW,{themeIndustries:['THEME']});assert(pool.slice(0,2).every(r=>r.industries.includes('THEME')));assert.equal(pool.length,10);
  assert.equal(candidates(rows.slice(0,4),'行业',NOW,{themeIndustries:['THEME']}).length,4);
});
test('ranking accepts only unique integer indexes in candidate range with a bounded nonempty count',()=>{
  const rows=records().slice(0,8);assert.deepEqual(rankedPool(rows,[3,1]),[rows[3],rows[1]]);
  for(const value of [[],[1,1],[-1],[8],[0.2],['1'],null,[0,1,2,3,4,5,6,7,8,9,10]])assert.throws(()=>rankedPool(rows,value),/MALFORMED/);
});
test('end-to-end brief has exact historical schema, max10/top5, three independent synth and role outputs',async()=>{
  const r=rig(),out=await r.brief.generate({requestId:'generate'});assert(out.ok,JSON.stringify(out));
  assert.deepEqual(Object.keys(out.document).sort(),['date','stats','featured','pool','synthCards','briefBullets','updatedAt'].sort());assert(!('hotTracks' in out.document));
  for(const c of CATEGORIES){assert(out.document.featured[c].length<=5);assert(out.document.pool[c].length<=10);const a=out.document.synthCards[c].aiAnalysis;assert.equal(new Set(Object.values(a)).size,3);}
  for(const method of ['synthesizePolicy','synthesizePeer','synthesizeIndustry','analyzeManagement','analyzeResearcher','analyzeMarketing','generateBullets'])assert(r.semantic.calls.some(x=>x.method===method));
   for(const c of CATEGORIES){
    const roles=r.semantic.calls.filter(x=>x.method.startsWith('analyze') && x.input.category===c);
    assert.deepEqual(roles.map(x=>x.input.perspective),['总行管理层','研究员','营销团队']);
    for(const {input} of roles)assert.deepEqual(input.items.map(row=>row._id),out.document.featured[c]);
   }
  assert.equal(r.store.writes,0);assert.equal(out.plan.writesPermitted,false);assert.throws(()=>executeProduction(out.plan),/DENIED/);
});
for(const n of [0,1,2,3])test('bullets and empty categories: '+n+' active categories without padding',async()=>{
  const rows=n?records().filter(r=>CATEGORIES.slice(0,n).includes(r.categoryL1)):records().map(r=>({...r,rejected:true}));
  const r=rig('admin-A',rows),out=await r.brief.generate({requestId:'categories-'+n});assert(out.ok,JSON.stringify(out));
  for(const c of CATEGORIES){const active=out.document.featured[c].length>0;assert.equal(!!out.document.synthCards[c],active);assert.equal(!!out.document.briefBullets[c],active);}
  if(n===0)assert.equal(r.semantic.calls.length,0);
});
test('at most five candidates skip ranking and never fill to five',async()=>{
  const r=rig('admin-A',records().slice(0,2)),out=await r.brief.generate({requestId:'small'});assert(out.ok);assert.equal(out.document.featured.政策.length,2);assert(!r.semantic.calls.some(x=>x.method==='rankCategory'));
});
test('same ordered IDs still perform ranking before unchanged skip',async()=>{
  const r=await seeded(),out=await r.brief.generate({requestId:'same'});assert(out.ok&&out.skipped);assert.equal(r.semantic.calls[0].method,'rankCategory');assert(!r.semantic.calls.some(x=>x.method.startsWith('synthesize')));assert(!out.plan);
});
test('reordered same IDs do not skip; missing pool old schema upgrades; force bypasses skip',async()=>{
  for(const mode of ['reordered','old-schema','force']){const r=await seeded();if(mode==='reordered')r.store.briefs[0].document.featured.政策.reverse();if(mode==='old-schema')delete r.store.briefs[0].document.pool;
    const out=await r.brief.generate({requestId:'upgrade',...(mode==='force'?{force:true}:{})});assert(out.ok&&!out.skipped,mode);assert(out.plan);}
});
test('legacy new-schema skip compares featured order, not backup-only changes',async()=>{
  const r=await seeded();r.store.briefs[0].document.pool.政策.reverse();const out=await r.brief.generate({requestId:'backups'});assert(out.skipped);assert.equal(r.semantic.calls.filter(c=>c.method==='rankCategory').length,1);
});
for(const method of ['rankCategory','synthesizePolicy','synthesizePeer','synthesizeIndustry','generateBullets'])test(method+' provider failure creates no partial brief write plan',async()=>{
  const r=rig();r.semantic.overrides[method]=Error('synthetic');const before=r.store.snapshot(),out=await r.brief.generate({requestId:'failure'});assert(!out.ok&&!out.plan);assert.deepEqual(r.store.snapshot(),before);
});
for(const method of ['analyzeManagement','analyzeResearcher','analyzeMarketing'])test(method+' failure never copies another role into missing output',async()=>{
  const r=rig();r.semantic.overrides[method]=Error('synthetic');const out=await r.brief.generate({requestId:'role-error'});assert(!out.ok&&!out.plan);assert.equal(Object.values(out.roleStatus).filter(x=>x==='ERROR').length,1);assert.equal(Object.values(out.roleStatus).filter(x=>x==='SUCCESS').length,2);assert.equal(r.store.writes,0);
});
test('missing role text explicitly MISSING, never a successful copied analysis',async()=>{
  const r=rig();r.semantic.overrides.analyzeResearcher=x=>({perspective:x.perspective,text:'',sourceIds:x.items.map(i=>i._id)});const out=await r.brief.generate({requestId:'missing'});assert.equal(out.roleStatus.研究员,'MISSING');assert(!out.plan);
});
test('malformed model ranking is fail closed, never silently score fallback',async()=>{
  for(const keep of [[0,0],[99],[],[1.5],['0']]){const r=rig();r.semantic.overrides.rankCategory={keep};const out=await r.brief.generate({requestId:'bad-rank'});assert.equal(out.code,'MALFORMED_RANKING');assert(!out.plan);assert.equal(r.store.writes,0);}
});
test('synth contracts and bullets reject unsupported facts and references',async()=>{
  const r=rig();r.semantic.overrides.synthesizePolicy={title:'合成'};assert.equal((await r.brief.generate({requestId:'bad-synth'})).code,'SYNTH_CONTRACT_INVALID');
  const b=rig();b.semantic.overrides.generateBullets=x=>({bullets:Object.fromEntries(CATEGORIES.map(c=>[c,'合成'])),sourceIds:Object.fromEntries(CATEGORIES.map(c=>[c,['SYNTHETIC_09']]))});assert.equal((await b.brief.generate({requestId:'bad-bullets'})).code,'INVALID_CITATION');
});
test('atomic brief insert checks all inputs and rolls back a staged failure',async()=>{
  const r=rig(),out=await r.brief.generate({requestId:'atomic'}),before=r.store.snapshot();r.store.failAt='beforeCommit';await assert.rejects(r.store.simulate(out.plan),/COMMIT_FAILURE/);assert.deepEqual(r.store.snapshot(),before);
  r.store.failAt=null;r.store.rows[0].rejected=true;await assert.rejects(r.store.simulate(out.plan),/CONFLICT/);assert.equal(r.store.briefs.length,0);
});

test('industry ranking receives theme context and retains one available theme in top5',async()=>{
  const rows=Array.from({length:8},(_,i)=>({...records()[19],_id:'SYNTHETIC_THEME_'+i,industries:[i<2?'THEME':'OTHER']}));
  const r=rig('admin-A',rows,{themeIndustries:['THEME']}),out=await r.brief.generate({requestId:'theme-ok'});assert(out.ok);const rank=r.semantic.calls.find(x=>x.method==='rankCategory');assert.deepEqual(rank.input.themeIndustries,['THEME']);assert.equal(rank.input.contract.retainThemeInTop5WhenPresent,true);
  const bad=rig('admin-A',rows,{themeIndustries:['THEME']});bad.semantic.overrides.rankCategory={keep:[2,3,4,5,6,7]};const result=await bad.brief.generate({requestId:'theme-lost'});assert.equal(result.code,'THEME_DIVERSITY_INVALID');assert(!result.plan);
});

test('anonymous, unapproved and non-admin identities cannot dispatch brief models or create plans',async()=>{
  for(const [subject,code] of [[null,'IDENTITY_REQUIRED'],['unknown-A','NOT_AUTHORIZED'],['user-A','ADMIN_REQUIRED']]){
    const r=rig(subject),before=r.store.snapshot(),out=await r.brief.generate({requestId:'denied'});
    assert.equal(out.ok,false);assert.equal(out.code,code);assert.equal(out.plan,undefined);
    assert.equal(r.semantic.calls.length,0);assert.equal(r.security.effects.quotaReserves,0);
    assert.deepEqual(r.store.snapshot(),before);assert.equal(r.store.writes,0);
  }
  const r=rig(),out=await r.brief.generate({requestId:'claim',isAdmin:true});
  assert.equal(out.code,'INVALID_INPUT');assert.equal(out.plan,undefined);
  assert.equal(r.semantic.calls.length,0);assert.equal(r.security.effects.quotaReserves,0);
});
test('model budget exhaustion releases unused quota or closes the dispatched run without a write plan',async()=>{
  for(const [budget,dispatched] of [[{total:0},false],[{caps:{researcher:0}},true]]){
    const r=rig('admin-A',records(),{budget}),before=r.store.snapshot();
    const out=await r.brief.generate({requestId:'budget'});
    assert.equal(out.ok,false);assert.equal(out.code,'BUDGET_EXCEEDED');assert.equal(out.plan,undefined);
    assert.equal(r.semantic.calls.length>0,dispatched);
    assert.equal(r.semantic.calls.some(x=>x.method==='analyzeResearcher'),false);
    assert.deepEqual([...r.security.reservations.values()].map(row=>row.state),[dispatched?'COMMITTED':'RELEASED']);
    assert.deepEqual(r.store.snapshot(),before);assert.equal(r.store.writes,0);
  }
});
test('duplicate and rebound request IDs cannot dispatch again or produce another plan',async()=>{
  const r=rig(),input={requestId:'duplicate'},first=await r.brief.generate(input);
  assert.equal(first.ok,true);assert.ok(first.plan);
  const calls=r.semantic.calls.length,before=r.store.snapshot(),usage=[...r.security.usage.entries()];
  const duplicate=await r.brief.generate(input);
  assert.equal(duplicate.ok,false);assert.equal(duplicate.plan,undefined);
  const rebound=await r.brief.generate({...input,force:true});
  assert.equal(rebound.ok,false);assert.equal(rebound.code,'REPLAY_REJECTED');assert.equal(rebound.plan,undefined);
  assert.equal(r.semantic.calls.length,calls);assert.deepEqual([...r.security.usage.entries()],usage);
  assert.equal(r.security.reservations.size,1);assert.deepEqual(r.store.snapshot(),before);assert.equal(r.store.writes,0);
});
