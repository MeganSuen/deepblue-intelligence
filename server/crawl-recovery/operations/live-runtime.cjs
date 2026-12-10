'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { hash } = require('../../../scripts/simbank/release.cjs');
const { retrieve } = require('../../../scripts/simbank/adapter.cjs');
const { withEvidence } = require('../../../scripts/agent/history-ranking.cjs');
const { openFormalStore } = require('./formal-store.cjs');
const { readOperationsPermit, openOperationsPorts } = require('./live-provider.cjs');
const { openOperationsDictionary } = require('./live-dictionary.cjs');
const { list,detail,LIMITS } = require('../parser/compatibility.cjs');
const { planLegacyWorkflow } = require('../workflow/engine.cjs');
const { SEMANTIC_METHODS } = require('../workflow/budget.cjs');
const { buildBrief,validateDocument } = require('../brief/engine.cjs');
const { dayRange,shanghaiDate,statsFor,currentBrief } = require('../brief/snapshot.cjs');
const { categoryOf,eligible,validContent } = require('../brief/contracts.cjs');
const { RETAG_FIELDS,planRetagFields } = require('../../cloudbase-recovery/management/retag.cjs');

const { cityLabels, normalizeGeography } = require('../../../miniprogram/utils/intel-geography');
const { sourceIdentity } = require('../../../scripts/dictionaries/context.cjs');
const { nameKey } = require('../dedupe/index.cjs');
const directSource = Object.freeze({ id:'gzw-1', name:'上海市国资委', host:'www.gzw.sh.gov.cn',
  listEndpoint:'https://www.gzw.sh.gov.cn/shgzw_zxzx_gqdt/', parserId:'gzwsh', defaultCity:'上海', encoding:'utf-8' });
const allowable = new Set(['QUALITY_ACCEPTED','DUPLICATE_MERGE_PLANNED','SAME_BATCH_URL_GROUPED',
  'SAME_BATCH_TITLE_GROUPED','ANALYSIS_LIMIT_SKIPPED']);
const fullBrief = ['rankCategory','rankCategory','rankCategory','synthesizePolicy','synthesizePeer','synthesizeIndustry','generateBullets'];

function reviewState(file, includeDependencies = false) {
  if (!fs.existsSync(file)) return { revision:0,rejected:new Set(),demoted:new Set(),reviewed:new Set(), dependencies:[] };
  const db = new DatabaseSync(file,{readOnly:true});
  try {
    const log=db.prepare(`SELECT seq,operation,input FROM event ORDER BY seq`).all();
    const rejected=new Set(),demoted=new Set(),reviewed=new Set();
    const dependencies = [];
    for (const entry of log) {
      if (includeDependencies && ['storeAgentLead','editLead','adoptLead','applyBriefRevision'].includes(entry.operation)) {
        dependencies.push({ seq:entry.seq, operation:entry.operation, value:JSON.parse(entry.input) });
      }
      if (entry.operation==='submitReview') {
        const review=JSON.parse(entry.input);
        reviewed.add(review.id);
        if (review.transition==='rejected') rejected.add(review.id);
      } else if (entry.operation==='applyBriefRevision') {
        const id=JSON.parse(entry.input).demotedId;
        if (id) demoted.add(id);
      }
    }
    return {revision:log.at(-1)?.seq||0,rejected,demoted,reviewed,dependencies};
  } finally { db.close(); }
}

// Ignore ordering, punctuation, duplicate labels and directory-confirmed spelling.
function conclusionUses(value, predicate) {
  if (typeof value === 'string') return value.normalize('NFKC').split(/[。;!?\n]/).some(predicate);
  return Boolean(value && typeof value === 'object' && Object.values(value).some(v => conclusionUses(v, predicate)));
}

function namesScope(sentence, name, policy) {
  for (let i = sentence.indexOf(name); i >= 0; i = sentence.indexOf(name, i + name.length)) {
    const before = sentence.slice(0, i), after = sentence.slice(i + name.length);
    if (/^(?:银行|证券|大学|分行|日报|交易所)/.test(after)) continue;
    if (/(?:位于|落地|发生在|注册于|举办地|实施地|适用|面向|覆盖|针对|仅限|限于|范围)(?:于|为|是|包括|:)?\s*$/.test(before) ||
        /^(?:市|区)?(?:的)?(?:落地|注册|设立|投产|举办|举行|建设|实施|开展|试点)/.test(after)) return true;
    if (policy && /^(?:市|区)?(?:的)?(?:内|全域|全市|各区|辖区|地区|范围|本地|园区|申报|申请|适用|政策|补贴|可享|符合|[、及和]|[\u3400-\u9fff]{0,8}(?:企业|机构|项目|客户|单位|主体|居民|高校))/.test(after)) return true;
  }
  return false;
}

function changedScope(row, next, dictionary) {
  const labels = item => {
    const normalize = dictionary.normalizeGeography || normalizeGeography;
    const { districts, parks } = normalize(item.city, item.district, item.park);
    return [cityLabels(item.city), districts, parks].map(list => new Set(list));
  };
  const before = labels(row), after = labels(next);
  const diff = (a,b) => a.flatMap((set,i) => [...set].filter(name => !b[i].has(name)));
  const removed = diff(before,after), added = diff(after,before);
  if (!removed.length && !added.length) return null;
  const lostCity = [...before[0]].some(city => !after[0].has(city));
  const policy = [row,next].some(item => (item.categoryL1 || item.category) === '政策');
  return value => conclusionUses(value, sentence => {
    if (removed.some(name => namesScope(sentence, name, policy))) return true;
    if (!policy) return false;
    if (lostCity && /本地企业|本市|辖区内|当地企业|属地申报/.test(sentence)) return true;
    // Expansion does not contradict eligibility in a retained city.
    return added.length && /仅限|仅面向|只适用|仅适用|限于|不适用|不在范围/.test(sentence) &&
      [...before.flatMap(set => [...set]), ...added].some(name => sentence.includes(name));
  });
}

// Keep version checks local to the affected source. An unresolved change is
// recorded in the approved plan but cannot invalidate a user's earlier work.
function retagImpact(row, fields, briefs, dependencies, dictionary, rows = []) {
  fields = { ...row, ...fields };
  const previous = nameKey(row.subjectCompany);
  const next = nameKey(fields.subjectCompany);
  const actorChanged = previous !== next && sourceIdentity(row, row.subjectCompany, fields.subjectCompany, dictionary) !== true;
  const typeChanged = Boolean(row.subject && fields.subject !== row.subject);
  const changes = Object.keys(fields).filter(key => JSON.stringify(row[key]) !== JSON.stringify(fields[key]));
  const affected = [];
  const record = (kind, id, value) => affected.push({kind,id,version:hash(JSON.stringify(value))});
  const usesScope = changedScope(row, fields, dictionary);
  const identityChanged = actorChanged || typeChanged;
  if (identityChanged || usesScope) {
    const leads = new Map();
    const revisions = new Map();
    for (const event of dependencies) {
      const { operation, value } = event;
      if (operation === 'applyBriefRevision') revisions.set(value.date, value);
      if (operation === 'storeAgentLead' && value.sourceIntelId === row._id) leads.set(value._id, [event]);
      if (operation === 'editLead' || operation === 'adoptLead') leads.get(value.id)?.push(event);
    }
    for (const [id, events] of leads) {
      const lead = events[0].value;
      const actor = nameKey(lead.scope?.subject || lead.subjectCompany);
      const { title, description, actionSuggestion, todoTitle, scope } = lead;
      if ((identityChanged && (typeChanged || !actor || !previous || sourceIdentity(row, previous, actor, dictionary) === true)) ||
          usesScope?.([title, description, actionSuggestion, todoTitle, scope])) record('lead', id, events);
    }
    for (const brief of briefs) {
      const revision = revisions.get(brief.date);
      let current = brief;
      if (revision) {
        const active = rows.filter(item => item.ingestedDate === brief.date && !item.rejected &&
          !item.isHidden && !item.isReverseExample && item.reviewStatus !== 'rejected');
        if (revision.origin === hash(JSON.stringify(currentBrief(brief, active)))) current = revision.document;
      }
      for (const [category, ids] of Object.entries(current.featured || {})) {
        if (!ids.includes(row._id)) continue;
        const card = current.synthCards?.[category];
        const output = [ids, card, current.briefBullets?.[category]];
        const conclusion = typeof card === 'string' ? card : [card?.title, card?.summary, card?.detail, card?.aiAnalysis];
        if ((identityChanged && (typeChanged || !previous || JSON.stringify(output).normalize('NFKC').toLowerCase().includes(previous))) ||
            usesScope?.([conclusion, current.briefBullets?.[category]])) {
          record('brief', brief.date + '/' + category, output);
        }
      }
    }
    const analysis = row.analysis || row.detail?.split('【AI 分析')[1];
    if (analysis && ((identityChanged && (typeChanged || !previous || analysis.normalize('NFKC').toLowerCase().includes(previous))) || usesScope?.(analysis))) {
      record('analysis', row._id, analysis);
    }
  }
  if (row.eventChainId && (actorChanged || typeChanged ||
      (fields.eventFingerprint !== row.eventFingerprint && row.eventFingerprint))) {
    const linked = rows.filter(other => other._id !== row._id && other.eventChainId === row.eventChainId);
    if (linked.length) record('chain', row.eventChainId, linked.map(other =>
      [other._id, other.subjectCompany, other.eventFingerprint]));
  }
  return { changes, affected };
}

function createOperations({ config,state,reference,businessFile,history,openPack,now=Date.now,request,fetchSource,
  lookup=retrieve,cityParks,rankingEvidence,dictionaryFor=openOperationsDictionary }) {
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
  const decorate = (rows, review) => rows.map(row=>({ ...row, ...localDictionary().effectiveFields?.(row),
    rejected:row.rejected===true||review.rejected.has(row._id),briefDemoted:row.briefDemoted===true||review.demoted.has(row._id),
    publishTime:row.publishTime?.length===10 ? row.publishTime+'T00:00:00+08:00' : row.publishTime }));
  const archive = () => ({dataClass:'HISTORICAL',rows:history.data.dataset.intel.map(row=>withEvidence(row,rankingEvidence)).map(row=>({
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
      catch(error) {receipt.brief={status:'FAILED',code:error.code||error.message,
        ...(error.message==='BRIEF_FACTS_EXCEED_PERMIT' && {inputLimits:error.inputLimits})};receipt.status='BRIEF_FAILED';}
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
        return runtime.store.applyRetag(value,(plan,rows)=>{
          const review=reviewState(businessFile,true);
          if(hash(JSON.stringify(plan))!==value||now()>=plan.expiresAt) throw Error('RETAG_PLAN_INVALID');
          runtime.ports.current();
          const applicable = plan.records.filter(record => record.disposition === 'apply' && record.impact?.affected.length === 0);
          if (!applicable.length) throw Error('RETAG_REVIEW_REQUIRED');
          const dictionary = localDictionary();
          if (plan.dictionary !== dictionary.edition?.()) throw Error('RETAG_STALE');
          const briefs = runtime.store.briefs();
          const patches = applicable.map(({id:target,before,fields,impact})=>{
            const row=rows.find(item=>item._id===target);
            if(!row||review.rejected.has(target)||hash(JSON.stringify(row))!==before||
              Object.keys(fields).length!==RETAG_FIELDS.length||!Object.keys(fields).every(key=>RETAG_FIELDS.includes(key))) throw Error('RETAG_STALE');
            const current = retagImpact(row,fields,briefs,review.dependencies,dictionary,rows);
            if (hash(JSON.stringify(current)) !== hash(JSON.stringify(impact))) throw Error('RETAG_STALE');
            return {...row,...fields};
          });
          if (readReviews().revision !== review.revision) throw Error('RETAG_STALE');
          return patches;
        });
      }
      const ids=runtime.ports.permit.retagIds;
      if(!Array.isArray(ids)||!ids.length||ids.length>20||new Set(ids).size!==ids.length) throw Error('RETAG_SCOPE_INVALID');
      runtime.ports.preflight(ids.flatMap(()=>['evaluatePolicyStage2','generateTags']));
      const review=reviewState(businessFile,true);
      const dictionary=localDictionary(), rows=runtime.store.rows();
      const records=[];
      for(const target of ids) {
        const row=rows.find(item=>item._id===target);
        if(!row||!validContent(row)||review.rejected.has(target)) throw Error('RETAG_SCOPE_INVALID');
        const themeIndustries=(history.data.operations?.themes || []).map(theme=>theme.industry);
        const fields=await planRetagFields(row,(method,data)=>runModel(runtime,method,data),dictionary,{themeIndustries});
        const impact=retagImpact(row,fields,runtime.store.briefs(),review.dependencies,dictionary,rows);
        records.push({disposition:impact.affected.length ? 'hold' : 'apply',id:target,before:hash(JSON.stringify(row)),fields,impact});
      }
      const plan={records,dictionary:dictionary.edition?.(),expiresAt:now()+3600000};
      const digest=hash(JSON.stringify(plan));
      runtime.ports.current();
      runtime.store.saveRetag(digest,plan);
      return {status:'PLANNED',digest,count:records.length, impacts:records.map(({id,disposition,impact})=>({id,disposition,...impact}))};
    } finally {runtime.close();}
  }
  return { hasPermit,crawl,generateBrief,openBriefCall,retag };
}

module.exports={createOperations,retagImpact};
