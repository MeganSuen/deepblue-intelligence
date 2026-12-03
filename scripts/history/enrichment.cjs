'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { archiveModule } = require('../../miniprogram/utils/dataset-fingerprint');
const { industries } = require('../../miniprogram/utils/config');
const { operationsConfig, validateRow, sourceLink } = require('../../miniprogram/utils/intel-enrichment');
const { hash, prepare } = require('./transform.cjs');

const relative = 'miniprogram/demo-data/active-enrichment.js';
const header = "'use strict';\n// Local archive metadata, excluded from Git.\nmodule.exports = ";
const empty = header + 'null;\n';

function prepareEnrichment(intel, briefs, admin, sources, baseline) {
  const { dataset } = prepare(intel, briefs, sources);
  if (!baseline.equals(Buffer.from(archiveModule(dataset)))) throw new Error('HISTORICAL_BASELINE_MISMATCH');

  const priority = admin.filter(row => row._id === 'priority_industries');
  const theme = admin.filter(row => row._id === 'industry_theme');
  if (priority.length !== 1 || theme.length !== 1 || !Array.isArray(theme[0].industries) ||
      !theme[0].labels || Object.keys(theme[0].labels).length !== theme[0].industries.length) {
    throw new Error('ARCHIVE_OPERATIONS_CONFIG_INVALID');
  }
  const operations = operationsConfig({ priority: priority[0].industries,
    themes: theme[0].industries.map(industry => ({ industry, label: theme[0].labels[industry] }))
  }, [...new Set([...industries, ...dataset.industryTags])]);
  if (!operations) throw new Error('ARCHIVE_OPERATIONS_CONFIG_INVALID');

  const rawById = new Map(intel.map(row => [row._id, row]));
  const coverage = {};
  const count = key => { coverage[key] = (coverage[key] ?? 0) + 1; };
  const rows = dataset.intel.map(item => {
    const raw = rawById.get(item._id);
    const row = { id: item._id };
    for (const key of ['district', 'park', 'subjectCompany', 'chainHits', 'sasacHits', 'sourceCount',
      'sourcesDisplay', 'eventFingerprint', 'eventChainId', 'categoryL1']) {
      if (!Object.hasOwn(raw, key)) continue;
      const value = raw[key];
      if (value !== '' && (!Array.isArray(value) || value.length)) count(key);
      row[key] = value;
    }
    row.sourceIds = raw.sources.map(source => source.id);
    if (row.sourceIds.length) count('withSourceIds');
    if (raw.sourceCount !== undefined && raw.sourceCount !== raw.sources.length) count('sourceCountDiffers');
    if (raw.originalUrl) count('originalUrl');
    if (Object.hasOwn(raw, 'originalUrl')) row.originalUrl = sourceLink(raw.originalUrl);
    if (row.originalUrl) count('usableOriginalUrl');
    else if (raw.originalUrl) count('excludedOriginalUrl');
    if (!validateRow(row, item)) throw new Error('INVALID_OR_RESTRICTED_ARCHIVE_METADATA');
    return row;
  });
  const data = { schema: 1, mode: dataset.mode, datasetVersion: dataset.version, datasetSha256: hash(baseline),
    sources: { intel: sources.intel, brief: sources.brief, admin: sources.admin }, operations, rows };
  return { data, coverage };
}

function writeEnrichment(repo, data = null) {
  const git = args => execFileSync('git', ['--no-optional-locks', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const output = path.join(repo, relative);
  const directory = path.dirname(output);
  if (git(['rev-parse', '--show-toplevel']) !== repo || git(['ls-files', '--', relative]) ||
      !git(['check-ignore', '-v', '--', relative]).endsWith(':/' + relative + '\t' + relative) ||
      fs.realpathSync(directory) !== directory) throw new Error('ENRICHMENT_OUTPUT_MUST_BE_PRIVATE');
  const tmp = path.join(repo, 'tmp');
  fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
  if (fs.realpathSync(tmp) !== tmp) throw new Error('UNSAFE_TEMP_DIRECTORY');

  const body = data === null ? empty : header + JSON.stringify(data).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029') + ';\n';
  const lock = path.join(tmp, 'active-enrichment.lock');
  const fd = fs.openSync(lock, 'wx', 0o600);
  try {
    const stat = fs.lstatSync(output, { throwIfNoEntry: false });
    if (stat) {
      if (!stat.isFile() || fs.realpathSync(output) !== output) throw new Error('UNSAFE_ENRICHMENT_OUTPUT');
      if (data === null) return;
      const prior = fs.readFileSync(output, 'utf8');
      if (prior === body) return;
      if (prior !== empty) throw new Error('ENRICHMENT_OUTPUT_ALREADY_EXISTS');
    }
    const staging = fs.mkdtempSync(path.join(tmp, 'enrichment-build-'));
    const file = path.join(staging, 'module.js');
    try {
      fs.writeFileSync(file, body, { flag: 'wx', mode: 0o600 });
      if (stat) fs.renameSync(file, output);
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

module.exports = { prepareEnrichment, writeEnrichment };
