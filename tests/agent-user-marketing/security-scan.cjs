'use strict';
const fs=require('node:fs'),path=require('node:path');
const runtimeFiles=Object.freeze([
  'server/cloudbase-recovery/business/contracts.cjs',
  'server/cloudbase-recovery/business/deadline.cjs',
  'server/cloudbase-recovery/business/engine.cjs',
  'server/cloudbase-recovery/business/guard.cjs',
  'server/cloudbase-recovery/business/lead.cjs',
  'server/cloudbase-recovery/business/preferences.cjs',
  'server/cloudbase-recovery/business/transitions.cjs',
  'server/cloudbase-recovery/security/ownership.cjs',
  'server/cloudbase-recovery/security/identity-context.cjs',
  'server/cloudbase-recovery/security/authorization.cjs',
  'server/cloudbase-recovery/security/quota.cjs',
  'server/cloudbase-recovery/security/action-policy.cjs',
  'server/cloudbase-recovery/security/schemas.cjs',
  'server/cloudbase-recovery/security/errors.cjs',
  'server/cloudbase-recovery/security/transitions.cjs',
]);
const readFiles=Object.freeze([
  ...runtimeFiles,
  'tests/agent-user-marketing/lead.test.cjs',
  'tests/agent-user-marketing/transactions.test.cjs',
  'tests/agent-user-marketing/fixtures.cjs',
  'tests/agent-user-marketing/hard-guard.cjs',
  'tests/agent-user-marketing/isolation.test.cjs',
  'tests/agent-user-marketing/run-offline.cjs',
  'tests/agent-user-marketing/security-scan.cjs',
  'tests/agent-user-marketing/suite.cjs',
  'tests/agent-user-marketing/test.cjs',
  'tests/auth-contracts/synthetic-ports.cjs',
]);
const rules={contextLogging:/console\.|logger\./,externalImport:/\brequire\s*\(\s*(?!['"]\.\.?\/[a-zA-Z0-9/.-]+\.cjs['"]\s*\))/,dynamicExecution:/\beval\s*\(|new\s+Function|import\s*\(|process\.|globalThis\./,database:/\.collection\s*\(|\.database\s*\(/,providerTransport:/https?:\/\/|wss?:\/\/|fetch\s*\(|XMLHttpRequest|new\s+WebSocket/,privateKnowledge:/bank-strategy|product-knowledge/,legacyCredential:/WS_TOKEN|BYPASS_AUTH|FALLBACK_TOKEN|DEEPBLUE_RECOVERY_TOKEN/,clock:/Date\.now\s*\(|Math\.random\s*\(/,credential:/\bsk-[A-Za-z0-9_-]{24,}|\bAKID[A-Za-z0-9]{20,}|-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/};
function inspect(text){return Object.entries(rules).filter(([,r])=>r.test(text)).map(([k])=>k);}
function scan(){
  const root=path.resolve(__dirname,'../..');
  const allowed=new Set(runtimeFiles.map(file=>path.join(root,file)));
  const violations=runtimeFiles.flatMap(file=>{
    const location=path.join(root,file);
    const source=fs.readFileSync(location,'utf8');
    const found=inspect(source);
    for(const [,dependency] of source.matchAll(/\brequire\s*\(\s*['"](\.\.?\/[a-zA-Z0-9/.-]+\.cjs)['"]\s*\)/g)){
      if(!allowed.has(path.resolve(path.dirname(location),dependency)))found.push('dependencyOutsideRuntime');
    }
    return found.map(rule=>({file,rule}));
  });
  return {pass:violations.length===0,files:runtimeFiles.length,violations};
}
module.exports={readFiles,inspect,scan};
if(require.main===module){const r=scan();console.log(JSON.stringify(r));process.exitCode=r.pass?0:1;}
