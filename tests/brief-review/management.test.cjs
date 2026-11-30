'use strict';
const {test,assert}=require('./test.cjs');
const {rig,seeded,records,managementInput}=require('./fixtures.cjs');
const {REJECT_REASONS,reasons}=require('../../server/cloudbase-recovery/management/review.cjs');
const {DISPOSITIONS}=require('../../server/cloudbase-recovery/management/intel.cjs');
const request=(extra={})=>({requestId:'review',target:'SYNTHETIC_00',expectedVersion:0,expectedState:'pending',...extra});
test('review exact nine stable reason codes: valid, unknown, duplicate, empty, multiple',()=>{
  assert.equal(REJECT_REASONS.length,9);for(const code of REJECT_REASONS)assert.deepEqual(reasons([code]),[code]);assert.deepEqual(reasons([]),[]);assert.deepEqual(reasons(REJECT_REASONS),REJECT_REASONS);
  assert.throws(()=>reasons(['UNKNOWN']),/UNKNOWN/);assert.throws(()=>reasons([REJECT_REASONS[0],REJECT_REASONS[0]]),/DUPLICATE/);
});
test('keep preserves published/rejected fields and sets kept with trusted reviewedAt',async()=>{
  const r=rig();r.store.rows[0].published=false;const out=await r.review.plan('review.keep',request());assert(out.ok);const patch=out.plan.mutations[0].after;
  assert.deepEqual(Object.keys(patch).sort(),['reviewStatus','reviewedAt']);await r.store.simulate(out.plan);assert.equal(r.store.rows[0].published,false);assert.equal(r.store.rows[0].rejected,false);assert.equal(r.store.rows[0].reviewStatus,'kept');
});
test('reject/judge set plural reasons, rejected and reverse example without inventing approved',async()=>{
  for(const action of ['review.reject','review.judge']){const r=rig();const out=await r.review.plan(action,request({verdict:'rejected',rejectReasons:['DUPLICATE','LOW_QUALITY']}));assert(out.ok);const patch=out.plan.mutations[0].after;assert.equal(patch.reviewStatus,'rejected');assert.equal(patch.isReverseExample,true);assert.deepEqual(patch.rejectReasons,['DUPLICATE','LOW_QUALITY']);assert(!('rejectReason' in patch));assert(!('published' in patch));}
});
test('review disallows invented transitions, singular reason and client timestamps',async()=>{
  const r=rig();for(const extra of [{verdict:'approved'},{rejectReason:'DUPLICATE'},{reviewedAt:1}]){const out=await r.review.plan('review.judge',request(extra));assert(!out.ok&&!out.plan);}
  r.store.rows[0].reviewStatus='rejected';assert(!(await r.review.plan('review.keep',request({expectedState:'rejected'}))).ok);
});
test('review.list applies latest Shanghai day, published pending, search and pagination',async()=>{
  const r=rig();r.store.rows[0].createdAt='2026-09-18T20:00:00Z';const out=await r.review.list({requestId:'list',page:1,pageSize:2});assert(out.ok);assert.equal(out.list.length,2);assert(out.list.every(x=>x.reviewStatus==='pending'&&x._id!=='SYNTHETIC_00'));
  const query=await r.review.list({requestId:'search',keyword:'事项 6'});assert.equal(query.total,2);assert.equal(out.rejectStats.LOW_QUALITY,1);
});
for(const action of ['review.list','review.keep','review.reject','review.judge'])test(action+' requires R2 admin with zero mutation and zero semantic call',async()=>{
  for(const subject of [null,'user-A','unknown-A']){const r=rig(subject),before=r.store.snapshot();const out=action==='review.list'?await r.review.list({requestId:'denied'}):await r.review.plan(action,request());assert(!out.ok&&!out.plan);assert.deepEqual(r.store.snapshot(),before);assert.equal(r.semantic.calls.length,0);}
});
test('two concurrent review plans cannot overwrite; stale plan is CONFLICT',async()=>{
  const r=rig(),[keep,reject]=await Promise.all([r.review.plan('review.keep',request({requestId:'admin-one'})),r.review.plan('review.reject',request({requestId:'admin-two'}))]);assert(keep.ok&&reject.ok);
  const results=await Promise.allSettled([r.store.simulate(keep.plan),r.store.simulate(reject.plan)]);assert.equal(results.filter(x=>x.status==='fulfilled').length,1);assert.match(results.find(x=>x.status==='rejected').reason.message,/CONFLICT/);assert.equal(r.store.writes,1);
});
test('review plan rejects stale expected state/version and revoked admin at atomic boundary',async()=>{
  const r=rig();assert.equal((await r.review.plan('review.keep',request({expectedVersion:99}))).code,'CONFLICT');assert.equal((await r.review.plan('review.keep',request({expectedState:'kept'}))).code,'CONFLICT');
  const out=await r.review.plan('review.keep',request());r.security.users.get('admin-A').isAdmin=false;await assert.rejects(r.store.simulate(out.plan),/ADMIN_REQUIRED/);assert.equal(r.store.writes,0);
});
test('review rejection of an existing brief reference requires the atomic recompute path',async()=>{
  const r=await seeded(),id=r.store.briefs[0].document.featured.政策[0];const out=await r.review.plan('review.reject',request({target:id}));assert.equal(out.code,'BRIEF_RECOMPUTE_REQUIRED');
});
test('remove creates one atomic reject plus replacement plan, preserving global stats and other synth cards',async()=>{
  const r=await seeded(),input=managementInput(r),before=r.store.snapshot(),out=await r.management.prepare('intel.removeFromBrief',input);assert(out.ok,JSON.stringify(out));assert.equal(out.plan.mutations.length,2);assert.deepEqual(r.store.snapshot(),before);
  const doc=out.document;assert(!doc.pool.政策.includes(input.target));assert.equal(new Set(doc.featured.政策).size,doc.featured.政策.length);assert.equal(doc.featured.政策.length,5);assert.deepEqual(doc.stats,before.briefs[0].document.stats);assert.deepEqual(doc.synthCards.同业,before.briefs[0].document.synthCards.同业);
  assert(r.semantic.calls.some(x=>x.method==='generateBullets'));const bullets=r.semantic.calls.find(x=>x.method==='generateBullets');assert(!Object.values(bullets.input.featured).flat().some(x=>x._id===input.target));await r.store.simulate(out.plan);assert.equal(r.store.rows.find(x=>x._id===input.target).rejected,true);
});
test('backup replacement filters rejected/hidden/demoted, preserves order and allows pool exhaustion',async()=>{
  const r=await seeded(),input=managementInput(r),pool=r.store.briefs[0].document.pool.政策;
  for(const [i,flag]of ['rejected','isHidden','briefDemoted'].entries())r.store.rows.find(x=>x._id===pool[i+1])[flag]=true;
  const out=await r.management.prepare('intel.briefDemote',input);assert(out.ok,JSON.stringify(out));assert(out.document.featured.政策.length<5);assert.deepEqual(out.document.pool.政策,pool.filter((_,i)=>i>3));
});
test('duplicate backup IDs fail closed, with no business mutations',async()=>{
  const r=await seeded();r.store.briefs[0].document.pool.政策.push(r.store.briefs[0].document.pool.政策[0]);const before=r.store.snapshot(),out=await r.management.prepare('intel.briefDemote',managementInput(r));assert(!out.ok&&!out.plan);assert.deepEqual(r.store.snapshot(),before);
});
test('downgrade provider failure and failure between staged mutations cannot leave half writes',async()=>{
  const r=await seeded(),input=managementInput(r),before=r.store.snapshot();r.semantic.overrides.synthesizePolicy=Error('synthetic');const failed=await r.management.prepare('intel.briefDemote',input);assert(!failed.ok&&!failed.plan);assert.deepEqual(r.store.snapshot(),before);
  delete r.semantic.overrides.synthesizePolicy;const out=await r.management.prepare('intel.briefDemote',{...input,requestId:'retry-new'});assert(out.ok);r.store.failAt=1;await assert.rejects(r.store.simulate(out.plan),/COMMIT_FAILURE/);assert.deepEqual(r.store.snapshot(),before);
});
test('partial recompute updates one category and global bullets, reuses quota and produces no ranking',async()=>{
  const r=await seeded(),out=await r.management.prepare('intel.briefPrep',managementInput(r,{removeType:'recompute'}));assert(out.ok);assert.equal(out.plan.mutations.length,1);
  assert(!r.semantic.calls.some(x=>x.method==='rankCategory'||x.method==='synthesizePeer'||x.method==='synthesizeIndustry'));assert.equal(out.budget.stages.partialRecompute,5);assert.equal(r.security.effects.quotaReserves,2);
  const commit=await r.management.commit({requestId:'commit'},out.plan);assert(commit.ok);assert.equal(commit.plan,out.plan);assert.equal(r.store.writes,1);
});
test('briefCommit requires an issued prepared plan, rejects forged payload and stale store',async()=>{
  const r=await seeded(),out=await r.management.prepare('intel.briefDemote',managementInput(r));assert(out.ok);
  assert.equal((await r.management.commit({requestId:'bad'},structuredClone(out.plan))).code,'UNPREPARED_COMMIT');
  r.store.epoch++;assert.equal((await r.management.commit({requestId:'stale'},out.plan)).code,'CONFLICT');
});
test('all management actions reuse admin; historical import is owner-only offline and cannot insert',async()=>{
  assert.equal(DISPOSITIONS.importItems,'OWNER_ONLY_OFFLINE_TOOL');const r=rig();assert.equal((await r.management.importItems({requestId:'import'})).code,'OWNER_ONLY_OFFLINE_TOOL');
  const nonadmin=rig('user-A');for(const action of ['intel.removeFromBrief','intel.briefDemote','intel.briefPrep'])assert.equal((await nonadmin.management.prepare(action,{requestId:'blocked'})).code,'ADMIN_REQUIRED');
  assert.equal((await nonadmin.management.commit({requestId:'blocked'},{})).code,'ADMIN_REQUIRED');assert.equal((await nonadmin.management.excludeTheme({requestId:'blocked'})).code,'ADMIN_REQUIRED');assert.equal((await nonadmin.management.importItems({requestId:'blocked'})).code,'ADMIN_REQUIRED');assert.equal(nonadmin.semantic.calls.length,0);
});
test('excludeTheme is a versioned field-only plan; other category stale references abort recompute',async()=>{
  const r=rig(),out=await r.management.excludeTheme({requestId:'exclude',target:'SYNTHETIC_00',expectedVersion:0});assert(out.ok);assert.deepEqual(out.plan.mutations[0].after,{themeExcluded:true});
  const s=await seeded(),other=s.store.briefs[0].document.featured.同业[0];s.store.rows.find(r=>r._id===other).isHidden=true;const result=await s.management.prepare('intel.briefDemote',managementInput(s));assert.equal(result.code,'OTHER_CATEGORY_STALE');assert(!result.plan);
});

test('multiple brief dates referencing a target stop removal until a complete multi-brief plan exists',async()=>{
  const r=await seeded(),other=structuredClone(r.store.briefs[0]);other._id='2026-09-19';other.document.date=other._id;r.store.briefs.push(other);const before=r.store.snapshot();
  const out=await r.management.prepare('intel.removeFromBrief',managementInput(r));assert.equal(out.code,'MULTI_BRIEF_RECOMPUTE_REQUIRED');assert(!out.plan);assert.deepEqual(r.store.snapshot(),before);assert.equal(r.semantic.calls.length,0);
});
