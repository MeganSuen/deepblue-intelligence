'use strict';
const {test,assert}=require('./test.cjs');
const {rig,seeded,managementInput,NOW,hashPort}=require('./fixtures.cjs');
const {RETAG_FIELDS}=require('../../server/cloudbase-recovery/management/retag.cjs');
const {canonical}=require('../../server/crawl-recovery/brief/contracts.cjs');
const dry=(extra={})=>({requestId:'retag-plan',scope:{kind:'ids',ids:['SYNTHETIC_00','SYNTHETIC_10','SYNTHETIC_19']},...extra});
async function approved(r){const d=await r.retag.dryRun(dry());assert(d.ok,JSON.stringify(d));const a=await r.retag.approve({requestId:'approval',humanDecision:'APPROVE',exactPlanHash:d.plan.planHash},d.plan);assert(a.ok);return {plan:d.plan,approval:a.approval};}
test('retag dry-run reuses three R1 Stage2 and Tag validators; allowed nine fields only',async()=>{
  const r=rig(),before=r.store.snapshot(),out=await r.retag.dryRun(dry());assert(out.ok,JSON.stringify(out));assert.deepEqual(r.store.snapshot(),before);assert.equal(out.plan.records.length,3);
  for(const rec of out.plan.records){assert.deepEqual(Object.keys(rec.afterFields).sort(),[...RETAG_FIELDS].sort());for(const k of ['title','summary','detail','published','rejected'])assert(!(k in rec.afterFields));assert(rec.beforeHash&&rec.expectedVersion===0);}
  for(const method of ['evaluatePolicyStage2','evaluatePeerStage2','evaluateIndustryStage2'])assert(r.semantic.calls.some(x=>x.method===method));assert.equal(r.semantic.calls.filter(x=>x.method==='generateTags').length,3);
});
test('retag rejects failed Stage2 and malformed Tags instead of producing a partial plan',async()=>{
  for(const method of ['evaluatePeerStage2','generateTags']){const r=rig();r.semantic.overrides[method]={relevant:false};const out=await r.retag.dryRun(dry());assert(!out.ok&&!out.plan);assert.equal(r.store.writes,0);}
});
test('retag eligibility excludes mock, manual import, missing crawlRunId/card and unknown scope IDs',async()=>{
  const r=rig();r.store.rows[0].manualImport=true;r.store.rows[10].crawlRunId='';r.store.rows[19].summary='';r.store.rows[19].detail='';assert(!(await r.retag.dryRun(dry())).ok);
  const s=rig();assert.equal((await s.retag.dryRun(dry({scope:{kind:'ids',ids:['SYNTHETIC_MISSING']}}))).code,'INCOMPLETE_SCOPE');
});
test('theme retag preserves original configured theme tags and retains body untouched',async()=>{
  const r=rig('admin-A',undefined,{themeIndustries:['人工智能']});r.store.rows[0].bochaCategory='theme';r.store.rows[0].industries=['人工智能'];const out=await r.retag.dryRun(dry());assert(out.ok);assert.deepEqual(out.plan.records[0].afterFields.industries,['集成电路','人工智能']);
});
test('plan hashes are canonical, bind scope/version/before/after/times, and detect copied mutation',async()=>{
  assert.equal(canonical({b:1,a:2}),canonical({a:2,b:1}));const r=rig(),out=await r.retag.dryRun(dry());const {planHash,...body}=out.plan;assert.equal(planHash,hashPort.digest(canonical(body)));
  for(const key of ['scope','records','createdAt','expiresAt'])assert.notEqual(planHash,hashPort.digest(canonical({...body,[key]:null})));
  const forged=structuredClone(out.plan);forged.records[0].afterFields.city='北京';assert.equal((await r.retag.approve({requestId:'tamper',humanDecision:'APPROVE',exactPlanHash:forged.planHash},forged)).code,'UNKNOWN_RETAG_PLAN');
});
test('waiting three seconds never grants human approval',async()=>{
  const r=rig(),out=await r.retag.dryRun(dry());r.security.setTime(NOW+3001);const apply=await r.retag.apply({requestId:'apply'},out.plan,undefined);assert.equal(apply.code,'APPROVAL_MISMATCH');assert.equal(r.store.writes,0);
});
test('approval requires exact hash and explicit decision, cannot approve A then apply B',async()=>{
  const r=rig(),a=await approved(r),b=await r.retag.dryRun(dry({requestId:'retag-B'}));assert(b.ok);
  assert.equal((await r.retag.apply({requestId:'apply'},b.plan,a.approval)).code,'APPROVAL_MISMATCH');
  assert.equal((await r.retag.approve({requestId:'wrong',humanDecision:'APPROVE',exactPlanHash:'0'.repeat(64)},a.plan)).code,'EXPLICIT_EXACT_HASH_APPROVAL_REQUIRED');
  assert.equal((await r.retag.approve({requestId:'wait',exactPlanHash:a.plan.planHash},a.plan)).code,'EXPLICIT_EXACT_HASH_APPROVAL_REQUIRED');
});
test('deterministic apply has zero semantic calls and commits approved afterFields atomically',async()=>{
  const r=rig(),a=await approved(r),calls=r.semantic.calls.length,before=r.store.snapshot();for(const method of Object.keys(r.semantic.constructor.prototype))r.semantic.overrides[method]=Error('NO_APPLY_AI');
  const out=await r.retag.apply({requestId:'apply'},a.plan,a.approval);assert(out.ok);assert.equal(r.semantic.calls.length,calls);assert.deepEqual(r.store.snapshot(),before);await r.store.simulate(out.plan);assert.equal(r.semantic.calls.length,calls);
  for(const rec of a.plan.records){const row=r.store.rows.find(x=>x._id===rec.target);for(const k of RETAG_FIELDS)assert.deepEqual(row[k],rec.afterFields[k]);const old=before.rows.find(x=>x._id===rec.target);for(const k of ['title','summary','detail'])assert.equal(row[k],old[k]);}
});
test('expired approval/plan rejected before planning and again before atomic commit',async()=>{
  const r=rig(),a=await approved(r),out=await r.retag.apply({requestId:'apply'},a.plan,a.approval);r.security.setTime(a.plan.expiresAt);assert.equal((await r.retag.apply({requestId:'late'},a.plan,a.approval)).code,'EXPIRED');await assert.rejects(r.store.simulate(out.plan),/EXPIRED/);assert.equal(r.store.writes,0);
});
test('stale retag version or before hash stops all records, never partial apply',async()=>{
  for(const field of ['version','title']){const r=rig(),a=await approved(r);r.store.rows[10][field]=field==='version'?1:'合成变更';const before=r.store.snapshot(),out=await r.retag.apply({requestId:'stale'},a.plan,a.approval);assert.equal(out.code,'CONFLICT');assert.deepEqual(r.store.snapshot(),before);}
});
test('retag replay is rejected, including duplicate planned applies and reapproval',async()=>{
  const r=rig(),a=await approved(r),one=await r.retag.apply({requestId:'one'},a.plan,a.approval),two=await r.retag.apply({requestId:'two'},a.plan,a.approval);assert(one.ok&&two.ok);await r.store.simulate(one.plan);await assert.rejects(r.store.simulate(two.plan),/REPLAY_REJECTED/);
  assert.equal((await r.retag.apply({requestId:'three'},a.plan,a.approval)).code,'REPLAY_REJECTED');assert.equal((await r.retag.approve({requestId:'again',humanDecision:'APPROVE',exactPlanHash:a.plan.planHash},a.plan)).code,'REPLAY_REJECTED');
});
test('failure on final retag record changes neither any record nor replay ledger',async()=>{
  const r=rig(),a=await approved(r),out=await r.retag.apply({requestId:'apply'},a.plan,a.approval),before=r.store.snapshot();r.store.failAt=2;await assert.rejects(r.store.simulate(out.plan),/COMMIT_FAILURE/);assert.deepEqual(r.store.snapshot(),before);assert.equal(r.store.hasReplay(a.plan.planId),false);
});
test('identity/auth/admin/quota failure precedes any brief or retag semantic call',async()=>{
  for(const subject of [null,'unknown-A','user-A']){const r=rig(subject);assert(!(await r.brief.generate({requestId:'denied'})).ok);assert(!(await r.retag.dryRun(dry())).ok);assert.equal(r.semantic.calls.length,0);assert.equal(r.security.effects.quotaReserves,0);}
  for(const failure of ['identity','authorization','quota']){const r=rig();r.security.failures[failure]=true;assert(!(await r.brief.generate({requestId:'failure'})).ok);assert.equal(r.semantic.calls.length,0);}
});
test('quota insufficient for brief.ai, brief.recompute, retag.dryRun causes zero semantic calls',async()=>{
  for(const kind of ['brief','partial','retag']){const r=kind==='partial'?await seeded():rig();const window='2026-09-20';r.security.usage.set(JSON.stringify(['admin-A',window,'standard']),50);r.semantic.calls=[];
    const out=kind==='brief'?await r.brief.generate({requestId:'quota'}):kind==='partial'?await r.management.prepare('intel.briefDemote',managementInput(r)):await r.retag.dryRun(dry());assert.equal(out.code,'QUOTA_EXCEEDED');assert.equal(r.semantic.calls.length,0);assert(!out.plan);}
});
test('dispatch revocation and replay cannot purchase another semantic call',async()=>{
  const r=rig();const snap=r.store.snapshot.bind(r.store);r.store.snapshot=()=>{r.security.users.get('admin-A').isAdmin=false;return snap();};assert.equal((await r.brief.generate({requestId:'revoke'})).code,'ADMIN_REQUIRED');assert.equal(r.semantic.calls.length,0);
  const s=rig();assert((await s.brief.generate({requestId:'repeat'})).ok);const calls=s.semantic.calls.length;assert(!(await s.brief.generate({requestId:'repeat'})).ok);assert.equal(s.semantic.calls.length,calls);
});
for(const stage of ['ranking','categorySynth','management','researcher','marketing','bullets'])test('stage budget cap '+stage+' prevents a partial write plan and does not retry',async()=>{
  const r=rig('admin-A',undefined,{budget:{caps:{[stage]:0}}}),out=await r.brief.generate({requestId:'budget'});assert.equal(out.code,'BUDGET_EXCEEDED');assert(!out.plan);assert.equal(r.store.writes,0);
});
test('total run, partial recompute and retag budgets are bounded',async()=>{
  const r=rig('admin-A',undefined,{budget:{total:1}}),out=await r.brief.generate({requestId:'total'});assert.equal(out.code,'BUDGET_EXCEEDED');assert.equal(r.semantic.calls.length,1);
  const s=await seeded();const management=require('../../server/cloudbase-recovery/management/intel.cjs').createManagementService(s.ports,{budget:{caps:{partialRecompute:0}}});s.semantic.calls=[];assert.equal((await management.prepare('intel.briefDemote',managementInput(s))).code,'BUDGET_EXCEEDED');assert.equal(s.semantic.calls.length,0);
  const t=rig('admin-A',undefined,{budget:{caps:{retagDryRun:1}}});assert.equal((await t.retag.dryRun(dry())).code,'BUDGET_EXCEEDED');assert.equal(t.semantic.calls.length,1);
});

test('retag approval and apply both require R2 admin before inspecting capabilities',async()=>{
  const r=rig('user-A');assert.equal((await r.retag.approve({requestId:'approve'},{})).code,'ADMIN_REQUIRED');assert.equal((await r.retag.apply({requestId:'apply'},{},{})).code,'ADMIN_REQUIRED');assert.equal(r.semantic.calls.length,0);assert.equal(r.store.writes,0);
});
test('retag record changes after apply planning are caught at final atomic CAS',async()=>{
  const r=rig(),a=await approved(r),out=await r.retag.apply({requestId:'plan'},a.plan,a.approval);r.store.rows[10].city='深圳';const before=r.store.snapshot();await assert.rejects(r.store.simulate(out.plan),/CONFLICT/);assert.deepEqual(r.store.snapshot(),before);
});
test('client identity assertions cannot influence any R3 management or paid action',async()=>{
  const r=rig();for(const claim of [{isAdmin:true},{nested:{openid:'synthetic-client'}},{quota:50}]){const out=await r.brief.generate({requestId:'spoof',...claim});assert.equal(out.code,'INVALID_INPUT');}assert.equal(r.semantic.calls.length,0);assert.equal(r.security.effects.quotaReserves,0);
});
test('no semantic dispatch releases quota; post-dispatch failures remain charged',async()=>{
  const r=rig();r.semantic.mode='REAL';assert(!(await r.brief.generate({requestId:'preflight'})).ok);assert.equal([...r.security.reservations.values()][0].state,'RELEASED');assert.equal(r.semantic.calls.length,0);
  const s=rig();s.semantic.overrides.rankCategory=Error('synthetic');assert(!(await s.brief.generate({requestId:'dispatched'})).ok);assert.equal([...s.security.reservations.values()][0].state,'COMMITTED');assert.equal(s.semantic.calls.length,1);
});
test('retag all and runId scopes are explicit and remain bounded to synthetic records',async()=>{
  const r=rig(),all=await r.retag.dryRun(dry({scope:{kind:'all'}}));assert(all.ok);assert(all.plan.records.length<=20);assert(!all.plan.records.some(x=>['SYNTHETIC_08','SYNTHETIC_16','SYNTHETIC_17'].includes(x.target)));
  const s=rig(),run=await s.retag.dryRun(dry({scope:{kind:'runId',runId:'SYNTHETIC_RUN'}}));assert(run.ok);assert.equal(run.plan.records.length,all.plan.records.length);
});
