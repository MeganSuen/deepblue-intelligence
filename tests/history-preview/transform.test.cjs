'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { archiveDate, hash, inspect, jsonLines, prepare, splitAnalysis } = require('../../scripts/history/transform.cjs');
const { fixture, multiDateFixture } = require('./fixtures.cjs');

function transform(input) {
  return prepare(input.intel, input.briefs ?? [input.brief], input.sources);
}

test('history rejects published rejects, hidden records and unknown review states from the recovered archive', () => {
  const input = fixture();
  const { dataset, manifest } = transform(input);
  assert.equal(dataset.mode, 'HISTORICAL');
  assert.deepEqual(dataset.intel.map(row => row._id), ['policy-one', 'policy-two', 'pending-pool', 'excluded-theme', 'demoted', 'unreviewed']);
  assert(!dataset.intel.some(row => row.dataClass || row.contentPassed || row.reviewStatus));
  const result = Object.fromEntries(manifest.decisions.map(row => [row.id, row.result]));
  assert.equal(result.rejected, 'REJECTED_OR_HIDDEN');
  assert.equal(result.hidden, 'REJECTED_OR_HIDDEN');
  assert.equal(result.ambiguous, 'AMBIGUOUS_STATUS');
  assert.equal(result.unreviewed, 'APPROVED_PRIVATE');
  assert.equal(result['pending-pool'], 'APPROVED_PRIVATE');
  assert(dataset.intel.find(row => row._id === 'excluded-theme').themeExcluded);
  assert(dataset.intel.find(row => row._id === 'demoted').briefDemoted);
  input.intel[0].isHidden = 'false';
  assert.equal(transform(input).manifest.decisions[0].result, 'AMBIGUOUS_STATUS');
});

test('archive dates retain data precision and identify the Shanghai date', () => {
  assert.equal(archiveDate('2026-07-19T16:02:01.12Z'), '2026-07-20');
  assert.equal(archiveDate('2026-07-19 12:34:56'), '2026-07-19');
  assert.equal(archiveDate(Date.parse('2026-07-19T16:02:01Z')), '2026-07-20');
  assert.equal(archiveDate('2026-02-30'), null);
  assert.equal(archiveDate('2026-07-20 25:00:00'), null);
  const row = transform(fixture()).dataset.intel[0];
  assert.equal(row.publishTime, '2026-07-19 12:01:45');
  assert.equal(row.ingestedDate, '2026-07-20');
  assert.deepEqual(row.createdAt, { $date: '2026-07-19T16:02:01.12Z' });
});

test('historical AI sections split both observed delimiters and reject ambiguous bodies', () => {
  assert.deepEqual(splitAnalysis('事实\n【AI 分析,仅供参考】\n历史分析'), { detail: '事实', analysis: '历史分析' });
  assert.deepEqual(splitAnalysis('事实\n【AI 分析，仅供参考】\n历史分析'), { detail: '事实', analysis: '历史分析' });
  assert.equal(splitAnalysis('仅正文'), null);
  assert.equal(splitAnalysis('事实【AI 分析，仅供参考】'), null);
  assert.equal(splitAnalysis('事实【AI 分析，仅供参考】分析【AI 分析,仅供参考】重复'), null);
});

test('brief preserves archive date, stats, ordered featured and distinct original roles', () => {
  const input = fixture();
  const { dataset, manifest } = transform(input);
  assert.equal(dataset.briefs[input.date].date, input.date);
  assert.deepEqual(dataset.briefs[input.date].stats, input.brief.stats);
  assert.deepEqual(dataset.briefs[input.date].featured.政策, ['policy-two', 'policy-one']);
  assert.deepEqual(dataset.briefs[input.date].pool.政策, input.brief.pool.政策);
  const standby = input.intel.find(row => row._id === 'pending-pool');
  standby.detail += '\n仅限内部';
  assert.equal(transform(input).dataset.briefs[input.date].pool.政策, null);
  assert.deepEqual(transform(input).dataset.briefs[input.date].featured.政策, input.brief.featured.政策);
  assert.deepEqual(dataset.briefs[input.date].synthCards.政策.aiAnalysis, input.brief.synthCards.政策.aiAnalysis);
  assert.equal(dataset.briefs[input.date].synthCards.同业, null);
  assert.deepEqual(dataset.briefs[input.date].pool.同业, []);
  assert.equal(manifest.cards[input.date].同业.result, 'EMPTY_ARCHIVE_CATEGORY');
  assert.deepEqual(dataset.briefs[input.date].unavailable, ['行业']);
  assert.equal(dataset.briefs[input.date].synthCards.行业, null);
  assert.equal(dataset.briefs[input.date].briefBullets.行业, '');
  assert.deepEqual(dataset.briefs[input.date].featured.行业, []);
  assert.equal(manifest.cards[input.date].行业.result, 'REFERENCE_CONFLICT');
});

test('brief fails closed on missing, cross-category and demoted references without substitution', () => {
  for (const mutate of [
    input => input.brief.pool.政策.push('missing'),
    input => { input.intel.find(row => row._id === 'pending-pool').category = '同业';
      input.intel.find(row => row._id === 'pending-pool').categoryL1 = '同业'; },
    input => { input.intel[0].briefDemoted = true; }
  ]) {
    const input = fixture();
    mutate(input);
    const { dataset, manifest } = transform(input);
    assert.equal(manifest.cards[input.date].政策.result, 'REFERENCE_CONFLICT');
    assert.deepEqual(dataset.briefs[input.date].featured.政策, []);
    assert.notEqual(dataset.briefs[input.date].stats.total, dataset.intel.length);
  }
});

test('keeps institutional wording and original analyses but excludes proven sensitive data and raw URLs', () => {
  const input = fixture();
  const original = '本行可参考上海银行公开产品，进一步优化内部审批流程。';
  input.intel[0].detail = input.intel[0].detail.replace('虚构的长期融资需求。', original);
  input.brief.synthCards.政策.aiAnalysis.研究员 = original;
  assert(!inspect(input.intel[0]).sensitive);
  const { dataset, manifest } = transform(input);
  assert.equal(dataset.intel.find(row => row._id === 'policy-one').analysis, '### 观察\n' + original);
  assert.equal(dataset.briefs[input.date].synthCards.政策.aiAnalysis.研究员, original);
  assert(!JSON.stringify(dataset).includes('example.invalid'));
  assert(!JSON.stringify(dataset).includes('隔离行业'));
  assert(!JSON.stringify(manifest).includes(original));
  assert.match(dataset.version, /^sha256:[a-f0-9]{64}$/);
  input.intel[0].detail += '\n个人手机号：13800000000';
  const blocked = transform(input);
  assert.equal(blocked.manifest.decisions[0].result, 'SENSITIVE_CONTENT');
  assert(!blocked.dataset.intel.some(row => row._id === 'policy-one'));
  assert.equal(blocked.dataset.briefs[input.date].synthCards.政策, null);
});

test('JSON lines refuse malformed records and duplicate IDs cannot enter the archive index', () => {
  assert.deepEqual(jsonLines(Buffer.from('{"id":1}\n{"id":2}\n'), 'TEST'), [{ id: 1 }, { id: 2 }]);
  assert.throws(() => jsonLines(Buffer.from('{"id":1}\n[]\n'), 'TEST'), /INVALID_LINE_2/);
  const input = fixture();
  input.intel.push(input.intel[0]);
  assert.throws(() => transform(input), /DUPLICATE_ID/);
});

test('initializer fingerprints its inputs and Git ignores only the exact active dataset module', () => {
  const { execFileSync } = require('node:child_process');
  const { build, verifiedInput } = require('../../scripts/prepare-history-preview.cjs');
  const path = require('node:path');
  const fs = require('node:fs');
  assert.throws(() => build({ synthetic: true, intel: 'unused' }), /SELECT_SYNTHETIC_OR_COMPLETE_HISTORICAL_INPUTS/);
  const bytes = fs.readFileSync(__filename);
  assert.deepEqual(verifiedInput(__filename, hash(bytes)), bytes);
  assert.throws(() => verifiedInput(__filename, 'f'.repeat(64)), /FINGERPRINT_MISMATCH/);
  const cwd = path.resolve(__dirname, '../..');
  const privatePaths = ['project.private.config.json', 'miniprogram/demo-data/active-dataset.js', 'miniprogram/demo-data/active-marketing.js', 'miniprogram/demo-data/active-enrichment.js', 'miniprogram/demo-data/active-legacy-marketing.js', 'miniprogram/demo-data/active-product-details.js', 'miniprogram/demo-data/active-agent.js', 'local-city-parks.simulator.json'];
  assert.deepEqual(execFileSync('git', ['check-ignore', '--', ...privatePaths], { cwd, encoding: 'utf8' })
    .trim().split('\n'), privatePaths);
  assert.throws(() => execFileSync('git', ['check-ignore', '--', 'miniprogram/demo-data/another-dataset.js'], { cwd }),
    { status: 1 });
  assert.throws(() => execFileSync('git', ['check-ignore', '--', 'miniprogram/demo-data/another-marketing.js'], { cwd }),
    { status: 1 });
  assert.throws(() => execFileSync('git', ['check-ignore', '--', 'miniprogram/demo-data/another-enrichment.js'], { cwd }),
    { status: 1 });
  assert.equal(execFileSync('git', ['ls-files', '--', ...privatePaths], { cwd, encoding: 'utf8' }), '');
});

test('public initialization from an isolated clean repo prepares all six modules and preserves existing private data', t => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { execFileSync } = require('node:child_process');
  const source = path.resolve(__dirname, '../..');
  const repo = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'history-init-test-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  for (const relative of ['.gitignore', 'scripts/prepare-history-preview.cjs', 'scripts/history/transform.cjs',
    'scripts/history/marketing-module.cjs', 'scripts/history/enrichment.cjs', 'miniprogram/demo-data/fixtures.js',
    'miniprogram/utils/config.js', 'miniprogram/utils/dataset-fingerprint.js', 'miniprogram/utils/intel-enrichment.js',
    'server/crawl-recovery/dictionary/interface.cjs', 'server/crawl-recovery/workflow/failure-contract.cjs',
    'server/crawl-recovery/workflow/model-port.cjs', 'server/crawl-recovery/workflow/budget.cjs']) {
    fs.mkdirSync(path.dirname(path.join(repo, relative)), { recursive: true });
    fs.copyFileSync(path.join(source, relative), path.join(repo, relative));
  }
  execFileSync('git', ['init', '--template=', '-q'], { cwd: repo });
  const initialize = () => execFileSync(process.execPath, ['scripts/prepare-history-preview.cjs', '--synthetic'],
    { cwd: repo, encoding: 'utf8', stdio: 'pipe' });
  assert.deepEqual(JSON.parse(initialize()), { mode: 'SYNTHETIC' });
  const datasetModule = path.join(repo, 'miniprogram/demo-data/active-dataset.js');
  const marketingModule = path.join(repo, 'miniprogram/demo-data/active-marketing.js');
  assert.equal(require(datasetModule).mode, 'SYNTHETIC');
  assert.equal(require(marketingModule), null);
  const enrichmentModule = path.join(repo, 'miniprogram/demo-data/active-enrichment.js');
  assert.equal(require(enrichmentModule), null);
  const legacyModule = path.join(repo, 'miniprogram/demo-data/active-legacy-marketing.js');
  assert.equal(require(legacyModule), null);
  const optionalModules = ['active-product-details.js', 'active-agent.js']
    .map(name => path.join(repo, 'miniprogram/demo-data', name));
  for (const module of optionalModules) {
    assert.equal(require(module), null);
    fs.writeFileSync(module, 'module.exports = {"private":true};\n');
  }
  const applicationData = fs.readFileSync(datasetModule, 'utf8');
  const existingMarketing = fs.readFileSync(marketingModule, 'utf8').replace('null;', '{"mode":"HISTORICAL"};');
  fs.writeFileSync(marketingModule, existingMarketing);
  const existingEnrichment = fs.readFileSync(enrichmentModule, 'utf8').replace('null;', '{"mode":"HISTORICAL"};');
  fs.writeFileSync(enrichmentModule, existingEnrichment);
  const existingLegacy = fs.readFileSync(legacyModule, 'utf8').replace('null;', '{"mode":"HISTORICAL"};');
  fs.writeFileSync(legacyModule, existingLegacy);
  assert.deepEqual(JSON.parse(initialize()), { mode: 'SYNTHETIC' });
  assert.equal(fs.readFileSync(marketingModule, 'utf8'), existingMarketing);
  assert.equal(fs.readFileSync(enrichmentModule, 'utf8'), existingEnrichment);
  assert.equal(fs.readFileSync(legacyModule, 'utf8'), existingLegacy);
  for (const module of optionalModules) assert.deepEqual(fs.readFileSync(module, 'utf8'), 'module.exports = {"private":true};\n');
  const existingDataset = applicationData.replace(/module\.exports = .*/, 'module.exports = {"mode":"HISTORICAL"};');
  fs.writeFileSync(datasetModule, existingDataset);
  assert.throws(initialize, /EXISTING_DATASET_PRESERVED/);
  assert.equal(fs.readFileSync(datasetModule, 'utf8'), existingDataset);
  assert.equal(fs.readFileSync(marketingModule, 'utf8'), existingMarketing);
  assert.equal(fs.readFileSync(enrichmentModule, 'utf8'), existingEnrichment);
  assert.equal(fs.readFileSync(legacyModule, 'utf8'), existingLegacy);
  for (const module of optionalModules) assert.deepEqual(fs.readFileSync(module, 'utf8'), 'module.exports = {"private":true};\n');
});

test('multiple briefs retain archive statistics and reject an otherwise valid reference from another date', () => {
  const input = multiDateFixture();
  const { dataset, manifest } = transform(input);
  assert.deepEqual(Object.keys(dataset.briefs), ['2026-06-08', '2026-06-22', '2026-07-20']);
  assert.equal(dataset.date, '2026-07-20');
  assert.equal(dataset.briefs['2026-06-22'].stats.total, 11);
  assert.equal(manifest.cards['2026-06-08'].行业.result, 'REFERENCE_CONFLICT');
  assert.deepEqual(dataset.briefs['2026-06-22'].featured.政策, ['previous-policy-1']);
  const later = input.briefs.find(brief => brief.date === '2026-06-22');
  later.featured.政策 = ['previous-policy-0'];
  later.pool.政策 = ['previous-policy-0'];
  const result = transform(input);
  assert.equal(result.manifest.cards['2026-06-22'].政策.result, 'REFERENCE_CONFLICT');
  assert.equal(result.dataset.briefs['2026-06-22'].briefBullets.政策, '');
  assert.deepEqual(result.dataset.briefs['2026-06-22'].featured.政策, []);
});
