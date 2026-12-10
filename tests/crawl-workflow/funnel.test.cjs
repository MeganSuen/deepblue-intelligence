"use strict";
const test=require('node:test'),assert=require('node:assert/strict');
const guard=require('./hard-guard.cjs');
const {runLegacyWorkflowOffline}=require('../../server/crawl-recovery/workflow/engine.cjs');
const f=require('./fixtures.cjs');
test.describe('funnel',()=>{
let attempts;test.beforeEach(()=>{attempts=guard.snapshot();});test.afterEach(()=>assert.equal(guard.snapshot(),attempts,'caught network/provider attempt still fails'));
const methodFor=(category,kind)=>kind+({政策:'Policy',同业:'Peer',行业:'Industry'}[category])+(kind==='evaluate'?'Stage2':'Card');
async function run(s,ports=f.rig([s]),extra={}){return {result:await runLegacyWorkflowOffline(f.input([s],extra),ports),ports};}
for(const category of ['政策','同业','行业'])test(`full funnel accepts ${category} only after every gate`,async()=>{
 const s=f.scenario(category),{result,ports}=await run(s),row=result.results[0];
 assert.equal(row.state,'READY_FOR_STORAGE',JSON.stringify({code:row.code,stage:row.stage}));
 assert.equal(row.storagePlan.document.categoryL1,category);assert.equal(row.storagePlan.document.crawlRunId,'SYNTHETIC_R1_RUN');
 const stages=result.logs.filter(x=>x.state==='ENTERED').map(x=>x.stage);
 assert.deepEqual(stages,['candidate','source_prefilter','url_pre_dedupe','same_batch_title_grouping','source_ai_gate','blacklist','dictionary_hits','stage1','stage2','override','secondary_check','title_pre_dedupe','content','title_guard','analysis_guard','tagging','batch_quality_review','post_dedupe','event_chain','storage_plan']);
 assert.deepEqual(ports.model.calls.map(x=>x.method),['evaluateSource','evaluateStage1',methodFor(category,'evaluate'),'secondaryCheck',methodFor(category,'generate'),'generateTags','batchQualityReview']);
 assert.equal(ports.database.writeAttempts,0);assert.equal(guard.snapshot(),attempts);
 assert.equal(row.storagePlan.writesPermitted,false);assert.deepEqual(row.storagePlan.databaseOwnedFields,{createdAt:'SERVER_TIMESTAMP'});
 assert(!('createdAt'in row.storagePlan.document));assert(!('assessment'in row.storagePlan.document));
});
const rejectCases=[
 ['source rejected',s=>{s.responses.evaluateSource.reliable=false;},'SOURCE_REJECTED',1],
 ['source prefilter',s=>{s.article.url='https://blocked.example.test/article';},'SOURCE_PREFILTER_REJECTED',0],
 ['blacklist rejected',s=>{s.article.content='合成黑名单词'+s.article.content;},'BLACKLIST_REJECTED',1],
 ['Stage1 rejected',s=>{s.responses.evaluateStage1={outcome:'REJECT'};},'STAGE1_REJECTED',2],
 ['Stage2 rejected',s=>{s.responses.evaluateIndustryStage2.relevant=false;},'STAGE2_REJECTED',3],
 ['ordinary company news',s=>{s.responses.evaluateIndustryStage2.assessment.materialEvent=false;},'STAGE2_CRITERIA_REJECTED',3],
 ['override rejected',s=>{s.article.title='合成芯源公司发布人才招聘公告';},'OVERRIDE_RECRUITMENT',3],
 ['secondary rejected',s=>{s.responses.secondaryCheck.relevant=false;},'SECONDARY_REJECTED',4],
 ['model failure',s=>{s.responses.evaluateStage1={fixtureError:true};},'STAGE1_FAILED',2],
 ['secondary error',s=>{s.responses.secondaryCheck='{broken';},'SECONDARY_RESPONSE_FAILED',4]
];
for(const [name,mutate,code,calls]of rejectCases)test(name+' short-circuits every later expensive stage',async()=>{
 const s=f.scenario();mutate(s);const {result,ports}=await run(s),row=result.results[0];
 assert.equal(row.code,code);assert.equal(row.storagePlan,null);assert.equal(ports.model.calls.length,calls);
 assert(!ports.model.calls.some(x=>x.method.startsWith('generate')||x.method==='batchQualityReview'));
 if(calls<=2)assert(!ports.model.calls.some(x=>x.method.endsWith('Stage2')));
 assert.equal(ports.database.writeAttempts,0);
});
test('quality drop never reaches dedupe/event chain/storage, while soft-drop changes importance',async()=>{
 for(const decision of ['drop','soft-drop']){
  const s=f.scenario();s.qualityDecision=decision;s.responses.generateIndustryCard.importance='important';
  const {result}=await run(s);const row=result.results[0];
  if(decision==='drop'){assert.equal(row.code,'QUALITY_REJECTED');assert.equal(row.storagePlan,null);assert(!result.logs.some(x=>x.stage==='storage_plan'));}
  else {assert.equal(row.state,'READY_FOR_STORAGE',row.code);assert.equal(row.storagePlan.document.importance,'normal');}
 }
});
test('URL premerge and title premerge save content calls and never insert',async()=>{
 for(const level of ['L1','L2']){
  const s=f.scenario();const existing=f.historicalRow(level==='L1'?{originalUrl:s.article.url}:{title:s.article.title});
  const ports=f.rig([s],[existing]);const {result}=await run(s,ports);const row=result.results[0];
  assert.equal(row.mergePlan.level,level);assert.equal(row.storagePlan,null);
  assert(!ports.model.calls.some(x=>x.method.startsWith('generate')||x.method==='batchQualityReview'));
  assert.equal(ports.model.calls.length,level==='L1'?0:4);
  assert.deepEqual(ports.database.rows,[existing]);assert.equal(row.mergePlan.patch.sourceCount,2);
 }
});
test('same batch title grouping calls semantic funnel once and aggregates sources',async()=>{
 const a=f.scenario('行业','SYNTHETIC_A'),b=f.scenario('行业','SYNTHETIC_B');b.article.sourceName='合成第二来源';
 const ports=f.rig([a,b]);const result=await runLegacyWorkflowOffline(f.input([a,b]),ports);
 assert.equal(result.results[1].code,'SAME_BATCH_TITLE_GROUPED');assert.equal(result.results[0].storagePlan.document.sourceCount,2);
 assert.equal(ports.model.calls.filter(x=>x.method==='evaluateStage1').length,1);
});
test('analysis absent triggers one fake backfill; failed backfill never reaches tagging or quality',async()=>{
 for(const failed of [false,true]){
  const s=f.scenario();s.responses.generateIndustryCard.detail=s.responses.generateIndustryCard.detail.split('\n\n【AI')[0];
  if(failed)s.responses.backfillAnalysis={fixtureError:true};
  const {result,ports}=await run(s);assert.equal(ports.model.calls.filter(x=>x.method==='backfillAnalysis').length,1);
  if(failed){assert.equal(result.results[0].storagePlan,null);assert(!ports.model.calls.some(x=>x.method==='generateTags'||x.method==='batchQualityReview'));}
  else assert.equal(result.results[0].state,'READY_FOR_STORAGE',result.results[0].code);
 }
});
test('database errors and default ports cannot masquerade as a unique accepted candidate',async()=>{
 const s=f.scenario(),ports=f.rig([s]);ports.database.failRead=true;
 const {result}=await run(s,ports);assert.equal(result.results[0].state,'NEEDS_REVIEW');assert.equal(ports.model.calls.length,0);
 const denied=await runLegacyWorkflowOffline(f.input([s]));assert.equal(denied.results[0].storagePlan,null);
});
test('run/stage budgets stop calls before provider invocation and prevent storage',async()=>{
 for(const budget of [{maxRunCalls:3},{maxStageCalls:{generateIndustryCard:0}},{maxStageCalls:{batchQualityReview:0}}]){
  const s=f.scenario(),{result,ports}=await run(s,undefined,{budget});assert.equal(result.results[0].state,'BUDGET_EXCEEDED');assert.equal(result.results[0].storagePlan,null);
  if(budget.maxRunCalls)assert.equal(ports.model.calls.length,3);
 }
});
test('batch malformed/missing/duplicate decisions fail closed for every input',async()=>{
 for(const response of [[],[{index:0,decision:'keep',reason:'ok'},{index:0,decision:'keep',reason:'duplicate'}],[{index:1,decision:'keep',reason:'out of bounds'}],'{bad']){
  const s=f.scenario(),ports=f.rig([s]);ports.model.batchResponse=response;
  const {result}=await run(s,ports);assert.equal(result.results[0].state,'QUALITY_REVIEW_ERROR');assert.equal(result.results[0].storagePlan,null);
 }
});
test('ordinary company classification still cannot bypass final quality gate',async()=>{
 const s=f.scenario();s.qualityDecision='drop';const {result,ports}=await run(s);
 assert(ports.model.calls.some(x=>x.method==='generateIndustryCard'));assert.equal(result.results[0].code,'QUALITY_REJECTED');
});
test('logs contain run/candidate IDs and statuses only, never source or model text',async()=>{
 const s=f.scenario(),{result}=await run(s);const serialized=JSON.stringify(result.logs);
 for(const value of [s.article.title,s.article.content,s.article.url,s.responses.generateIndustryCard.summary])assert(!serialized.includes(value));
 assert(result.logs.every(x=>Object.keys(x).every(k=>['crawlRunId','candidateId','stage','state','code'].includes(k))));
});

test('invalid calendar dates fail before any semantic call, and absent date never becomes today',async()=>{
 const s=f.scenario(),ports=f.rig([s]);s.article.date='2026-02-30';await assert.rejects(runLegacyWorkflowOffline(f.input([s]),ports),/ARTICLE_DATE_INVALID/);assert.equal(ports.model.calls.length,0);
 s.article.date='';const {result}=await run(s);assert.equal(result.results[0].code,'PUBLISH_TIME_MISSING');assert.equal(result.results[0].storagePlan,null);
});
test('blacklist uses only title and first 500 content characters, dictionary misses are not an automatic rejection',async()=>{
 const s=f.scenario(),dictionary=f.rig([s]).dictionary;
 assert(dictionary.blacklist({...s.article,content:'甲'.repeat(499)+'合成黑名单词'} )===null);
 assert(dictionary.blacklist({...s.article,content:'甲'.repeat(490)+'合成黑名单词'}));
 s.responses.generateTags.subjectCompany='合成未列名技术公司';const {result}=await run(s);assert.equal(result.results[0].state,'READY_FOR_STORAGE');assert.deepEqual(result.results[0].storagePlan.document.chainHits,[]);
});

});
