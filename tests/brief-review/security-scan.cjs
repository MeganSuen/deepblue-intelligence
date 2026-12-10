'use strict';
const fs=require('node:fs'),path=require('node:path');
const runtimeFiles=Object.freeze([
  'miniprogram/utils/config.js',
  'miniprogram/utils/intel-geography.js',
  'server/crawl-recovery/brief/budget.cjs',
  'server/crawl-recovery/brief/contracts.cjs',
  'server/crawl-recovery/brief/engine.cjs',
  'server/crawl-recovery/brief/scoring.cjs',
  'server/crawl-recovery/brief/semantic.cjs',
  'server/crawl-recovery/brief/snapshot.cjs',
  'server/cloudbase-recovery/management/guard.cjs',
  'server/cloudbase-recovery/management/atomic.cjs',
  'server/cloudbase-recovery/management/review.cjs',
  'server/cloudbase-recovery/management/intel.cjs',
  'server/cloudbase-recovery/management/retag.cjs',
  'server/cloudbase-recovery/security/identity-context.cjs',
  'server/cloudbase-recovery/security/authorization.cjs',
  'server/cloudbase-recovery/security/quota.cjs',
  'server/cloudbase-recovery/security/action-policy.cjs',
  'server/cloudbase-recovery/security/schemas.cjs',
  'server/cloudbase-recovery/security/errors.cjs',
  'server/cloudbase-recovery/security/transitions.cjs',
  'server/crawl-recovery/dictionary/interface.cjs',
  'server/crawl-recovery/dictionary/synthetic-fixtures.cjs',
  'server/crawl-recovery/workflow/model-port.cjs',
  'server/crawl-recovery/workflow/stage2-policy.cjs',
  'server/crawl-recovery/workflow/stage2-peer.cjs',
  'server/crawl-recovery/workflow/stage2-industry.cjs',
  'server/crawl-recovery/workflow/tagging.cjs',
  'server/crawl-recovery/workflow/dedupe.cjs',
  'server/crawl-recovery/workflow/contracts.cjs',
  'server/crawl-recovery/dedupe/index.cjs',
  'server/crawl-recovery/workflow/budget.cjs',
  'server/crawl-recovery/workflow/failure-contract.cjs',
]);
const readFiles=Object.freeze([
  ...runtimeFiles,
  'tests/brief-review/brief.test.cjs',
  'tests/brief-review/fixtures.cjs',
  'tests/brief-review/hard-guard.cjs',
  'tests/brief-review/isolation.test.cjs',
  'tests/brief-review/management.test.cjs',
  'tests/brief-review/retag-guards.test.cjs',
  'tests/brief-review/run-offline.cjs',
  'tests/brief-review/security-scan.cjs',
  'tests/brief-review/suite.cjs',
  'tests/brief-review/test.cjs',
  'tests/auth-contracts/synthetic-ports.cjs',
]);
function inspect(source){
  const rules={
    externalImport:/\brequire\s*\(\s*(?!['"]\.\.?\/[a-zA-Z0-9/.-]+\.c?js['"]\s*\))/,
    dynamicExecution:/\beval\s*\(|new\s+Function|import\s*\(|process\.|globalThis\./,
    directDatabase:/\.collection\s*\(|\.database\s*\(/,
    timerApproval:/setTimeout\s*\(|sleep\s*\(/,
    wallClock:/Date\.now\s*\(|Math\.random\s*\(/,
    credentials:/\bsk-[A-Za-z0-9_-]{24,}|\bAKID[A-Za-z0-9]{20,}|-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/
  };
  return Object.entries(rules).filter(([,re])=>re.test(source)).map(([key])=>key);
}
function scan(){
  const root=path.resolve(__dirname,'../..');
  const allowed=new Set(runtimeFiles.map(file=>path.join(root,file)));
  const violations=runtimeFiles.flatMap(file=>{
    const location=path.join(root,file);
    const source=fs.readFileSync(location,'utf8');
    const inspected=file==='server/crawl-recovery/dedupe/index.cjs'
      ? source.replace("const { createHash } = require('node:crypto');", '') : source;
    const rules=inspect(inspected);
    for(const [,dependency] of source.matchAll(/\brequire\s*\(\s*['"](\.\.?\/[a-zA-Z0-9/.-]+\.c?js)['"]\s*\)/g)){
      if(!allowed.has(path.resolve(path.dirname(location),dependency)))rules.push('dependencyOutsideRuntime');
    }
    return rules.map(rule=>({file,rule}));
  });
  return {pass:!violations.length,files:runtimeFiles.length,violations};
}
module.exports={readFiles,scan,inspect};
if(require.main===module){const result=scan();console.log(JSON.stringify(result));process.exitCode=result.pass?0:1;}
