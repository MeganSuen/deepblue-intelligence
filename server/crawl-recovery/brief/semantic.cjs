'use strict';
const { CATEGORIES, ROLES, check, freeze, text, unique } = require('./contracts.cjs');
const SYNTH_CONTRACTS = freeze({
  政策:{name:'PolicyBriefSynth',method:'synthesizePolicy',facts:['issuer','instrument','scope'],checks:['policyScopeSupported','factsSeparated']},
  同业:{name:'PeerBriefSynth',method:'synthesizePeer',facts:['actor','mechanism','audience'],checks:['observableBankAction','factsSeparated']},
  行业:{name:'IndustryBriefSynth',method:'synthesizeIndustry',facts:['event','technologyChain','implication'],checks:['materialEventSupported','factsSeparated']}
});
const METHODS = freeze({ rankCategory:'ranking', synthesizePolicy:'categorySynth', synthesizePeer:'categorySynth', synthesizeIndustry:'categorySynth', analyzeManagement:'management', analyzeResearcher:'researcher', analyzeMarketing:'marketing', generateBullets:'bullets', evaluatePolicyStage2:'retagDryRun', evaluatePeerStage2:'retagDryRun', evaluateIndustryStage2:'retagDryRun', generateTags:'retagDryRun' });
function citations(value, allowed) { unique(value); check(value.length>0 && value.every(id=>allowed.includes(id)), 'INVALID_CITATION'); return value; }
async function synthesize(category, items, call, { combinedRoles = false } = {}) {
  if (!items.length) return {card:null,roles:Object.fromEntries(ROLES.map(r=>[r,'MISSING']))};
  const contract=SYNTH_CONTRACTS[category], ids=items.map(r=>r._id);
  const result=await call(contract.method,{category,items,contract,...(combinedRoles && { roles:ROLES })});
  check(result && contract.facts.every(k=>typeof result.facts?.[k]==='string' && result.facts[k].length>0) && contract.checks.every(k=>result.assessment?.[k]===true), 'SYNTH_CONTRACT_INVALID');
  citations(result.sourceIds,ids);
  const card={title:text(result.title),summary:text(result.summary),detail:text(result.detail),aiAnalysis:{}};
  const roles={}; const failures=[];
  if (combinedRoles) {
    for (const role of ROLES) card.aiAnalysis[role] = text(result.aiAnalysis?.[role]?.trim());
    check(new Set(Object.values(card.aiAnalysis)).size === ROLES.length, 'ROLE_CONTRACT_INVALID');
    return {card,roles:Object.fromEntries(ROLES.map(role=>[role,'SUCCESS']))};
  }
  for (const [i,method] of ['analyzeManagement','analyzeResearcher','analyzeMarketing'].entries()) {
    const role=ROLES[i];
    try { const out=await call(method,{category,items,synth:{...card,aiAnalysis:undefined},perspective:role});
      check(out?.perspective===role,'ROLE_CONTRACT_INVALID'); citations(out.sourceIds,ids); card.aiAnalysis[role]=text(out.text); roles[role]='SUCCESS';
    } catch(e) { roles[role]=e.code==='SEMANTIC_OUTPUT_INVALID'?'MISSING':'ERROR'; failures.push(e); }
  }
  if (failures.length) { const error=failures.find(e=>e.code==='BUDGET_EXCEEDED') || failures[0]; error.roleStatus=roles; throw error; }
  return {card,roles};
}
async function bulletsFor(featured, synthCards, call) {
  const active=CATEGORIES.filter(c=>featured[c].length && synthCards[c]);
  if(!active.length) return Object.fromEntries(CATEGORIES.map(c=>[c,'']));
  const response=await call('generateBullets',{featured,synthCards});
  const bullets={};
  for(const c of CATEGORIES) {
    if(!active.includes(c)) { check(!response?.bullets?.[c] && !(response?.sourceIds?.[c] || []).length,'INVALID_BULLETS'); bullets[c]=''; continue; }
    bullets[c]=text(response?.bullets?.[c]); citations(response.sourceIds?.[c],featured[c].map(r=>r._id));
  }
  return bullets;
}
module.exports={SYNTH_CONTRACTS,METHODS,synthesize,bulletsFor};
