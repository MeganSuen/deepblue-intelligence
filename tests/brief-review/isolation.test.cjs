'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {scan,inspect}=require('./security-scan.cjs');
const {rig}=require('./fixtures.cjs');
test('hard isolation blocks network, provider/CloudBase/BOCHA/SMTP SDKs, child process and production writes',()=>{
  for(const id of ['node:http','node:https','node:http2','node:net','node:tls','node:dns','node:dgram','node:child_process','node:worker_threads','node:vm','@cloudbase/node-sdk','wx-server-sdk','openai','qwen','deepseek','glm','bocha','nodemailer'])assert.throws(()=>require(id),/DENIED/);
  assert.throws(()=>fetch('https://invalid.example'),/DENIED/);assert.throws(()=>process.getBuiltinModule('https'),/DENIED/);
  assert.throws(()=>fs.writeFileSync('R3_FORBIDDEN','x'),/denied|Access/i);assert.throws(()=>fs.readFileSync('.git/config'),/denied|Access/i);assert.throws(()=>fs.readFileSync('miniprogram/utils/recovery-local.private.js'),/denied|Access/i);assert.throws(()=>new Function('return 1'),/Code generation/);
});
test('R3 runtime static and Secret Scan with negative controls',()=>{
  const result=scan();assert(result.pass,JSON.stringify(result));for(const source of ["require('node:fs')",'require(modulePath)','db.collection("x")','Date.now()','Math.random()','setTimeout(apply, 3000)','process.env.MODE','eval("x")'])assert(inspect(source).length);
});
test('default injected ports deny and synthetic reference has zero real counters',async()=>{
  const service=require('../../server/crawl-recovery/brief/engine.cjs').createBriefService();assert.equal((await service.generate({requestId:'default'})).ok,false);
  const r=rig();const out=await r.brief.generate({requestId:'counters'});assert(out.ok);for(const name of ['realWrites','realReads','realIdentityReads','realPaidCalls'])assert.equal(r.security.effects[name],0);assert.equal(r.store.writes,0);
});
