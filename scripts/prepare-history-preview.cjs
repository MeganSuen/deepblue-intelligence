'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseArgs } = require('node:util');
const { hash, jsonLines, prepare } = require('./history/transform.cjs');

const repo = path.resolve(__dirname, '..');
const outputRoot = path.join(repo, 'tmp', 'B02-05-DATA-03A');
const runnerFiles = [
  'app.js', 'app.json', 'app.wxss', 'sitemap.json',
  'utils/api.js', 'utils/config.js', 'utils/restore-demo-adapter.js', 'utils/util.js',
  ...['intel', 'brief', 'source', 'marketing', 'profile'].flatMap(page =>
    ['js', 'json', 'wxml', 'wxss'].map(ext => 'pages/' + page + '/' + page + '.' + ext)),
  ...['intel', 'marketing', 'profile'].flatMap(tab => ['.png', '-active.png'].map(end => 'images/tab-' + tab + end))
];

function physicalFile(file) {
  if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()) throw new Error('INPUT_MUST_BE_A_REGULAR_FILE');
  return fs.readFileSync(file);
}

function git(args) {
  return execFileSync('git', ['--no-optional-locks', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function privateOutput(output) {
  const destination = path.resolve(repo, output);
  const rel = path.relative(outputRoot, destination);
  if (rel && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(rel)) throw new Error('OUTPUT_OUTSIDE_PRIVATE_PREVIEW_ROOT');
  const relative = path.relative(repo, destination);
  if (git(['rev-parse', '--show-toplevel']) !== repo ||
      git(['check-ignore', '--', relative + '/private-preview/miniprogram/demo-data/dataset.js']) !==
        relative + '/private-preview/miniprogram/demo-data/dataset.js' ||
      !git(['check-ignore', '--', relative + '/admission-manifest.json']) ||
      git(['ls-files', '--', relative])) throw new Error('OUTPUT_MUST_BE_UNTRACKED_AND_IGNORED');
  return destination;
}

function verifyOutputDirectory(destination) {
  for (const dir of new Set([path.join(repo, 'tmp'), outputRoot, destination])) {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { mode: 0o700 });
    if (fs.realpathSync(dir) !== dir || !fs.lstatSync(dir).isDirectory()) throw new Error('UNSAFE_OUTPUT_DIRECTORY');
  }
  const files = fs.readdirSync(destination);
  if (files.some(name => name !== 'admission-review.json')) throw new Error('OUTPUT_NOT_EMPTY');
}

function writeNew(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
}

function build({ intel, brief, review, date, output }) {
  if (![intel, brief, review, date, output].every(Boolean)) throw new Error('REQUIRED_OPTIONS_MISSING');
  const destination = privateOutput(output);
  const reviewPath = path.resolve(review);
  if (!reviewPath.startsWith(outputRoot + path.sep) ||
      !git(['check-ignore', '--', path.relative(repo, reviewPath)]) ||
      git(['ls-files', '--', path.relative(repo, reviewPath)])) throw new Error('REVIEW_MUST_BE_PRIVATE');
  const intelBytes = physicalFile(path.resolve(intel));
  const briefBytes = physicalFile(path.resolve(brief));
  const fingerprints = { intel: hash(intelBytes), brief: hash(briefBytes) };
  const result = prepare(jsonLines(intelBytes, 'INTEL'), jsonLines(briefBytes, 'BRIEF'),
    JSON.parse(physicalFile(reviewPath)), fingerprints, date);
  if (!result.dataset.intel.length || !Object.values(result.dataset.brief.synthCards).some(Boolean)) {
    throw new Error('NO_ADMITTED_PREVIEW_CONTENT');
  }
  const publicConfig = JSON.parse(physicalFile(path.join(repo, 'project.config.json')));
  if (publicConfig.appid !== 'touristappid' || publicConfig.miniprogramRoot !== 'miniprogram/' ||
      publicConfig.compileType !== 'miniprogram' || Object.hasOwn(publicConfig, 'cloudfunctionRoot')) {
    throw new Error('PUBLIC_PROJECT_CONFIG_INVALID');
  }
  if (!git(['check-ignore', '--', 'project.private.config.json']) || git(['ls-files', '--', 'project.private.config.json'])) {
    throw new Error('LOCAL_PROJECT_CONFIG_NOT_ISOLATED');
  }
  const { appid } = JSON.parse(physicalFile(path.join(repo, 'project.private.config.json')));
  if (typeof appid !== 'string' || !/^wx[0-9a-f]{16}$/.test(appid)) throw new Error('LOCAL_APPID_REQUIRED');
  const sources = new Map(runnerFiles.map(rel => [rel, physicalFile(path.join(repo, 'miniprogram', rel))]));
  verifyOutputDirectory(destination);
  const preview = path.join(destination, 'private-preview');
  fs.mkdirSync(preview, { mode: 0o700 });
  for (const [rel, bytes] of sources) writeNew(path.join(preview, 'miniprogram', rel), bytes);
  writeNew(path.join(preview, 'project.config.json'), JSON.stringify(publicConfig, null, 2) + '\n');
  writeNew(path.join(preview, 'project.private.config.json'), JSON.stringify({ appid }, null, 2) + '\n');
  const data = JSON.stringify(result.dataset).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  writeNew(path.join(preview, 'miniprogram/demo-data/dataset.js'), "'use strict';\nmodule.exports = " + data + ';\n');
  writeNew(path.join(destination, 'admission-manifest.json'), JSON.stringify(result.manifest, null, 2) + '\n');
  return { date, version: result.dataset.version, admitted: result.dataset.intel.length,
    categories: Object.fromEntries(Object.entries(result.manifest.cards).map(([category, card]) => [category, card.result])) };
}

if (require.main === module) {
  try {
    const options = Object.fromEntries(['intel', 'brief', 'review', 'date', 'output'].map(name => [name, { type: 'string' }]));
    const { values } = parseArgs({ options });
    console.log(JSON.stringify(build(values)));
  } catch (error) {
    const code = error.code ?? error.message;
    console.error(/^[A-Z0-9_]+$/.test(code) ? code : 'HISTORY_PREVIEW_PREPARATION_FAILED');
    process.exitCode = 1;
  }
}

module.exports = { build };
