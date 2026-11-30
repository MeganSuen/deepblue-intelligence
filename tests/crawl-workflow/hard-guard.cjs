"use strict";
// Preload before workflow modules. node --permission independently denies network,
// child processes, native addons and workers, even if application code catches errors.
const Module = require('node:module');
if (!process.permission || process.permission.has('fs.write') || process.permission.has('child')) throw Error('R1_PERMISSION_FLAGS_REQUIRED');
let attempts = 0;
function denied() { attempts++; throw new Error('R1_EXTERNAL_CAPABILITY_DENIED'); }
const forbidden = /^(?:node:)?(?:https?|http2|net|tls|dgram|dns|child_process|worker_threads|cluster|vm|inspector|module)$|axios|undici|cloudbase|dashscope|deepseek|qwen|glm|bocha|smtp|nodemailer|^ws$/i;
// Patch pre-cached transports as well as imports.
for (const [id, methods] of Object.entries({
  http: ['request', 'get', 'createServer'], https: ['request', 'get', 'createServer'],
  http2: ['connect', 'createServer', 'createSecureServer'],
  net: ['connect', 'createConnection', 'createServer'], tls: ['connect', 'createServer'],
  dgram: ['createSocket'], child_process: ['exec', 'execSync', 'execFile', 'execFileSync', 'spawn', 'spawnSync', 'fork']
})) {
  const module = require(`node:${id}`);
  for (const method of methods) module[method] = denied;
}
require('node:net').Socket.prototype.connect = denied;
const nativeLoad = Module._load;
Module._load = function(id, ...args) {
  const parent = String(args[0]?.filename || '').replaceAll('\\','/');
  if (/server\/crawl-recovery\/(?:workflow|dictionary)\//.test(parent) && !id.startsWith('.')) return denied();
  if (forbidden.test(id)) return denied();
  return nativeLoad.call(this, id, ...args);
};
globalThis.fetch = denied;
if ('WebSocket' in globalThis) globalThis.WebSocket = denied;
const nativeGetBuiltinModule = process.getBuiltinModule;
if (nativeGetBuiltinModule) process.getBuiltinModule = function(id) {
  if (forbidden.test(id)) return denied();
  return nativeGetBuiltinModule.call(this, id);
};
module.exports = { snapshot: () => attempts, denied };
