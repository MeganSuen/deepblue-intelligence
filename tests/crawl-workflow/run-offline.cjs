"use strict";
// Trusted test launcher only; never imported by workflow code.
const {spawnSync}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..');
const tests=fs.readdirSync(__dirname).filter(x=>x.endsWith('.test.cjs')).sort().map(x=>'tests/crawl-workflow/'+x);
const env=Object.fromEntries(['PATH','SystemRoot','WINDIR','TEMP','TMP','COMSPEC'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
const result=spawnSync(process.execPath,['--permission','--allow-fs-read=.','--test-isolation=none','--require','./tests/crawl-workflow/hard-guard.cjs','--test',...tests],{cwd:root,env,stdio:'inherit',windowsHide:true});
process.exitCode=result.status??1;
