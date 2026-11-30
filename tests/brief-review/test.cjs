'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const guard=require('./hard-guard.cjs');
function contract(name,fn){test(name,async()=>{const before=guard.snapshot();try{await fn();}finally{assert.equal(guard.snapshot(),before,'Unexpected external-capability attempt, even if swallowed');}});}
module.exports={test:contract,assert};
