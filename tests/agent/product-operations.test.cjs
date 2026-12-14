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
  assert.deepEqual(retag.impacts[0].affected, []);
  update({...permission,id:'mock-apply-permit',actions:['retag.apply'],retagDigest:retag.digest});
  const { DatabaseSync } = require('node:sqlite');
  const other = new DatabaseSync(path.join(state,'operations.sqlite'));
  try {
    const original = other.prepare('SELECT document FROM candidates').get().document;
    const replace = other.prepare('UPDATE candidates SET document=? WHERE id=?');
    const id = snapshot.intel[0]._id;
    replace.run(JSON.stringify({...JSON.parse(original), city:'北京、上海'}), id);
    await assert.rejects(operations.retag('retag.apply','mock-operation-stale',retag.digest), /RETAG_STALE/);
    assert.equal(feed.snapshot(NOW).intel[0].city,'北京、上海');
    replace.run(original,id);
  } finally { other.close(); }
  const saved = await operations.retag('retag.apply','mock-operation-apply',retag.digest);
  assert.equal(saved.updated,1);
  await assert.rejects(operations.retag('retag.apply','mock-operation-replay',retag.digest), /RETAG_PLAN_UNAVAILABLE/);
  const business = new DatabaseSync(path.join(state,'no-owner-data.sqlite'));
  const ops = new DatabaseSync(path.join(state,'operations.sqlite'));
  try {
    const id=snapshot.intel[0]._id;
    business.exec('CREATE TABLE event(seq INTEGER PRIMARY KEY, operation TEXT, input TEXT)');
    business.prepare('INSERT INTO event(operation,input) VALUES (?,?)').run('storeAgentLead',
      JSON.stringify({_id:'lead',sourceIntelId:id,description:'协助北京企业申请补贴'}));
    ops.exec("UPDATE candidates SET document=json_set(document,'$.city','北京','$.district','','$.park','')");
    const brief=JSON.parse(ops.prepare('SELECT document FROM daily_brief').get().document);
    brief.synthCards.政策.summary='仅北京企业适用';
    ops.prepare('UPDATE daily_brief SET document=?').run(JSON.stringify(brief));
    update({...permission,id:'mock-policy-plan',actions:['retag.dryRun'],retagIds:[id]});
    const change=await operations.retag('retag.dryRun','mock-policy-city');
    const plan=JSON.parse(ops.prepare('SELECT plan FROM retag WHERE digest=?').get(change.digest).plan);
    assert.equal(plan.records[0].fields.city,'上海');
    assert.equal(plan.records[0].disposition,'hold',JSON.stringify(change.impacts));
    assert.deepEqual(change.impacts[0].affected.map(x=>x.kind),['lead','brief']);
    update({...permission,id:'mock-policy-apply',actions:['retag.apply'],retagDigest:change.digest});
    await assert.rejects(operations.retag('retag.apply','mock-policy-held',change.digest),/RETAG_REVIEW_REQUIRED/);
    assert.equal(JSON.parse(ops.prepare('SELECT document FROM candidates').get().document).city,'北京');
  } finally { business.close(); ops.close(); }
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

test('retag separates ranking changes from versioned dependencies and unrelated leads', () => {
  const { retagImpact } = require('../../server/crawl-recovery/operations/live-runtime.cjs');
  const row = { _id:'item', subjectCompany:'甲公司', subject:'企业', city:'北京', eventChainId:'single', analysis:'甲公司拟投资' };
  const events = ['item','other'].map(id => ({ operation:'storeAgentLead',
    value:{ _id:id, sourceIntelId:id, scope:{ subject:'甲公司' } } }));
  const briefs = [{ date:'2026-09-20', featured:{ 行业:['item'] }, synthCards:{ 行业:'甲公司拟投资' } }];
  const impact = patch => retagImpact(row, { ...row, ...patch }, briefs, events, {}, [row]).affected;
  assert.deepEqual(impact({city:'上海'}), []);
  assert.deepEqual(impact({subjectCompany:' 甲公司 '}), []);
  const changed = {subjectCompany:'乙公司'};
  const before = impact(changed);
  assert.deepEqual(before.map(x=>x.kind), ['lead','brief','analysis']);
  events.push({operation:'editLead',value:{id:'item',title:'人工改动'}});
  assert.notEqual(impact(changed)[0].version, before[0].version);
  assert.deepEqual(impact(changed).slice(1), before.slice(1));
});

test('only synthesis gets intact qualified paragraphs, before optional background', () => {
  const item = { _id:'card', title:'原标题', summary:'原摘要', category:'行业',
    detail:['拟融资。','背景介绍。','适用条件：','一方或联合体最低出资五亿元。','【AI 分析，仅供参考】不应外发'].join('\n\n') };
  const data = {category:'行业',items:[item]};
  const read = envelope => JSON.parse(JSON.parse(envelope.body).messages.at(-1).content);
  const base = modelEnvelope('synthesizeIndustry',data);
  const result = read(base).items[0];
  assert.equal(result.summary,item.summary);
  assert.deepEqual(result.evidence.map(x=>x.paragraph),[1,3,4]);
  assert.equal(result.evidence[2].text,'一方或联合体最低出资五亿元。');
  assert.doesNotMatch(base.body,/不应外发/);
  assert.deepEqual(modelEnvelope('synthesizeIndustry',{...data,background:['附加']},
    {maxRequestBytes:Buffer.byteLength(base.body)}),base);
  assert.throws(()=>modelEnvelope('synthesizeIndustry',data,{maxInputTokens:base.conservativeInput-1}),/BRIEF_FACTS_EXCEED_PERMIT/);
  assert.equal(read(modelEnvelope('rankCategory',{category:'行业',candidates:[item]})).candidates[0].evidence,undefined);
});

test('scope corrections hold only dependent versions, preserving equivalent and ranking-only changes', () => {
  const { retagImpact } = require('../../server/crawl-recovery/operations/live-runtime.cjs');
  const row = { _id:'policy',category:'政策',city:'北京市',analysis:'适用范围为北京。',district:'海淀区' };
  const events = ['北京科技企业可申报','北京银行发布公告','上海企业可申报','海淀区企业适用'].map((description,i) =>
    ({operation:'storeAgentLead',value:{_id:String(i),sourceIntelId:'policy',description}}));
  const briefs = [{date:'today',featured:{政策:['policy'],行业:['other']},
    synthCards:{政策:{aiAnalysis:{企业:'面向北京市内企业'}},行业:'北京企业可申请'}}];
  const ids = patch => retagImpact(row,patch,briefs,events,{}).affected.map(x=>x.id);
  assert.deepEqual(ids({city:'上海'}),['0','today/政策','policy']);
  assert.deepEqual(ids({city:'北京'}),[]);
  assert.deepEqual(ids({city:'北京、上海'}),[]);
  assert.deepEqual(ids({district:'朝阳区'}),['3']);
  assert.deepEqual(ids({importance:4}),[]);
  row.analysis='仅限北京企业申报';
  assert.deepEqual(ids({city:'北京、上海'}),['policy']);
  row.city='上海、北京';
  assert.deepEqual(ids({city:'北京市/上海市'}),[]);
});

test('all three live card envelopes restore conditional narrow-screen tables without changing the fact contract', () => {
  const formats = {
    generatePolicyCard: /适用对象 \| 支持标准 \| 生效时间/,
    generatePeerCard: /机构或产品 \| 覆盖对象 \| 规模或费率/,
    generateIndustryCard: /交易或轮次 \| 投资方 \| 金额 \| 用途/
  };
  const payload = { article: { title: '隔离事实', content: '仅供请求组装测试' }, contract: { factDimensions: ['event'] } };
  for (const [method, header] of Object.entries(formats)) {
    const [instruction, input] = JSON.parse(modelEnvelope(method, payload).body).messages;
    assert.deepEqual(JSON.parse(input.content), payload);
    assert.match(instruction.content, header);
    assert.match(instruction.content, /事实不足时用自然段或列表/);
    assert.match(instruction.content, /2列每格最多50字，3列30字，4列20字，5列及以上15字/);
    assert.match(instruction.content, /100至300字事实导语/);
    assert.match(instruction.content, /AI 分析，仅供参考/);
    assert.match(instruction.content, /evidence 各维度用原文短句/);
  }
});
