'use strict';
const HARD_MAX=Object.freeze({sourceFetches:38,searchCalls:118,semanticCalls:80,dbCandidateWrites:10,runtimeMs:600000});
function bounded(n,max){if(!Number.isSafeInteger(n)||n<0||n>max)throw Error('CRAWLER_BUDGET_INVALID');return n;}
function CrawlerRunPlan({listEndpoints=0,detailFetches=0,redirects=0,searchCalls=0,maxCandidates=0,runtimeMs=60000}={}){
 bounded(listEndpoints,26);bounded(detailFetches,6);bounded(redirects,6);bounded(searchCalls,118);bounded(maxCandidates,10);bounded(runtimeMs,HARD_MAX.runtimeMs);
 return Object.freeze({sourceFetches:listEndpoints+detailFetches+redirects,searchCalls,semanticCalls:maxCandidates*8,dbCandidateWrites:maxCandidates,runtimeMs,maxCandidates,productionExecution:false,schedulerEnabled:false,storageMode:'PLAN_ONLY',realCalls:0});
}
class CrawlerBudget {
 #plan;#used={sourceFetches:0,searchCalls:0,semanticCalls:0,dbCandidateWrites:0,runtimeMs:0};#clock;#start;
 constructor(plan,limits=HARD_MAX,clock=()=>0){for(const k of Object.keys(HARD_MAX)){bounded(limits[k],HARD_MAX[k]);bounded(plan[k],limits[k]);}this.#plan={...plan};this.#clock=clock;this.#start=clock();if(!Number.isFinite(this.#start))throw Error('CLOCK_INVALID');}
 consume(kind,amount=1){if(!Object.hasOwn(this.#used,kind)||kind==='runtimeMs')throw Error('BUDGET_KIND');bounded(amount,HARD_MAX[kind]);this.checkTime();if(this.#used[kind]+amount>this.#plan[kind])throw Error('CRAWLER_BUDGET_EXCEEDED');this.#used[kind]+=amount;}
 checkTime(){const elapsed=this.#clock()-this.#start;if(!Number.isFinite(elapsed)||elapsed<0||elapsed>this.#plan.runtimeMs)throw Error('CRAWLER_TIMEOUT');this.#used.runtimeMs=elapsed;}
 snapshot(){return {estimatedMax:{...this.#plan},actual:{...this.#used}};}
}
module.exports={HARD_MAX,CrawlerRunPlan,CrawlerBudget};
