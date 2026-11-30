'use strict';
const { check, freeze } = require('./contracts.cjs');
const DEFAULT_CAPS = Object.freeze({ ranking:3, categorySynth:3, management:3, researcher:3, marketing:3, bullets:1, partialRecompute:5, retagDryRun:40 });
function briefBudget({ caps={}, total=40 } = {}) {
  check(Number.isSafeInteger(total) && total>=0 && total<=40, 'INVALID_BUDGET');
  const limits={...DEFAULT_CAPS,...caps}, used=Object.fromEntries(Object.keys(DEFAULT_CAPS).map(k=>[k,0])); let count=0;
  for(const [k,v] of Object.entries(limits)) check(Object.hasOwn(DEFAULT_CAPS,k) && Number.isSafeInteger(v) && v>=0 && v<=DEFAULT_CAPS[k], 'INVALID_BUDGET');
  return { consume(stage, partial=false) {
    check(Object.hasOwn(limits,stage), 'INVALID_BUDGET');
    check(count<total && used[stage]<limits[stage] && (!partial || used.partialRecompute<limits.partialRecompute), 'BUDGET_EXCEEDED');
    used[stage]++; if(partial) used.partialRecompute++; count++;
  }, snapshot:()=>freeze({total:count,stages:{...used},limits:{...limits},runCap:total}) };
}
module.exports={DEFAULT_CAPS,briefBudget};
