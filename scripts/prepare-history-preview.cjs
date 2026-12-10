'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseArgs } = require('node:util');
const { hash, jsonLines, prepare } = require('./history/transform.cjs');
const { writeMarketing, writeLegacyMarketing, writeProductDetails, writeAgentAccess } = require('./history/marketing-module.cjs');
const { prepareEnrichment, writeEnrichment } = require('./history/enrichment.cjs');
const { header: generatedHeader, datasetModule } = require('../miniprogram/utils/dataset-fingerprint');

const repo = path.resolve(__dirname, '..');
const relativeOutput = 'miniprogram/demo-data/active-dataset.js';
const output = path.join(repo, relativeOutput);
const syntheticExpression = "Object.freeze({ ...require('./fixtures'), mode: 'SYNTHETIC' })";

function physicalFile(file) {
  if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()) throw new Error('INPUT_MUST_BE_A_REGULAR_FILE');
  return fs.readFileSync(file);
}

function git(args) {
  return execFileSync('git', ['--no-optional-locks', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function checkOutput() {
  if (git(['rev-parse', '--show-toplevel']) !== repo || git(['ls-files', '--', relativeOutput]) ||
      git(['check-ignore', '--', relativeOutput]) !== relativeOutput) throw new Error('OUTPUT_MUST_BE_UNTRACKED_AND_IGNORED');
  if (fs.realpathSync(path.dirname(output)) !== path.dirname(output)) throw new Error('UNSAFE_OUTPUT_DIRECTORY');
  if (fs.lstatSync(output, { throwIfNoEntry: false }) &&
      !physicalFile(output).subarray(0, generatedHeader.length).equals(Buffer.from(generatedHeader))) {
    throw new Error('OUTPUT_NOT_GENERATED');
  }
}


function writeModule(expression, createOnly = false) {
  const directory = path.join(repo, 'tmp');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (fs.realpathSync(directory) !== directory) throw new Error('UNSAFE_TEMP_DIRECTORY');
  const staging = fs.mkdtempSync(path.join(directory, 'dataset-build-'));
  const file = path.join(staging, 'dataset.js');
  try {
    fs.writeFileSync(file, datasetModule(expression), { flag: 'wx', mode: 0o600 });
    if (createOnly) fs.linkSync(file, output);
    else fs.renameSync(file, output);
  } finally {
    fs.rmSync(file, { force: true });
    fs.rmdirSync(staging);
  }
}

function verifiedInput(file, expected) {
  if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)) throw new Error('INPUT_FINGERPRINT_REQUIRED');
  const bytes = physicalFile(path.resolve(file));
  if (hash(bytes) !== expected) throw new Error('INPUT_FINGERPRINT_MISMATCH');
  return bytes;
}

function build({ synthetic, enrich, intel, brief, admin, 'intel-sha256': intelHash, 'brief-sha256': briefHash,
  'admin-sha256': adminHash, 'baseline-sha256': baselineHash }) {
  if (enrich) {
    if (synthetic || ![intel, brief, admin, intelHash, briefHash, adminHash, baselineHash].every(Boolean)) {
      throw new Error('COMPLETE_ENRICHMENT_INPUTS_REQUIRED');
    }
    const sources = { intel: intelHash, brief: briefHash, admin: adminHash };
    const baseline = verifiedInput(output, baselineHash);
    const rows = jsonLines(verifiedInput(intel, intelHash), 'INTEL');
    const briefs = jsonLines(verifiedInput(brief, briefHash), 'BRIEF');
    const settings = jsonLines(verifiedInput(admin, adminHash), 'ADMIN');
    const { data, coverage } = prepareEnrichment(rows, briefs, settings, sources, baseline);
    writeEnrichment(repo, data);
    return { mode: data.mode, datasetVersion: data.datasetVersion, records: data.rows.length, coverage,
      priorityIndustries: Object.keys(data.operations.priority).length, themes: data.operations.themes.length };
  }
  if ([admin, adminHash, baselineHash].some(Boolean)) throw new Error('ENRICHMENT_FLAG_REQUIRED');
  if (synthetic ? [intel, brief, intelHash, briefHash].some(Boolean) : ![intel, brief, intelHash, briefHash].every(Boolean)) {
    throw new Error('SELECT_SYNTHETIC_OR_COMPLETE_HISTORICAL_INPUTS');
  }
  checkOutput();
  if (synthetic) {
    const present = fs.lstatSync(output, { throwIfNoEntry: false });
    if (present && !physicalFile(output).equals(Buffer.from(datasetModule(syntheticExpression)))) {
      throw new Error('EXISTING_DATASET_PRESERVED');
    }
    writeMarketing(repo);
    writeLegacyMarketing(repo);
    writeProductDetails(repo);
    writeAgentAccess(repo);
    writeEnrichment(repo);
    if (!present) writeModule(syntheticExpression, true);
    return { mode: 'SYNTHETIC' };
  }
  const sources = { intel: intelHash, brief: briefHash };
  const rows = jsonLines(verifiedInput(intel, sources.intel), 'INTEL');
  const briefs = jsonLines(verifiedInput(brief, sources.brief), 'BRIEF');
  const { dataset, manifest } = prepare(rows, briefs, sources);
  const content = JSON.stringify(dataset).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  writeMarketing(repo);
  writeLegacyMarketing(repo);
  writeProductDetails(repo);
  writeAgentAccess(repo);
  writeEnrichment(repo);
  writeModule(content);
  return { mode: dataset.mode, date: dataset.date, version: dataset.version, total: rows.length, displays: dataset.intel.length,
    decisions: manifest.decisions.reduce((counts, { result }) => {
      counts[result] = (counts[result] ?? 0) + 1;
      return counts;
    }, {}), briefs: manifest.cards };
}

if (require.main === module) {
  try {
    const { values } = parseArgs({ options: { synthetic: { type: 'boolean' }, enrich: { type: 'boolean' },
      intel: { type: 'string' }, brief: { type: 'string' }, admin: { type: 'string' },
      'intel-sha256': { type: 'string' }, 'brief-sha256': { type: 'string' }, 'admin-sha256': { type: 'string' },
      'baseline-sha256': { type: 'string' } } });
    console.log(JSON.stringify(build(values)));
  } catch (error) {
    const code = error.code ?? error.message;
    console.error(/^[A-Z0-9_]+$/.test(code) ? code : 'HISTORY_DATASET_PREPARATION_FAILED');
    process.exitCode = 1;
  }
}

module.exports = { build, verifiedInput };
