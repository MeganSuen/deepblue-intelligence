'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { archiveDate, inspect, jsonLines, prepare, splitAnalysis } = require('../../scripts/history/transform.cjs');
const { fixture } = require('./fixtures.cjs');

function transform(input) {
  return prepare(input.intel, [input.brief], input.review, input.sources, input.date);
}

test('history rejects published rejects, hidden records and unknown review states before manual admission', () => {
  const input = fixture();
  const { dataset, manifest } = transform(input);
  assert.equal(dataset.mode, 'HISTORICAL');
  assert.deepEqual(dataset.intel.map(row => row._id), ['policy-two', 'policy-one', 'excluded-theme', 'demoted']);
  assert(!dataset.intel.some(row => row.dataClass || row.contentPassed || row.reviewStatus));
  const result = Object.fromEntries(manifest.decisions.map(row => [row.id, row.result]));
  assert.equal(result.rejected, 'REJECTED_OR_HIDDEN');
  assert.equal(result.hidden, 'REJECTED_OR_HIDDEN');
  assert.equal(result.ambiguous, 'AMBIGUOUS_STATUS');
  assert.equal(result.unreviewed, 'NOT_REVIEWED');
  assert.equal(result['pending-pool'], 'NOT_REVIEWED');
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
  assert.equal(dataset.brief.date, input.date);
  assert.deepEqual(dataset.brief.stats, input.brief.stats);
  assert.deepEqual(dataset.brief.featured.政策, ['policy-two', 'policy-one']);
  assert.equal(dataset.brief.pool.政策, null);
  assert.deepEqual(manifest.cards.政策.pool, ['policy-two', 'policy-one', 'pending-pool']);
  assert.deepEqual(dataset.brief.synthCards.政策.aiAnalysis, input.brief.synthCards.政策.aiAnalysis);
  assert.equal(dataset.brief.synthCards.同业, null);
  assert.equal(manifest.cards.同业.result, 'EMPTY_ARCHIVE_CATEGORY');
  assert.deepEqual(dataset.brief.unavailable, ['行业']);
  assert.equal(dataset.brief.synthCards.行业, null);
  assert.equal(dataset.brief.briefBullets.行业, '');
  assert.deepEqual(dataset.brief.featured.行业, []);
  assert.equal(manifest.cards.行业.result, 'REFERENCE_CONFLICT');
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
    assert.equal(manifest.cards.政策.result, 'REFERENCE_CONFLICT');
    assert.deepEqual(dataset.brief.featured.政策, []);
    assert.notEqual(dataset.brief.stats.total, dataset.intel.length);
  }
});

test('private decisions bind to inputs and a safe text projection, never package excluded data or raw URL', () => {
  const input = fixture();
  input.intel[0].detail = input.intel[0].detail.replace('虚构的长期融资需求。', '本行历史观察。');
  assert(inspect(input.intel[0]).institutionView);
  assert.equal(transform(input).manifest.decisions[0].result, 'TEXT_REVIEW_REQUIRED');
  input.review.intel['policy-one'].analysis = '保持长期资金需求的观察逻辑。';
  const { dataset, manifest } = transform(input);
  assert(dataset.intel.find(row => row._id === 'policy-one').analysisEdited);
  assert(!JSON.stringify(dataset).includes('example.invalid'));
  assert(!JSON.stringify(dataset).includes('pending-pool'));
  assert(!JSON.stringify(dataset).includes('隔离行业'));
  assert(!JSON.stringify(manifest).includes('长期资金需求'));
  assert.match(dataset.version, /^sha256:[a-f0-9]{64}$/);
  input.review.sources = { ...input.sources, intel: 'f'.repeat(64) };
  assert.throws(() => transform(input), /DOES_NOT_MATCH_INPUTS/);
});

test('JSON lines refuse malformed records and duplicate IDs cannot enter the archive index', () => {
  assert.deepEqual(jsonLines(Buffer.from('{"id":1}\n{"id":2}\n'), 'TEST'), [{ id: 1 }, { id: 2 }]);
  assert.throws(() => jsonLines(Buffer.from('{"id":1}\n[]\n'), 'TEST'), /INVALID_LINE_2/);
  const input = fixture();
  input.intel.push(input.intel[0]);
  assert.throws(() => transform(input), /DUPLICATE_ID/);
});

test('preview generation rejects tracked output and Git ignores private payloads and configuration', () => {
  const { execFileSync } = require('node:child_process');
  const path = require('node:path');
  const { build } = require('../../scripts/prepare-history-preview.cjs');
  assert.throws(() => build({ intel: 'unused', brief: 'unused', review: 'unused', date: '2026-07-20',
    output: 'miniprogram/demo-data' }), /OUTSIDE_PRIVATE_PREVIEW_ROOT/);
  const cwd = path.resolve(__dirname, '../..');
  const privatePaths = ['project.private.config.json',
    'tmp/B02-05-DATA-03A/contract-case/admission-manifest.json',
    'tmp/B02-05-DATA-03A/contract-case/private-preview/miniprogram/demo-data/dataset.js'];
  assert.deepEqual(execFileSync('git', ['check-ignore', '--', ...privatePaths], { cwd, encoding: 'utf8' })
    .trim().split('\n'), privatePaths);
});
