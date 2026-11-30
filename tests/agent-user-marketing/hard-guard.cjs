'use strict';
const Module=require('node:module');
if(!process.permission || process.permission.has('fs.write') || process.permission.has('child') || process.permission.has('net'))throw Error('R4_PERMISSION_FLAGS_REQUIRED');
let attempts=0;function denied(){attempts++;throw Error('R4_EXTERNAL_CAPABILITY_DENIED');}
const forbidden=/^(?:node:)?(?:https?|http2|net|tls|dgram|dns|child_process|worker_threads|cluster|vm|inspector|module)$|axios|undici|wx-server-sdk|cloudbase|dashscope|deepseek|qwen|glm|bocha|smtp|nodemailer|openai|^ws$/i;
for(const [id,methods] of Object.entries({http:['request','get','createServer'],https:['request','get','createServer'],http2:['connect','createServer','createSecureServer'],net:['connect','createConnection','createServer'],tls:['connect','createServer'],dgram:['createSocket'],child_process:['exec','execSync','execFile','execFileSync','spawn','spawnSync','fork']})){const m=require('node:'+id);for(const name of methods)m[name]=denied;}
require('node:net').Socket.prototype.connect=denied;
const nativeLoad=Module._load;
Module._load=function(id,...args){const parent=String(args[0]?.filename||'').replaceAll('\\','/');
  if(/\/server\/(cloudbase-recovery\/(security|management|business)|crawl-recovery\/(brief|workflow|dictionary)|ws-recovery\/contracts)\//.test(parent) && !/^(?:\.\.\/|\.\/)[a-zA-Z0-9/.-]+\.cjs$/.test(id))return denied();
  if(!id.startsWith('.')&&forbidden.test(id))return denied();return nativeLoad.call(this,id,...args);
};
globalThis.fetch=denied;if('WebSocket' in globalThis)globalThis.WebSocket=denied;
const builtin=process.getBuiltinModule;process.getBuiltinModule=id=>forbidden.test(id)?denied():builtin(id);
module.exports={snapshot:()=>attempts};
