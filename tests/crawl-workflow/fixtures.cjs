"use strict";
const { createSyntheticDictionary } = require('../../server/crawl-recovery/dictionary/interface.cjs');
const dictionaryFixture = require('../../server/crawl-recovery/dictionary/synthetic-fixtures.cjs');
const NOW = Date.parse('2026-09-20T00:00:00Z');
const ANALYSIS = '【AI 分析，仅供参考】\n该合成事件可能缩短技术验证周期；后续仍需观察实施结果，不能据此推定收入、融资或授信结果。';
const CATEGORY = {
  政策: { subject:'政府',l2:'科技政策',title:'合成部门发布科研验证资助办法',finalTitle:'科研验证获得合成资金支持',
    facts:{ policySubject:'合成科技管理部门',policyAction:'发布科研验证资助办法',applicableScope:'面向合成园区研发企业',timing:'2026年9月18日' },
    assessment:{ policyAction:true,technologyFinanceRelevance:true,scopeSupported:true },
    checks:{ technologyFinanceRelevance:true,factAnalysisSeparated:true,supportedImplications:true,noInternalAdvice:true } },
  同业: { subject:'银行',l2:'产品发布',title:'合成研发银行推出验证阶段服务方案',finalTitle:'合成银行上线研发验证服务',
    facts:{ actor:'合成研发银行',action:'推出研发验证服务',mechanism:'依据合成项目验证节点安排服务',audience:'面向合成研发企业' },
    assessment:{ bankAction:true,technologyFinanceRelevance:true,observableMechanism:true },
    checks:{ observableFacts:true,transferableImplications:true,factAnalysisSeparated:true,supportedImplications:true,noInternalAdvice:true } },
  行业: { subject:'企业',l2:'集成电路·技术突破',title:'合成芯源公司完成新型芯片试产验证',finalTitle:'合成芯源芯片通过试产验证',
    facts:{ event:'完成新型芯片试产验证',subject:'合成芯源公司',technologyChain:'用于合成集成电路制造环节',commercialization:'进入合成客户试用阶段' },
    assessment:{ materialEvent:true,technologyChainRelevance:true,scopeSupported:true },
    checks:{ materialEvent:true,whyItMatters:true,factAnalysisSeparated:true,supportedImplications:true,noInternalAdvice:true } }
};
function scenario(category='行业', id='SYNTHETIC_A') {
  const spec = CATEGORY[category];
  const factual = Object.values(spec.facts).join('，')+'。';
  const lead = factual + '以下信息均为离线测试构造，描述项目验证、适用对象与实施范围。材料明确记录了当前进度及对应环节，后续效果尚未得到实际验证。参与主体在合成公告中说明了实施条件、观察指标以及下一阶段安排，并保留对执行结果的进一步核实。';
  const points = [
    '- 实施情况：'+factual+'合成材料列明了执行步骤和观察口径，当前已披露的信息仅覆盖本次阶段性进展，不能推断未披露的经营数据。',
    '- 适用边界：本次测试采用虚构主体和虚构事件，适用范围由上述事实限定。相关材料区分了已经完成的事项和仍待验证的环节，所有量化结论均需原始证据支持。',
    '- 后续进度：参与方将按公开安排继续验证并披露结果。本卡只记录已描述的合成事实，尚未披露的融资金额、收益、订单和客户数量不在事实范围内。'
  ];
  const detail=lead+'\n\n'+points.join('\n')+'\n\n'+ANALYSIS;
  const summary='合成主体公布一项科研验证进展，说明了本次行动、适用对象和实施范围，并披露下一阶段观察安排。该材料为离线测试构造，所列事实均可追溯到合成来源，未披露的经营和融资信息不作推定。';
  const article={ id,title:spec.title,content:lead+'\n'+points.join('\n'),url:`https://${id.toLowerCase()}.example.test/article`,sourceName:'合成专业来源',sourceId:'synthetic-source',date:'2026-09-18T00:00:00Z' };
  return { article, category,
    responses:{ evaluateSource:{ reliable:true,reason:'合成可信来源' },evaluateStage1:{ categoryL1:category },
      ['evaluate'+({政策:'Policy',同业:'Peer',行业:'Industry'}[category])+'Stage2']:{ relevant:true,subject:spec.subject,categoryL2:spec.l2,industries:['集成电路'],city:'上海',assessment:{...spec.assessment} },
      secondaryCheck:{ relevant:true,reason:'合成事件符合标准' },
      ['generate'+({政策:'Policy',同业:'Peer',行业:'Industry'}[category])+'Card']:{ title:spec.finalTitle,summary,detail,importance:'normal',evidence:{...spec.facts},assessment:{...spec.checks} },
      backfillAnalysis:{ analysis:'该合成进展可能改善研发验证条件，后续实施效果仍需继续观察。' },
      generateTags:{ subjectCompany:category==='行业'?'合成芯源公司':category==='同业'?'合成研发银行':'',district:'',park:'',eventFingerprint:`${id}_合成验证_20260918` } },
    qualityDecision:'keep'
  };
}
class DeterministicFakeModel {
  constructor(scenarios) { this.scripts=new Map(scenarios.map(x=>[x.article.id,x])); this.calls=[]; }
  respond(method,payload) {
    this.calls.push({ method,payload:structuredClone(payload) });
    if (method==='batchQualityReview') {
      if (this.batchResponse!==undefined) return structuredClone(this.batchResponse);
      return payload.entries.map((entry,index)=>({index,decision:this.scripts.get(entry.id)?.qualityDecision || 'keep',reason:'合成批审结论'}));
    }
    const value=this.scripts.get(payload.id)?.responses[method];
    if (value?.fixtureError) throw Error('SYNTHETIC_PROVIDER_ERROR');
    if (value===undefined) throw Error('MISSING_SYNTHETIC_RESPONSE');
    return structuredClone(value);
  }
}
for (const method of require('../../server/crawl-recovery/workflow/budget.cjs').SEMANTIC_METHODS) {
  DeterministicFakeModel.prototype[method]=function(payload) { return this.respond(method,payload); };
}
class SyntheticDatabase {
  constructor(rows=[]) { this.rows=structuredClone(rows);this.reads=0;this.writeAttempts=0; }
  readSnapshot() { this.reads++;if(this.failRead)throw Error('SYNTHETIC_DATABASE_ERROR');return {dataClass:'SYNTHETIC',rows:structuredClone(this.rows)}; }
}
for(const key of ['insert','add','update','remove','delete','set','upsert','batch','transaction']) SyntheticDatabase.prototype[key]=function(){this.writeAttempts++;throw Error('R1_DATABASE_WRITE_FORBIDDEN');};
function rig(scenarios,rows=[]) {
  const model=new DeterministicFakeModel(scenarios),database=new SyntheticDatabase(rows);
  return {model,database,dictionary:createSyntheticDictionary(dictionaryFixture)};
}
function input(scenarios,extra={}) {return {articles:scenarios.map(x=>x.article),now:NOW,crawlRunId:'SYNTHETIC_R1_RUN',...extra};}
function historicalRow(extra={}) {return {_id:'SYNTHETIC_EXISTING',title:'完全不同的历史合成标题',originalUrl:'https://history.example.test/old',categoryL1:'行业',categoryL2:'集成电路·技术突破',subject:'企业',subjectCompany:'合成芯源公司',eventFingerprint:'different_event',publishTime:'2026-09-19T00:00:00Z',createdAt:'2026-09-19T00:00:00Z',sources:[{name:'合成旧来源',id:'old'}],sourceCount:1,sourcesDisplay:'合成旧来源',published:false,rejected:false,reviewStatus:'kept',eventChainId:'SYNTHETIC_CHAIN',...extra};}
module.exports={NOW,ANALYSIS,CATEGORY,scenario,DeterministicFakeModel,SyntheticDatabase,rig,input,historicalRow};
