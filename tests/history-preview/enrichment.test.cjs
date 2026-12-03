'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { hash } = require('../../scripts/history/transform.cjs');
const { prepareEnrichment } = require('../../scripts/history/enrichment.cjs');
const { sha256 } = require('../../miniprogram/utils/dataset-fingerprint');
const { applyEnrichment, sourceLink } = require('../../miniprogram/utils/intel-enrichment');
const { enrichmentFixture } = require('./enrichment-fixture.cjs');

function merge(fixture, data = fixture.data, base = fixture.dataset) {
  return applyEnrichment(base, base.intel, data, base.industryTags);
}

test('metadata projection matches the rebuilt archive record by ID and preserves separate source counts', () => {
  const fixture = enrichmentFixture();
  const { dataset, data, records, baseline } = fixture;
  assert.equal(data.datasetSha256, hash(baseline));
  assert.equal(data.datasetSha256, sha256(baseline.toString()));
  assert.deepEqual(data.rows.map(row => row.id), dataset.intel.map(row => row._id));
  assert(!data.rows.some(row => ['ambiguous', 'rejected', 'hidden'].includes(row.id)));
  const item = merge(fixture).intel.find(row => row._id === 'policy-one');
  assert.equal(item.detail, dataset.intel.find(row => row._id === item._id).detail);
  for (const key of ['district', 'park', 'subjectCompany', 'chainHits', 'sasacHits', 'sourceCount', 'sourcesDisplay',
    'eventFingerprint', 'eventChainId', 'categoryL1', 'originalUrl', 'sources']) {
    assert.deepEqual(item[key], records['policy-one'][key]);
  }
  assert.equal(item.sourceCount, 9);
  assert.equal(item.sources.length, 1);
  assert.equal(merge(fixture).intel.find(row => row._id === 'policy-two').originalUrl, '');
});

test('generation refuses an unmatched original baseline and runtime refuses modified bodies, evidence and IDs', () => {
  const fixture = enrichmentFixture();
  const { archive, admin, sources, dataset, baseline, data } = fixture;
  assert.throws(() => prepareEnrichment(archive.intel, archive.briefs, admin, sources, Buffer.concat([baseline, Buffer.from(' ')])),
    /HISTORICAL_BASELINE_MISMATCH/);
  const changed = structuredClone(dataset);
  changed.intel[0].detail = 'different original';
  assert.strictEqual(merge(fixture, data, changed).intel, changed.intel);
  for (const edit of [
    value => { value.datasetVersion = 'stale'; },
    value => { value.datasetSha256 = '0'.repeat(64); },
    value => { value.sources.intel = '0'.repeat(64); },
    value => { value.rows[1].id = value.rows[0].id; },
    value => { value.rows[0].id = 'rejected'; },
    value => { value.rows[0].title = 'replacement'; },
    value => { value.rows[0].admission = 'APPROVED_PRIVATE'; },
    value => { value.rows[0].sourceIds = ['extra', 'another']; }
  ]) {
    const invalid = structuredClone(data);
    edit(invalid);
    const result = merge(fixture, invalid);
    assert.strictEqual(result.intel, dataset.intel);
    assert.deepEqual(result.themes, []);
    assert.deepEqual(result.priority, {});
  }
});

test('source URL policy blocks credentials, unsafe targets and secret parameters', () => {
  for (const link of [
    'javascript:alert(1)', 'file:///private/file', 'https://user:password@example.com/path',
    'https://127.0.0.1/path', 'https://[::1]/path', 'https://localhost/path', 'https://office.internal/path',
    'https://example.com/path?%74oken=secret', 'https://example.com/path?ACCESS_TOKEN=secret',
    'https://example.com/path?sig=secret', 'https://example.com/path?redirect=https%3A%2F%2Fsite.example.com',
    'https://example.com/path#access_token=secret', 'https://example.com/path?f=%2526token%253Dsecret',
    'https://example.com/%ZZ', 'https://example.com/%0A', 'https://example.com\\@127.0.0.1/'
  ]) assert.equal(sourceLink(link), '', link);
  for (const link of ['https://news.example.com/article?id=123', 'http://news.example.org/a#section', 'https://例子.com/x']) {
    assert.equal(sourceLink(link), link.includes('例子') ? '' : link);
  }
});
