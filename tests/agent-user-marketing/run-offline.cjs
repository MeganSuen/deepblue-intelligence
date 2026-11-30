'use strict';
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const env = Object.fromEntries(['PATH','SystemRoot','WINDIR','TEMP','TMP','COMSPEC'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
const { readFiles } = require('./security-scan.cjs');
const result = spawnSync(process.execPath, ['--permission', ...readFiles.map(file => '--allow-fs-read=./' + file), '--disallow-code-generation-from-strings', '--require', './tests/agent-user-marketing/hard-guard.cjs', './tests/agent-user-marketing/suite.cjs'], { cwd: root, env, stdio: 'inherit', windowsHide: true });
process.exitCode = result.status ?? 1;
