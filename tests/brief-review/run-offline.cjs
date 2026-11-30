'use strict';
const {spawnSync}=require('node:child_process');const path=require('node:path');
const root=path.resolve(__dirname,'../..');
const env=Object.fromEntries(['PATH','SystemRoot','WINDIR','TEMP','TMP','COMSPEC'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
const {readFiles}=require('./security-scan.cjs');
const run=spawnSync(process.execPath,['--permission',...readFiles.map(file=>'--allow-fs-read=./'+file),'--disallow-code-generation-from-strings','--require','./tests/brief-review/hard-guard.cjs','./tests/brief-review/suite.cjs'],{cwd:root,env,stdio:'inherit',windowsHide:true});
process.exitCode=run.status??1;
