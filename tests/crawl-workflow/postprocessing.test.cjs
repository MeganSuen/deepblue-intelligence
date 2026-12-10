"use strict";
const test=require('node:test'),assert=require('node:assert/strict');
const guard=require('./hard-guard.cjs'),f=require('./fixtures.cjs');
const {similarity,normalizeFingerprint,l1,l2,l3,l4,dedupe,groupTitles,DAY}=require('../../server/crawl-recovery/workflow/dedupe.cjs');
const {mergePlan,sourceShape}=require('../../server/crawl-recovery/workflow/merge-plan.cjs');
const {eventChainPlan}=require('../../server/crawl-recovery/workflow/event-chain.cjs');
const {runLegacyWorkflowOffline}=require('../../server/crawl-recovery/workflow/engine.cjs');
test.describe('postprocessing',()=>{
let attempts;test.beforeEach(()=>{attempts=guard.snapshot();});test.afterEach(()=>assert.equal(guard.snapshot(),attempts));
const date=age=>new Date(f.NOW-age).toISOString();
test('L1 exact URL, L3 normalized fingerprint, and rejected history never reenters',()=>{
 const row=f.historicalRow();assert.equal(l1([row],row.originalUrl),row);assert.equal(l1([row],row.originalUrl+'?other'),null);
 assert.equal(normalizeFingerprint(' 合成 主体;动作。对象 '),'合成主体_动作_对象');
 row.eventFingerprint='合成主体;动作。对象';assert.equal(l3([row],{...row,eventFingerprint:'合成 主体_动作_对象'}),row);
 assert.equal(l3([row],{...row,eventFingerprint:''}),null);assert.equal(l3([{...row,eventFingerprint:'未明确事件'}],{...row,eventFingerprint:'未明确事件'}),null);
 assert.equal(l1([{...row,rejected:true}],row.originalUrl),null);assert.equal(l3([{...row,reviewStatus:'rejected'}],row),null);
});
test('L2 strict >0.5, same categoryL2/subject, inclusive 48h and latest-50 cap',()=>{
 const card={title:'abcde',subjectCompany:'合成芯源公司',eventFingerprint:'different_event',categoryL2:'集成电路·技术突破',subject:'企业'};
 assert.equal(similarity('abcd','abce'),0.5);assert.equal(l2([f.historicalRow({title:'abce'})],{...card,title:'abcd'},f.NOW),null);
 const row=f.historicalRow({title:'abcdx',publishTime:date(2*DAY)});assert.equal(l2([row],card,f.NOW),row);
 for(const change of [{publishTime:date(2*DAY+1)},{categoryL2:'其他·其他'},{subject:'银行'},{publishTime:date(-1)}])assert.equal(l2([{...row,...change}],card,f.NOW),null);
 const recent=Array.from({length:50},(_,i)=>f.historicalRow({_id:`SYNTHETIC_${i}`,title:`不相似内容${i}`,publishTime:date(i*1000)}));
 assert.equal(l2([...recent,row],card,f.NOW),null);
});
test('L4 fingerprint and title alternatives, 30d/500 cap and different-company veto',()=>{
 const card={title:'abcdefgh',eventFingerprint:'abcdefghij',subject:'企业',subjectCompany:'合成芯源公司'};
 const row=f.historicalRow({title:'完全不同标题',eventFingerprint:'abcdefghiX',publishTime:date(30*DAY)});
 assert.equal(l4([row],card,f.NOW),null);
 assert.equal(l4([{...row,publishTime:date(30*DAY+1)}],card,f.NOW),null);
 assert.equal(l4([{...row,subjectCompany:'完全不同企业'}],card,f.NOW),null);
 const titleOnly={...row,title:'abcdefXY',eventFingerprint:'未明确事件'};
 assert.equal(l4([titleOnly],{...card,eventFingerprint:'未明确事件'},f.NOW),null);
 titleOnly.summary=card.summary='同一事件的独立事实摘要';
 assert.equal(l4([titleOnly],card,f.NOW),titleOnly);
 assert.equal(l4([{...titleOnly,subject:'银行'}],{...card,eventFingerprint:''},f.NOW),null);
 const crowd=Array.from({length:500},(_,i)=>f.historicalRow({_id:`SYNTHETIC_${i}`,subjectCompany:'另一合成公司',publishTime:date(i*1000)}));
 assert.equal(l4([...crowd,row],card,f.NOW),null);
});
test('dedupe precedence L1→L2→L3→L4 is explicit',()=>{
 const row=f.historicalRow({title:'abcdefgh',summary:'同一事件的独立事实摘要',eventFingerprint:'fprint'}),card={...row};
 assert.equal(dedupe([row],card,f.NOW).level,'L1');
 card.originalUrl+='?new';assert.equal(dedupe([row],card,f.NOW).level,'L2');
 card.categoryL2='其他·其他';assert.equal(dedupe([row],card,f.NOW).level,'L3');
 card.eventFingerprint='different';assert.equal(dedupe([row],card,f.NOW),null);
 card.eventFingerprint='';assert.equal(dedupe([row],card,f.NOW).level,'L4');
});
test('same-batch grouping is representative-based, stable, and not an accidental transitive union',()=>{
 const input=['abcdef','abcdXY','cdXYZZ'].map((title,i)=>({id:String(i),article:{title}}));
 // Golden threshold counterexample: equality at .5 does not group.
 assert.equal(groupTitles([{article:{title:'abcd'}},{article:{title:'abce'}}]).length,2);
 const groups=groupTitles(input);assert.equal(groups[0][0],input[0]);assert.equal(groups.flat().length,3);
});
test('merge is source-name idempotent, count/display correct, audit/chain fields never patched',()=>{
 const dictionary=f.rig([f.scenario()]).dictionary,row=f.historicalRow();const incoming=[{name:'合成新来源',id:'new'},{name:'合成新来源',id:'new-duplicate'}];
 const first=mergePlan(row,incoming,'L4',dictionary);assert.equal(first.addedSourceCount,1);assert.equal(first.patch.sourceCount,2);assert.equal(first.patch.sourcesDisplay,'合成旧来源、合成新来源');
 assert.deepEqual(Object.keys(first.patch).sort(),['sourceCount','sources','sourcesDisplay']);assert.equal(row.reviewStatus,'kept');assert.equal(row.eventChainId,'SYNTHETIC_CHAIN');assert.equal(row.published,false);
 const again=mergePlan({...row,...first.patch},incoming,'L4',dictionary);assert.equal(again.operation,'NOOP');assert.equal(again.patch.sourceCount,2);
 const shape=sourceShape([...incoming,{name:'http.example.test',id:'url'},{name:'合成外地县新闻',id:'offscope'},{name:'合成第三来源',id:'3'},{name:'合成第四来源',id:'4'},{name:'合成第五来源',id:'5'}],dictionary);
 assert.equal(shape.sourceCount,4);assert.equal(shape.sourcesDisplay,'合成新来源、合成第三来源、合成第四来源等');
});
test('event-chain uses createdAt (not publishTime), category and related actor; reuses existing chain or record ID',()=>{
 const card={title:'abcdefgh',categoryL2:'集成电路·技术突破',subject:'企业',subjectCompany:'合成芯源公司',eventFingerprint:'defined'};
 const row=f.historicalRow({title:'abcdefXY',createdAt:date(30*DAY),publishTime:date(100*DAY)});
 assert.equal(eventChainPlan(card,[row],f.NOW,'run','candidate').eventChainId,'SYNTHETIC_CHAIN');
 assert.equal(eventChainPlan(card,[{...row,eventChainId:''}],f.NOW,'run','candidate').eventChainId,row._id);
 for(const change of [{createdAt:date(30*DAY+1)},{categoryL2:'其他·其他'},{subjectCompany:'无关公司'},{subjectCompany:''},{subject:'银行'}])assert.equal(eventChainPlan(card,[{...row,...change}],f.NOW,'run','candidate').action,'NEW');
 assert.equal(eventChainPlan({...card,eventFingerprint:''},[row],f.NOW,'run','candidate').reason,'MISSING_FINGERPRINT');
 const fresh=eventChainPlan(card,[],f.NOW,'run','candidate');assert.equal(fresh.action,'NEW');assert.equal(eventChainPlan(card,[],f.NOW,'run','candidate').eventChainId,fresh.eventChainId);
});
test('an unrelated title and category cannot merge on fingerprint alone',async()=>{
 const s=f.scenario();const old=f.historicalRow({categoryL2:'其他·其他',title:'历史卡完全不同的合成标题',eventFingerprint:s.responses.generateTags.eventFingerprint});
 const ports=f.rig([s],[old]);const result=await runLegacyWorkflowOffline(f.input([s]),ports);
 assert.equal(result.results[0].mergePlan,null);assert.ok(result.results[0].storagePlan);assert(ports.model.calls.some(x=>x.method==='batchQualityReview'));assert.deepEqual(ports.database.rows,[old]);
});

});

test('different financing rounds survive a shared fingerprint and near-identical headline', () => {
  const card = { title:'合成企业宣布完成新一轮A轮融资', subject:'企业', subjectCompany:'合成企业',
    categoryL2:'行业·融资事件', eventFingerprint:'同一融资标签', publishTime:new Date(f.NOW).toISOString() };
  const prior = { ...card, title:card.title.replace('A轮','B轮') };
  assert.equal(dedupe([prior],card,f.NOW),null);
  assert.equal(l3([card],card),card);
});
