'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function writeProjection(repo, relative, comment, data) {
  const header = "'use strict';\n// " + comment + ", excluded from Git.\nmodule.exports = ";
  const empty = header + 'null;\n';
  const git = args => execFileSync('git', ['--no-optional-locks', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  const output = path.join(repo, relative);
  if (git(['rev-parse', '--show-toplevel']) !== repo || git(['ls-files', '--', relative]) ||
      !git(['check-ignore', '-v', '--', relative]).endsWith(':/' + relative + '\t' + relative) || fs.realpathSync(path.dirname(output)) !== path.dirname(output)) {
    throw new Error('MARKETING_OUTPUT_MUST_BE_PRIVATE');
  }
  const tmp = path.join(repo, 'tmp');
  fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
  if (fs.realpathSync(tmp) !== tmp) throw new Error('UNSAFE_TEMP_DIRECTORY');
  const lock = path.join(tmp, path.basename(relative, '.js') + '.lock');
  const fd = fs.openSync(lock, 'wx', 0o600);
  try {
    const body = data === null ? empty : header + JSON.stringify(data).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029') + ';\n';
    const stat = fs.lstatSync(output, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || fs.realpathSync(output) !== output)) throw new Error('UNSAFE_MARKETING_MODULE');
    if (stat) {
      if (data === null) return;
      if (stat.size > 1024 * 1024) throw new Error('MARKETING_MODULE_ALREADY_EXISTS');
      const prior = fs.readFileSync(output, 'utf8');
      if (prior === body) return;
      if (prior !== empty) throw new Error('MARKETING_MODULE_ALREADY_EXISTS');
    }
    const staging = fs.mkdtempSync(path.join(tmp, 'marketing-build-'));
    const file = path.join(staging, 'module.js');
    try {
      fs.writeFileSync(file, body, { flag: 'wx', mode: 0o600 });
      if (stat) fs.renameSync(file, output); // Replace only the known empty initializer placeholder.
      else fs.linkSync(file, output);
    } finally {
      fs.rmSync(file, { force: true });
      fs.rmdirSync(staging);
    }
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}

function writeMarketing(repo, data = null) {
  return writeProjection(repo, 'miniprogram/demo-data/active-marketing.js', 'Local marketing projection', data);
}

function writeLegacyMarketing(repo, data = null) {
  return writeProjection(repo, 'miniprogram/demo-data/active-legacy-marketing.js', 'Local legacy marketing projection', data);
}

function writeProductDetails(repo, data = null) {
  return writeProjection(repo, 'miniprogram/demo-data/active-product-details.js', 'Local product information', data);
}

function writeAgentAccess(repo, data = null) {
  return writeProjection(repo, 'miniprogram/demo-data/active-agent.js', 'Loopback pairing only', data);
}

module.exports = { writeMarketing, writeLegacyMarketing, writeProductDetails, writeAgentAccess };
