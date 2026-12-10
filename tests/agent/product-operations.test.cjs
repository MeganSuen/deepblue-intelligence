'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createOperations } = require('../../server/crawl-recovery/operations/live-runtime.cjs');
const { modelEnvelope } = require('../../server/crawl-recovery/operations/live-provider.cjs');
const { openOperationalFeed } = require('../../scripts/agent/operational-feed.cjs');
const { syntheticBrief } = require('../../server/crawl-recovery/operations/brief-fixture.cjs');
const { DeterministicFakeModel, scenario, NOW } = require('../crawl-workflow/fixtures.cjs');
const { createSyntheticDictionary } = require('../../server/crawl-recovery/dictionary/interface.cjs');
const dictionaryFixture = require('../../server/crawl-recovery/dictionary/synthetic-fixtures.cjs');

test('production-format operations in a disposable directory require an independent grant and publish a complete mocked chain', async t=>{
  const state=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'mock-operations-'));
  t.after(()=>fs.rmSync(state,{force:true,recursive:true}));
  const config=path.join(state,'config');
  fs.mkdirSync(config,{mode:0o700});
  const write=(name,value)=>fs.writeFileSync(path.join(config,name),value,{mode:0o600});
  const noRealFetch=[];
  const localBriefContext=[];
  const referencesByMethod = new Map();
  const referencesByRetag = new Map();
  const fixture = createSyntheticDictionary(dictionaryFixture);
  const historyReference = {
    clusterParksHits: [1, 2, 3].map(n => ({ name: '合成园区' + n, city: '上海', district: '合成区', contact: 'PRIVATE_CONTACT' })),
    chainHits: [1, 2, 3].map(n => ({ name: 'PRIVATE_CHAIN', industry: '合成行业' + n, subField: '合成赛道' + n })),
    sasacHits: [{ name: 'PRIVATE_GROUP', parentGroup: 'PRIVATE_GROUP' }],
    investHits: [{ name: 'PRIVATE_INVESTOR' }]
  };
  const manifest='a'.repeat(64);
  const listing='https://www.gzw.sh.gov.cn/shgzw_zxzx_gqdt/';
  const target=listing+'synthetic.html';
  const setup=scenario('政策','article-1');
  const mock=new DeterministicFakeModel([setup]);
  const methods={120:'evaluateSource',50:'evaluateStage1',500:'evaluatePolicyStage2',256:'secondaryCheck',
    3000:'generatePolicyCard',400:'backfillAnalysis',2000:'generateTags',6000:'batchQualityReview',
    5000:'synthesizePolicy'};
  const operations=createOperations({config,state,history:{data:{dataset:{intel:[],briefs:{}},operations:{priority:{},themes:[]}}},
    businessFile:path.join(state,'no-owner-data.sqlite'),openPack:()=>({identity:{manifest_sha256:manifest},verify(){}}),
    reference:'SYNTHETIC',now:()=>NOW,lookup:()=>[],dictionaryFor:()=>({
      ...fixture,
      context(article) { return { ...fixture.context(article), ...historyReference }; },
      briefContext(items) {
        localBriefContext.push(items.map(item => item._id));
        return historyReference;
      }
    }),
    fetchSource:async url=>{
      noRealFetch.push(url);
      if(url===listing)return new Response('<a href="'+target+'">'+setup.article.title+'</a>');
      assert.equal(url,target);
      return new Response('<meta name="publishdate" content="2026-09-18"><article>'+setup.article.content+'</article>');
    },
    request:async (_url,{body})=>{
      const args=JSON.parse(body),data=JSON.parse(args.messages[1].content);
      assert.equal(args.enable_search,false);
      assert.equal(args.enable_thinking,false);
      assert(!Object.hasOwn(data,'dictionaryContext'));
      assert.doesNotMatch(body,/PRIVATE_|合成园区3|合成行业3/);
      const method=args.model==='qwen-plus'&&args.max_tokens===400?'generateBullets':methods[args.max_tokens];
      const retag = data.id?.startsWith('live-intel-');
      (retag ? referencesByRetag : referencesByMethod).set(method, data.dictionaryReference);
      const value = retag ? setup.responses[method]
        : ['synthesizePolicy','generateBullets'].includes(method) ? syntheticBrief.read(method,data) : mock.respond(method,data);
      return Response.json({usage:{prompt_tokens:100,completion_tokens:20},
        choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]});
    }});
  assert.equal(operations.hasPermit('crawl'),false);
  await assert.rejects(operations.crawl('x'.repeat(92)),/OPERATIONS_ID_REQUIRED/);
  await assert.rejects(operations.crawl('mock-operation-one'),/REAL_DATA_DENIED/);
  assert.equal(fs.existsSync(path.join(state,'operations.sqlite')),false);
  const permission={scope:'deepblue-authoritative-operations-v1',state,manifest,id:'mock-permit-only',
    sources:[{id:'gzw-1',listEndpoint:listing,pathPrefix:'/shgzw_zxzx_gqdt/'}],issuedAt:NOW-100,expiresAt:NOW+100000,
    actions:['crawl','brief.generate'],caps:{fetch:2,model:22},budgetUnits:10000000,maxInputTokens:12000,maxRequestBytes:24000,
    rates:Object.fromEntries(['deepseek-v4-flash','deepseek-v4-pro','qwen-flash','qwen-plus'].map(name=>[name,{input:1,output:1}]))};
  const update=value=>write('operations-permit.json',JSON.stringify(value));
  update({...permission,budgetUnits:1});
  write('operations-dashscope','sk-fixture-never-transmitted');
  const denied=await operations.crawl('mock-operation-zero');
  assert.equal(denied.code,'OPERATIONS_BUDGET_DENIED');
  assert.deepEqual(noRealFetch,[]);
  update(permission);
  const receipt=await operations.crawl('mock-operation-real-shape');
  assert.equal(receipt.status,'SAVED',JSON.stringify(receipt));
  assert.equal(receipt.brief.status,'SAVED');
  assert.deepEqual(noRealFetch,[listing,target]);
  const feed=openOperationalFeed(path.join(state,'operations.sqlite'));
  t.after(feed.close);
  const snapshot=feed.snapshot(NOW);
  assert.equal(snapshot.intel.length,1);
  assert.equal(snapshot.intel[0].admission,'APPROVED_PRIVATE');
  assert.equal(snapshot.intel[0].reviewStatus,'pending');
  assert.equal(snapshot.intel[0].originalUrl,target);
  assert.equal(snapshot.briefs['2026-09-20'].stats.total,1);
  assert.deepEqual(localBriefContext,[[snapshot.intel[0]._id]]);
  for (const method of ['evaluateStage1', 'evaluatePolicyStage2', 'secondaryCheck', 'generatePolicyCard', 'generateTags']) {
    const reference = referencesByMethod.get(method);
    assert.match(reference.use, /历史字典背景参考/);
    assert.deepEqual(reference.entries, [
      { park: '合成园区1', city: '上海', district: '合成区' }, { park: '合成园区2', city: '上海', district: '合成区' },
      { industry: '合成行业1', subField: '合成赛道1' }, { industry: '合成行业2', subField: '合成赛道2' }
    ]);
  }
  assert.equal(referencesByMethod.get('synthesizePolicy').entries.length, 2);
  for (const method of ['evaluateSource', 'batchQualityReview', 'generateBullets']) assert.equal(referencesByMethod.get(method), undefined);
  assert.equal(snapshot.monitor.latestStatus,'staged');
  assert.equal(operations.hasPermit('brief.recompute'),false);
  assert.throws(()=>operations.openBriefCall('mock-brief-forbidden'),/REAL_DATA_DENIED/);
  await assert.rejects(operations.crawl('mock-operation-real-shape'));
  assert.deepEqual(noRealFetch,[listing,target]);
  const empty=await operations.generateBrief('mock-brief-empty',{date:'2026-09-21'});
  assert.equal(empty.status,'NO_VALID_INTEL');
  update({...permission,id:'mock-retag-permit',actions:['retag.dryRun'],retagIds:[snapshot.intel[0]._id]});
  const retag = await operations.retag('retag.dryRun','mock-operation-retag');
  assert.equal(retag.status,'PLANNED');
  assert.equal(retag.count,1);
  for (const method of ['evaluatePolicyStage2','generateTags']) {
    assert.deepEqual(referencesByRetag.get(method), referencesByMethod.get(method));
  }
});

test('runtime prompts keep original professional stage contracts and omit private dictionary and history fields',()=>{
  const { body,model }=modelEnvelope('generateIndustryCard',{id:'fixture',article:{title:'合成标题',content:'合成事实'},
    dictionaryContext:{proprietary:'PRIVATE_DICTIONARY'},chainHits:['PRIVATE_CHAIN'],contract:{factDimensions:['event']}});
  assert.equal(model,'deepseek-v4-flash');
  assert.match(body,/合成事实/);
  assert.match(body,/factDimensions/);
  assert.doesNotMatch(body,/PRIVATE_|dictionaryContext/);
  assert.throws(()=>modelEnvelope('generateTags',{title:'联系 test@example.org'}),/OPERATIONS_DISCLOSURE_DENIED/);
});

test('operation request caps keep the existing envelope when references do not fit', () => {
  const payload = { article: { title: '合成原标题', content: '甲'.repeat(500) } };
  const original = modelEnvelope('generateIndustryCard', payload);
  const withContext = { ...payload, dictionaryContext: { chainHits: [{ industry: '合成行业' }] } };
  assert.notEqual(modelEnvelope('generateIndustryCard', withContext).body, original.body);
  for (const limit of [{ maxInputTokens: original.conservativeInput }, { maxRequestBytes: Buffer.byteLength(original.body) }]) {
    assert.deepEqual(modelEnvelope('generateIndustryCard', withContext, limit), original);
  }
});
