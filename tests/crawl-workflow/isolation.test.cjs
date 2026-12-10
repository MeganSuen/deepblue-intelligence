"use strict";
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const guard=require('./hard-guard.cjs');
const {SyntheticDatabase,scenario,rig,input}=require('./fixtures.cjs');
const {runLegacyWorkflowOffline}=require('../../server/crawl-recovery/workflow/engine.cjs');
const {analysisSections}=require('../../server/crawl-recovery/workflow/analysis-guard.cjs');
const root=path.resolve(__dirname,'../..');
test('hard guard denies every named network/provider/subprocess capability before use',()=>{
 const before=guard.snapshot();let expected=0;
 for(const id of ['node:http','node:https','node:net','node:tls','node:dns','axios','node:child_process','@cloudbase/node-sdk','dashscope','deepseek','glm','bocha','nodemailer','smtp','node:worker_threads','node:vm']){
  assert.throws(()=>require(id),/R1_EXTERNAL_CAPABILITY_DENIED/);expected++;
 }
 assert.throws(()=>globalThis.fetch('https://example.test'),/R1_EXTERNAL_CAPABILITY_DENIED/);expected++;
 assert.throws(()=>process.getBuiltinModule('https'),/R1_EXTERNAL_CAPABILITY_DENIED/);expected++;
 assert.equal(guard.snapshot()-before,expected);
 assert(process.permission);assert.equal(process.permission.has('fs.write'),false);assert.equal(process.permission.has('child'),false);
});
test('synthetic database exposes no permitted business write',()=>{
 const db=new SyntheticDatabase();for(const method of ['insert','add','update','remove','delete','set','upsert','batch','transaction'])assert.throws(()=>db[method]({}),/WRITE_FORBIDDEN/);
 assert.equal(db.rows.length,0);assert.equal(db.writeAttempts,9);
});
test('workflow dependency graph is local and has no transport, dynamic code, filesystem, process or write API',()=>{
 const directories=['server/crawl-recovery/workflow','server/crawl-recovery/dictionary'];
 const allowedRoots=directories.map(x=>path.join(root,x)+path.sep);
 const allowedF1=path.join(root,'server/crawl-recovery/dedupe/index.cjs');
 for(const directory of directories)for(const name of fs.readdirSync(path.join(root,directory))){
  if(!name.endsWith('.cjs'))continue;
  const file=path.join(root,directory,name),source=fs.readFileSync(file,'utf8');
  const code=source.replace(/\/\*[\s\S]*?\*\//g,'').replace(/^\s*\/\/.*$/gm,'');
  assert(!/\b(?:fetch|eval|Function|process|globalThis)\s*[.(]|\bimport\s*\(|\.\s*(?:insert|insertOne|add|update|delete|remove|upsert|exec|spawn|writeFile)\s*\(/.test(code.replace(/\b(?:result|grams|assigned|seen|reviewedProofs|unique|cache|results|decisions)\.add\(/g,'collectionSet(')),name);
  for(const match of code.matchAll(/require\(([^)]+)\)/g)){
   assert(/^['"]\.[^'"]+['"]$/.test(match[1]),name+' local literal imports only');
   const dependency=path.resolve(path.dirname(file),match[1].slice(1,-1));
   assert(allowedRoots.some(prefix=>dependency.startsWith(prefix))||dependency===allowedF1 ||
     ['miniprogram/utils/config.js','miniprogram/utils/intel-geography.js'].some(shared=>dependency===path.join(root,shared)),name+' unapproved dependency');
  }
  assert(!/\b(?:axios|DashScope|CloudBase|BOCHA|SMTP)\s*\(/i.test(code),name);
 }
});
test('new R1 artifacts contain no key material or private bundle imports',()=>{
 const dirs=['server/crawl-recovery/workflow','server/crawl-recovery/dedupe','server/crawl-recovery/dictionary','tests/crawl-workflow'];
 for(const dir of dirs)for(const name of fs.readdirSync(path.join(root,dir))){
  const value=fs.readFileSync(path.join(root,dir,name),'utf8');
  assert(!/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\bsk-[A-Za-z0-9_-]{24,}|\bAKID[A-Za-z0-9]{20,}/.test(value));
  assert(!/require\([^)]*(?:bank-strategy|product-knowledge|RAW_PRIVATE|PRIVATE_20260814|\.env)/i.test(value));
 }
});
test('synthetic policy, peer and industry cards have structured facts and keep article text out of logs',async()=>{
 const before=guard.snapshot();
 for(const category of ['政策','同业','行业']){
  const s=scenario(category),ports=rig([s]);
  const result=await runLegacyWorkflowOffline(input([s]),ports);
  assert.equal(result.results.length,1);
  const row=result.results[0];
  assert.equal(row.state,'READY_FOR_STORAGE',JSON.stringify({category,stage:row.stage,code:row.code}));
  const {document,writesPermitted}=row.storagePlan;
  assert.equal(document.categoryL1,category);
  assert.equal(document.originalUrl,s.article.url);
  assert.ok(document.title.trim() && document.summary.trim());
  assert.ok(document.sourceCount > 0);
  const sections=analysisSections(document.detail);
  assert.equal(sections.length,1);
  const [section]=sections;
  assert.ok(document.detail.slice(0,section.index).trim());
  assert.ok(document.detail.slice(section.index+section[0].length).trim());
  assert.equal(writesPermitted,false);
  assert.equal(ports.database.writeAttempts,0);
  assert.ok(result.logs.length > 0);
  const logs=JSON.stringify(result.logs);
  for(const value of [s.article.title,s.article.content,s.article.url,document.summary,document.detail]){
   assert(!logs.includes(JSON.stringify(value).slice(1,-1)),category+' logs contain card or article data');
  }
  for(const log of result.logs){
   assert.deepEqual(Object.keys(log).sort(),['candidateId','code','crawlRunId','stage','state']);
  }
 }
 assert.equal(guard.snapshot(),before);
});
test('Node permissions prevent an actual filesystem write inside the workspace',()=>{
 const output=path.join(root,'tmp','r1-permission-write-probe');
 assert.equal(fs.existsSync(output),false);
 assert.equal(process.permission.has('fs.write',output),false);
 assert.throws(()=>fs.writeFileSync(output,'synthetic probe',{flag:'wx'}),{code:'ERR_ACCESS_DENIED'});
 assert.equal(fs.existsSync(output),false);
});
test('caught injected fetch remains detectable by the mandatory guard counter',async()=>{
 const s=scenario(),ports=rig([s]),before=guard.snapshot();
 ports.model.evaluateStage1=()=>{try{fetch('https://example.test');}catch{}return {categoryL1:'行业'};};
 // This negative harness proves why every ordinary suite compares guard counters:
 // a malicious injected port may catch the denial, but cannot hide the attempt.
 await runLegacyWorkflowOffline(input([s]),ports);
 assert.equal(guard.snapshot(),before+1);
});
