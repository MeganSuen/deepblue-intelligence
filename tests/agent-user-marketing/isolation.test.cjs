'use strict';
const {test:rawTest}=require('node:test');
const {test,assert}=require('./test.cjs');
const fs=require('node:fs');
const guard=require('./hard-guard.cjs');
const {scan,inspect}=require('./security-scan.cjs');
test('R4 static scan and runtime contains no private rules/provider/network/database path',()=>assert.deepEqual(scan().violations,[]));
test('static negative controls detect each prohibited capability',()=>{for(const text of ["require('node:https')","require(modulePath)","fetch('https://example.invalid')","db.collection('x')","require('./bank-strategy.js')","process.env.X","Date.now()","WS_TOKEN"])assert(inspect(text).length>0);});
rawTest('hard isolation negative controls block network, SDKs, BOCHA, SMTP, child process and dynamic code',()=>{const before=guard.snapshot();for(const name of ['node:http','node:https','node:net','node:tls','node:child_process','node:worker_threads','node:vm','wx-server-sdk','@cloudbase/node-sdk','openai','dashscope','deepseek','bocha','nodemailer'])assert.throws(()=>require(name));assert.throws(()=>fetch('https://example.invalid'));assert.throws(()=>process.getBuiltinModule('https'));assert.equal(guard.snapshot(),before+16);assert.throws(()=>Function('return 1')());});
rawTest('Node permissions deny filesystem writes and unlisted reads of workspace files',()=>{
  assert.equal(process.permission.has('fs.write'),false);
  assert.equal(process.permission.has('child'),false);
  assert.equal(process.permission.has('net'),false);
  assert.throws(()=>fs.writeFileSync('server/cloudbase-recovery/forbidden-r4.txt','x',{flag:'wx'}),{code:'ERR_ACCESS_DENIED'});
  for(const file of ['README.md','.gitignore']){
    assert.throws(()=>fs.readFileSync(file),{code:'ERR_ACCESS_DENIED'});
  }
});
test('inherited paid-provider environments are absent',()=>{for(const key of ['DASHSCOPE_API_KEY','DEEPSEEK_API_KEY','BOCHA_API_KEY','SMTP_PASSWORD','CLOUDBASE_SECRET_ID'])assert.equal(process.env[key],undefined);});
