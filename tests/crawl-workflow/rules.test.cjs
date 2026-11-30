"use strict";
const test=require('node:test'),assert=require('node:assert/strict');
const guard=require('./hard-guard.cjs'),f=require('./fixtures.cjs');
const {policyStage2}=require('../../server/crawl-recovery/workflow/stage2-policy.cjs');
const {peerStage2}=require('../../server/crawl-recovery/workflow/stage2-peer.cjs');
const {industryStage2}=require('../../server/crawl-recovery/workflow/stage2-industry.cjs');
const {policyContent}=require('../../server/crawl-recovery/workflow/content-policy.cjs');
const {peerContent}=require('../../server/crawl-recovery/workflow/content-peer.cjs');
const {industryContent}=require('../../server/crawl-recovery/workflow/content-industry.cjs');
const {overrideToFalse}=require('../../server/crawl-recovery/workflow/override.cjs');
const {tagging}=require('../../server/crawl-recovery/workflow/tagging.cjs');
const {sourceGate}=require('../../server/crawl-recovery/workflow/source-gate.cjs');
const {batchQualityReview}=require('../../server/crawl-recovery/workflow/batch-quality-review.cjs');
const {STORAGE_FIELDS,storagePlan}=require('../../server/crawl-recovery/workflow/storage-plan.cjs');
const {createSyntheticDictionary}=require('../../server/crawl-recovery/dictionary/interface.cjs');
const dictionaryFixture=require('../../server/crawl-recovery/dictionary/synthetic-fixtures.cjs');
test.describe('rules',()=>{
let attempts;test.beforeEach(()=>{attempts=guard.snapshot();});test.afterEach(()=>assert.equal(guard.snapshot(),attempts));
function context(s){const ports=f.rig([s]);return {id:s.article.id,article:s.article,sources:[{id:s.article.sourceId,name:s.article.sourceName}],dictionaryContext:ports.dictionary.context(s.article),categoryL1:s.category,extracted:s.responses[Object.keys(s.responses).find(k=>k.endsWith('Stage2'))],card:s.responses[Object.keys(s.responses).find(k=>k.startsWith('generate')&&k.endsWith('Card'))]};}
for(const [category,fn,method,negativeKey]of [['政策',policyStage2,'evaluatePolicyStage2','policyAction'],['同业',peerStage2,'evaluatePeerStage2','observableMechanism'],['行业',industryStage2,'evaluateIndustryStage2','materialEvent']]){
 test(`${category} independent Stage2 positive, negative and borderline`,async()=>{
  const s=f.scenario(category),c=context(s),d=f.rig([s]).dictionary;
  const value=s.responses[method];assert.equal((await fn(c,async(name,p)=>{assert.equal(name,method);assert(p.contract.criteria.length);return value;},d)).relevant,true);
  await assert.rejects(fn(c,async()=>({...value,relevant:false}),d),/STAGE2_REJECTED/);
  await assert.rejects(fn(c,async()=>({...value,assessment:{...value.assessment,[negativeKey]:false}}),d),/CRITERIA_REJECTED/);
  for(const wrong of [{...value,relevant:'true'},{...value,categoryL2:'invented'},{...value,industries:['集成电路','人工智能','生物医药','新材料']},{...value,assessment:{}},{...value,city:'未获准的合成城市'}])await assert.rejects(fn(c,async()=>wrong,d));
 });
}
test('peer rejects wrong acting subject despite relevant=true',async()=>{
 const s=f.scenario('同业'),v={...s.responses.evaluatePeerStage2,subject:'企业'};
 await assert.rejects(peerStage2(context(s),async()=>v,f.rig([s]).dictionary),/PEER_WRONG_SUBJECT/);
});
for(const [category,fn,method,missing]of [['政策',policyContent,'generatePolicyCard','applicableScope'],['同业',peerContent,'generatePeerCard','mechanism'],['行业',industryContent,'generateIndustryCard','technologyChain']]){
 test(`${category} content requires category-specific supported facts, structure and separated analysis`,async()=>{
  const s=f.scenario(category),c=context(s),value=s.responses[method];
  assert((await fn(c,async name=>{assert.equal(name,method);return value;})).detail);
  const noFact=structuredClone(value);delete noFact.evidence[missing];await assert.rejects(fn(c,async()=>noFact));
  const unsupported=structuredClone(value);unsupported.evidence[missing]='来源中不存在的虚构陈述';await assert.rejects(fn(c,async()=>unsupported),/UNSUPPORTED/);
  for(const card of [{...value,summary:'太短'},{...value,detail:'普通企业新闻'},{...value,assessment:{...value.assessment,factAnalysisSeparated:false}},{...value,assessment:{...value.assessment,noInternalAdvice:false}}])await assert.rejects(fn(c,async()=>card));
 });
}
test('override ordered rules preserve false, never promote, reject missing fields',()=>{
 const s=f.scenario(),c=context(s),dictionary=f.rig([s]).dictionary;
 assert.equal(overrideToFalse(c.extracted,s.article,dictionary).relevant,true);
 assert.equal(overrideToFalse({...c.extracted,relevant:false},s.article,dictionary).relevant,false);
 assert.throws(()=>overrideToFalse({relevant:true},s.article,dictionary));
 assert.throws(()=>overrideToFalse({...c.extracted,subject:'unknown'},s.article,dictionary),/UNKNOWN/);
 const cases=[
  ['股价涨停且发布招聘公告','企业','SECONDARY_MARKET'],['信用卡积分兑换公告','银行','BANK_ROUTINE'],
  ['合成媒体解读','媒体观点','OPINION_WITHOUT_FACTS'],['独立董事述职报告','企业','ROUTINE_DISCLOSURE'],
  ['合成招聘公告','企业','RECRUITMENT'],['合成大型银行年报','银行','BROAD_BANK_REPORT'],
  ['合成母公司对子公司增资','企业','INTRAGROUP_CAPITAL'],['合成企业家族增持','企业','PERSONAL_SHARE_TRADE'],
  ['合成新药获批','企业','ROUTINE_MEDICAL_APPROVAL'],['合成项目招标','企业','PROCUREMENT'],['合成支付机构新服务','企业','PAYMENT_COMPANY']
 ];
 for(const [title,subject,reason]of cases){const result=overrideToFalse({...c.extracted,subject,industries:reason==='ROUTINE_DISCLOSURE'?[]:['集成电路']},{...s.article,title,content:reason==='OPINION_WITHOUT_FACTS'?'短评论':'合成普通正文'},dictionary);assert.equal(result.reason,reason);}
 const breakthrough=overrideToFalse(c.extracted,{...s.article,title:'合成新药获批并取得全球首款重大突破'},dictionary);assert.equal(breakthrough.relevant,true);
});
test('source trust/cache/failure are run-local and errors cannot create a positive cached verdict',async()=>{
 const s=f.scenario(),c=context(s),d=f.rig([s]).dictionary,cache=new Map();let calls=0;
 const call=async()=>{calls++;return {reliable:true,reason:'synthetic'};};
 assert.equal((await sourceGate(c,call,d,cache)).action,'SEMANTIC_APPROVED');assert.equal((await sourceGate(c,call,d,cache)).action,'HOST_CACHE');assert.equal(calls,1);
 c.article.url='https://trusted.example.test/article';assert.equal((await sourceGate(c,call,d,cache)).action,'TRUSTED_BYPASS');assert.equal(calls,1);
 c.article.url='https://failed.example.test/article';await assert.rejects(sourceGate(c,async()=>{throw Error('synthetic');},d,cache));await assert.rejects(sourceGate(c,call,d,cache));assert.equal(calls,1);
});
test('entity insurance matches the acting subject, not incidental article mentions; caps and city checks apply',async()=>{
 const s=f.scenario(),c=context(s),d=f.rig([s]).dictionary;
 let tags=await tagging(c,async()=>s.responses.generateTags,d);assert.deepEqual(tags.chainHits,['合成芯源公司']);assert.equal(tags.district,'浦东新区');assert.equal(tags.park,'合成科技园');
 tags=await tagging(c,async()=>({...s.responses.generateTags,subjectCompany:'无关合成企业',district:'上海市浦东新区，浦东新区',park:'甲园，甲园'}),d);assert.deepEqual(tags.chainHits,[]);assert.equal(tags.district,'浦东新区');assert.equal(tags.park,'甲园');
 tags=await tagging({...c,extracted:{...c.extracted,city:'北京'}},async()=>({...s.responses.generateTags,district:'浦东新区',park:'合成科技园'}),d);assert.equal(tags.park,'');assert.equal(tags.district,'');
 tags=await tagging(c,async()=>({...s.responses.generateTags,subjectCompany:'无关主体',district:'甲、乙、丙、丁、戊、己',park:'甲、乙、丙、丁'}),d);assert.equal(tags.district,'');assert.equal(tags.park,'');
 await assert.rejects(tagging(c,async()=>({district:[]}),d));
 assert.deepEqual(d.entities('公司'),{chain:[],sasac:[],parks:[]});
});
test('dictionary provenance identifies the active fixture as synthetic and offline only',()=>{
 const s=f.scenario(),{dictionary}=f.rig([s]);
 const expected={
  name:'R1 synthetic dictionary',
  knownSourceStatus:'SYNTHETIC',
  safeToUseStatus:'OFFLINE_ONLY'
 };
 assert.equal(dictionaryFixture.dataClass,'SYNTHETIC');
 assert.deepEqual(dictionary.provenance,expected);
 for(const host of dictionaryFixture.trustedHosts){
  assert.equal(dictionary.trusted(new URL('https://'+host)),true);
 }
 for(const fixture of [undefined,{}, {...dictionaryFixture,dataClass:'UNAPPROVED'}]){
  assert.throws(()=>createSyntheticDictionary(fixture),/DICTIONARY_PROVENANCE_REQUIRED/);
 }
});
function batchEntries(n=41){return Array.from({length:n},(_,i)=>({id:`SYNTHETIC_${i}`,categoryL1:['政策','同业','行业'][i%3],article:{bochaCategory:''},card:{title:({0:'合成垃圾：纯促销噪声',1:'合成高质量政策行动',2:'合成边界事件',3:'合成主题进展',4:'合成主题垃圾',5:'合成高质量行业突破',6:'合成相似事件甲',7:'合成相似事件乙',8:'合成高质量同业机制'})[i]||`合成事件${i}`,summary:'合成摘要',detail:'合成详情',importance:'normal'},tags:{sasacHits:[]}}));}
test('41-item review maps each local index to the correct candidate across 40-item boundary',async()=>{
 const entries=batchEntries();entries[3].article.bochaCategory='theme';entries[3].card.importance='important';entries[4].article.bochaCategory='theme';
 const batches=[];
 const result=await batchQualityReview(entries,async(method,payload)=>{assert.equal(method,'batchQualityReview');batches.push(payload.entries.map(x=>x.id));return payload.entries.map((x,index)=>({index,decision:['SYNTHETIC_0','SYNTHETIC_4','SYNTHETIC_40'].includes(x.id)?'drop':['SYNTHETIC_2','SYNTHETIC_3'].includes(x.id)?'soft-drop':'keep',reason:'synthetic'})).reverse();});
 assert.deepEqual(batches.map(x=>x.length),[40,1]);assert.equal(result.length,41);
 assert.deepEqual(result.filter(x=>!x.quality.kept).map(x=>x.id),['SYNTHETIC_0','SYNTHETIC_4','SYNTHETIC_40']);
 assert.equal(result[2].card.importance,'normal');assert(result[2].quality.softDropped);assert.equal(result[3].card.importance,'important');assert(!result[3].quality.softDropped);
 assert.deepEqual(entries[0].card.importance,'normal');
});
test('important 3:4:3 quota demotes excess by dictionary hits then reverse input order, theme exempt',async()=>{
 const entries=batchEntries(11);entries.forEach((x,i)=>{x.categoryL1=i<6?'政策':i<8?'同业':'行业';x.card.importance='important';});entries[10].article.bochaCategory='theme';entries[5].tags.sasacHits=['合成市属主体'];
 const result=await batchQualityReview(entries,async(m,p)=>p.entries.map((x,index)=>({index,decision:'keep',reason:'synthetic'})));
 assert.deepEqual(result.filter(x=>x.quality.quotaDemoted).map(x=>x.id),['SYNTHETIC_2','SYNTHETIC_3','SYNTHETIC_4']);
 assert.equal(result[5].card.importance,'important');assert.equal(result[10].card.importance,'important');
});
test('one bad review batch fails the whole review, including previous successful batch',async()=>{
 let calls=0;await assert.rejects(batchQualityReview(batchEntries(),async(m,p)=>++calls===1?p.entries.map((x,index)=>({index,decision:'keep',reason:'synthetic'})):[]),/BATCH_REVIEW_FAILED/);assert.equal(calls,2);
});
test('only READY and a complete keep decision can produce a schema-exact storage plan',async()=>{
 const s=f.scenario(),c=context(s),dictionary=f.rig([s]).dictionary;c.tags=await tagging(c,async()=>s.responses.generateTags,dictionary);c.quality={reviewed:true,kept:true};
 const chain={eventChainId:'SYNTHETIC_CHAIN'};
 for(const state of ['REJECTED_BY_RULE','MODEL_ERROR','SECONDARY_ERROR','CONTENT_ERROR','QUALITY_REVIEW_ERROR','NEEDS_REVIEW','BUDGET_EXCEEDED'])assert.throws(()=>storagePlan(c,state,'run',chain,dictionary),/STORAGE_QUALITY_GATE/);
 assert.throws(()=>storagePlan({...c,quality:{reviewed:false,kept:true}},'READY_FOR_STORAGE','run',chain,dictionary));
 assert.throws(()=>storagePlan(c,'READY_FOR_STORAGE','run',chain,dictionary),/STORAGE_QUALITY_GATE/);
 const [reviewed]=await batchQualityReview([c],async()=>[{index:0,decision:'keep',reason:'synthetic'}]);
 assert.throws(()=>{reviewed.card.title='changed after review';});
 const plan=storagePlan(reviewed,'READY_FOR_STORAGE','run',chain,dictionary);assert.deepEqual(Object.keys(plan.document).sort(),[...STORAGE_FIELDS].sort());
 for(const key of ['tags','publishedAt','assessment','evidence','titleGuardAction','batchReviewSoftDrop','createdAt'])assert(!Object.hasOwn(plan.document,key));
 const [missingDate]=await batchQualityReview([{...c,article:{...c.article,date:''}}],async()=>[{index:0,decision:'keep',reason:'synthetic'}]);
 assert.throws(()=>storagePlan(missingDate,'READY_FOR_STORAGE','run',chain,dictionary),/PUBLISH_TIME_MISSING/);
});

});
