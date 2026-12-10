'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { hash } = require('../../../scripts/simbank/release.cjs');
const { retrieve } = require('../../../scripts/simbank/adapter.cjs');
const { openFormalStore } = require('./formal-store.cjs');
const { readOperationsPermit, openOperationsPorts } = require('./live-provider.cjs');
const { openOperationsDictionary } = require('./live-dictionary.cjs');
const { list,detail,LIMITS } = require('../parser/compatibility.cjs');
const { planLegacyWorkflow } = require('../workflow/engine.cjs');
const { SEMANTIC_METHODS } = require('../workflow/budget.cjs');
const { buildBrief,validateDocument } = require('../brief/engine.cjs');
const { dayRange,shanghaiDate,statsFor } = require('../brief/snapshot.cjs');
const { categoryOf,eligible,validContent } = require('../brief/contracts.cjs');
const { RETAG_FIELDS,planRetagFields } = require('../../cloudbase-recovery/management/retag.cjs');

const directSource = Object.freeze({ id:'gzw-1', name:'上海市国资委', host:'www.gzw.sh.gov.cn',
  listEndpoint:'https://www.gzw.sh.gov.cn/shgzw_zxzx_gqdt/', parserId:'gzwsh', defaultCity:'上海', encoding:'utf-8' });
const allowable = new Set(['QUALITY_ACCEPTED','DUPLICATE_MERGE_PLANNED','SAME_BATCH_URL_GROUPED',
  'SAME_BATCH_TITLE_GROUPED','ANALYSIS_LIMIT_SKIPPED']);
const fullBrief = ['rankCategory','rankCategory','rankCategory','synthesizePolicy','synthesizePeer','synthesizeIndustry','generateBullets'];

function reviewState(file) {
  if (!fs.existsSync(file)) return { revision:0,rejected:new Set(),demoted:new Set(),reviewed:new Set() };
  const db = new DatabaseSync(file,{readOnly:true});
  try {
    const log=db.prepare(`SELECT seq,operation,input FROM event ORDER BY seq`).all();
    const rejected=new Set(),demoted=new Set(),reviewed=new Set();
    for (const entry of log) {
      if (entry.operation==='submitReview') {
        const review=JSON.parse(entry.input);
        reviewed.add(review.id);
        if (review.transition==='rejected') rejected.add(review.id);
      } else if (entry.operation==='applyBriefRevision') {
        const id=JSON.parse(entry.input).demotedId;
        if (id) demoted.add(id);
      }
    }
    return {revision:log.at(-1)?.seq||0,rejected,demoted,reviewed};
  } finally { db.close(); }
}

function createOperations({ config,state,reference,businessFile,history,openPack,now=Date.now,request,fetchSource,
  lookup=retrieve,cityParks,dictionaryFor=openOperationsDictionary }) {
  let dictionary;
  const localDictionary = () => dictionary ??= dictionaryFor(reference,directSource.host,cityParks);
  function prepareBriefContext(items) {
    try { return localDictionary().briefContext?.(items); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const hasPermit = action => {
    try { return readOperationsPermit(config,state,openPack().identity.manifest_sha256,now()).actions.includes(action); }
    catch { return false; }
  };
  function open(action,id) {
    if (!/^[a-zA-Z0-9_-]{12,96}$/.test(id)) throw Error('OPERATIONS_ID_REQUIRED');
    const pack=openPack();
    if(!readOperationsPermit(config,state,pack.identity.manifest_sha256,now()).actions.includes(action)) throw Error('REAL_DATA_DENIED');
    const store=openFormalStore(state);
    try {
      const ports=openOperationsPorts({config,state,manifest:pack.identity.manifest_sha256,store,action,id,now,request,fetchSource});
      return {pack,store,ports,close(){try {ports.close();} finally {store.close();}}};
    } catch(error) {store.close();throw error;}
  }
  const readReviews = () => reviewState(businessFile);
  const decorate = (rows, review) => rows.map(row=>({ ...row,
    rejected:row.rejected===true||review.rejected.has(row._id),briefDemoted:row.briefDemoted===true||review.demoted.has(row._id),
    publishTime:row.publishTime?.length===10 ? row.publishTime+'T00:00:00+08:00' : row.publishTime }));
  const archive = () => ({dataClass:'HISTORICAL',rows:history.data.dataset.intel.map(row=>({
    ...row, _id:'archive:'+row._id, categoryL1:row.category, publishTime:row.publishTime||row.publishDate, sources:row.sources||[]
  }))});
  function withKnowledge(runtime,method,data) {
    if (!data.article && !data.items || !/^(?:generate.*Card|backfillAnalysis|synthesize)/.test(method)) return data;
    const query=(data.article?.title || data.items.map(row=>row.title).join(' ')).replace(/[\u0000-\u001f]/g,' ').slice(0,180);
    const background=lookup(runtime.pack,query).slice(0,2).map(hit=>({id:hit.chunk_id,text:hit.text.slice(0,280)}));
    const dictionaryContext = method.startsWith('synthesize') && data.items?.length
      ? prepareBriefContext(data.items) : undefined;
    return {...data,background,...(dictionaryContext ? {dictionaryContext} : {})};
  }
  const runModel = (runtime,method,data) => runtime.ports.model(method,withKnowledge(runtime,method,data));

  async function brief(runtime,{date,force}={}) {
    if (date!==undefined) dayRange(date);
    const review=readReviews();
    const rows=decorate(runtime.store.rows(),review).filter(row => validContent(row)&&!row.rejected&&!row.isHidden&&!row.isReverseExample);
    const day=date||rows.map(row=>row.ingestedDate).sort().at(-1);
    if (day && Object.hasOwn(history.data.dataset.briefs,day)) throw Error('HISTORICAL_BRIEF_READ_ONLY');
    const population=rows.filter(row=>row.ingestedDate===day);
    if (!population.length) return {status:'NO_VALID_INTEL',date:day??null};
    const previous=runtime.store.briefs().find(doc=>doc.date===day);
    const snapshot={date:day,stats:statsFor(population),cards:population.filter(eligible)};
    const config=history.data.operations;
    const result=await buildBrief(snapshot,previous,(method,data)=>runModel(runtime,method,data),now(),{force,combinedRoles:true,
      priorityIndustries:config.priority,themeIndustries:config.themes.map(theme=>theme.industry)});
    const document=result.skipped?{...previous,stats:result.stats,pool:result.pool}:result.document;
    if (result.skipped&&JSON.stringify(previous)===JSON.stringify(document)) return {status:'FEATURED_UNCHANGED',date:day};
    document.updatedAt=new Date(now()).toISOString();
    validateDocument(document,snapshot.cards);
    runtime.pack.verify();
    runtime.ports.current();
    if (readReviews().revision!==review.revision) throw Error('BRIEF_SNAPSHOT_CHANGED');
    runtime.store.saveBrief(document);
    return {status:result.skipped?'FEATURED_UNCHANGED':'SAVED',date:day};
  }
  async function crawl(id) {
    if (typeof id !== 'string' || id.length > 91) throw Error('OPERATIONS_ID_REQUIRED');
    const runtime=open('crawl',id);
    const runId='live-'+id;
    const receipt={dataClass:'PRODUCTION',productionExecution:true,runId,beijingDate:shanghaiDate(now()),
      status:'FAILED',counts:{parsedDirect:0,parsedSearch:0,staged:0,merged:0}};
    try {
      const grant=runtime.ports.permit;
      const allowed=grant.sources?.find(row=>row.id===directSource.id&&row.listEndpoint===directSource.listEndpoint);
      if (!allowed || grant.caps.fetch<2 || grant.caps.model<15 || !grant.actions.includes('brief.generate') ||
          !/^\/[a-zA-Z0-9_./-]+\/$/.test(allowed.pathPrefix)||!new URL(directSource.listEndpoint).pathname.startsWith(allowed.pathPrefix)) throw Error('OPERATIONS_SOURCE_DENIED');
      runtime.ports.preflight(['evaluateSource','evaluateStage1','evaluatePolicyStage2','secondaryCheck','generatePolicyCard',
        'backfillAnalysis','generateTags','batchQualityReview',...fullBrief]);
      const source={...directSource,pathPrefix:allowed.pathPrefix,maxItems:1};
      const raw=await runtime.ports.source(source.listEndpoint,LIMITS.list,source);
      const [first]=list(raw,source,source.encoding);
      const article=first && detail(await runtime.ports.source(first.url,LIMITS.detail,source),first,source,source.encoding);
      const articles=article?.date?[{...article,id:'article-1',sourceId:source.id,sourceName:source.name,defaultCity:source.defaultCity}]:[];
      receipt.counts.parsedDirect=articles.length;
      const review=readReviews();
      const dictionary=localDictionary();
      const model=Object.fromEntries(SEMANTIC_METHODS.map(method=>[method,data=>runModel(runtime,method,data)]));
      const workflow=await planLegacyWorkflow({articles,now:now(),crawlRunId:runId,analysisLimit:1,budget:{maxRunCalls:8}},
        {model,dictionary,database:{readSnapshot:()=>({dataClass:'PRODUCTION',rows:decorate(runtime.store.rows(),review)})},
          historicalReference:{readSnapshot:archive}},'PRODUCTION');
      const failed=workflow.results.find(row=>row.state!=='REJECTED_BY_RULE'&&!allowable.has(row.code));
      if(failed) throw Error(failed.code||'CRAWL_WORKFLOW_FAILED');
      runtime.ports.current();
      runtime.pack.verify();
      if (readReviews().revision!==review.revision) throw Error('CRAWL_SNAPSHOT_CHANGED');
      receipt.counts.staged=workflow.results.filter(row=>row.storagePlan).length;
      receipt.status='BRIEF_PENDING';
      runtime.store.saveCrawl(receipt,workflow,now(),new Map(articles.map(a=>[a.sourceId+'\0'+a.sourceName,a.url])),review.reviewed);
      try { receipt.brief=await brief(runtime);receipt.status='SAVED'; }
      catch(error) {receipt.brief={status:'FAILED',code:error.code||error.message};receipt.status='BRIEF_FAILED';}
      runtime.store.saveBrief(null,receipt);
      return receipt;
    } catch (error) {
      if (receipt.status!=='FAILED'&&receipt.status!=='BRIEF_PENDING') throw error;
      const failure={...receipt,status:'FAILED',code:error.code||error.message,counts:{...receipt.counts,staged:0,merged:0}};
      // A committed successful batch is immutable on upstream retry or after partial failure.
      runtime.store.saveCrawl(failure,null,now(),new Map());
      return failure;
    } finally { runtime.close(); }
  }
  function openBriefCall(id) {
    const runtime=open('brief.recompute',id);
    try { runtime.ports.preflight(['synthesizePolicy','generateBullets']); }
    catch(error) { runtime.close(); throw error; }
    return { call:(method,data)=>runModel(runtime,method,data),
      verify:()=>{runtime.ports.current();runtime.pack.verify();}, close:()=>runtime.close() };
  }
  async function generateBrief(id,options) {
    const runtime=open('brief.generate',id);
    try {runtime.ports.preflight(fullBrief);return await brief(runtime,options);} finally {runtime.close();}
  }
  async function retag(action,id,value) {
    const runtime=open(action,id);
    try {
      if(action==='retag.apply') {
        if(runtime.ports.permit.retagDigest!==value) throw Error('RETAG_APPROVAL_REQUIRED');
        const review=readReviews();
        return runtime.store.applyRetag(value,(plan,rows)=>{
          if(hash(JSON.stringify(plan))!==value||now()>=plan.expiresAt) throw Error('RETAG_PLAN_INVALID');
          runtime.ports.current();
          return plan.records.map(({id:target,before,fields})=>{
            const row=rows.find(item=>item._id===target);
            if(!row||review.rejected.has(target)||hash(JSON.stringify(row))!==before||
              Object.keys(fields).length!==RETAG_FIELDS.length||!Object.keys(fields).every(key=>RETAG_FIELDS.includes(key))) throw Error('RETAG_STALE');
            return {...row,...fields};
          });
        });
      }
      const ids=runtime.ports.permit.retagIds;
      if(!Array.isArray(ids)||!ids.length||ids.length>20||new Set(ids).size!==ids.length) throw Error('RETAG_SCOPE_INVALID');
      runtime.ports.preflight(ids.flatMap(()=>['evaluatePolicyStage2','generateTags']));
      const review=readReviews();
      const dictionary=localDictionary(), rows=runtime.store.rows();
      const records=[];
      for(const target of ids) {
        const row=rows.find(item=>item._id===target);
        if(!row||!validContent(row)||review.rejected.has(target)) throw Error('RETAG_SCOPE_INVALID');
        const fields=await planRetagFields(row,(method,data)=>runModel(runtime,method,data),dictionary);
        records.push({id:target,before:hash(JSON.stringify(row)),fields});
      }
      const plan={records,expiresAt:now()+3600000};
      const digest=hash(JSON.stringify(plan));
      runtime.ports.current();
      runtime.store.saveRetag(digest,plan);
      return {status:'PLANNED',digest,count:records.length};
    } finally {runtime.close();}
  }
  return { hasPermit,crawl,generateBrief,openBriefCall,retag };
}

module.exports={createOperations};
