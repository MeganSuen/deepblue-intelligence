'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { projectMarketing } = require('../../scripts/simbank/project-marketing.cjs');
const { marketingFixture } = require('./marketing-fixture.cjs');

test('projects three business contexts and four actionable matches with authoritative states, relationship and evidence intact', () => {
  const { dataset, digest, runs } = marketingFixture();
  const before = structuredClone({ dataset, runs });
  const output = projectMarketing(dataset, digest, runs);
  assert.equal(output.leads.length, 3);
  assert.equal(output.leads.flatMap(row => row.matches).filter(row => row.status === 'verify').length, 4);
  const [lead, partner] = output.leads;
  assert.equal(output.datasetVersion, dataset.version);
  assert.equal(lead.sourceIntelId, 'policy-one');
  assert.equal(lead.assessedAt, runs[0].input.as_of);
  assert.deepEqual(lead.matches.map(row => row.status), ['verify', 'verify', 'research_only', 'excluded']);
  assert.deepEqual(lead.groups, [{ entry: 'cash_debt_candidates', lane: 'cash_debt_candidates', netGapCount: 1,
    candidateIds: ['FK-P-MARKETING-0-0', 'FK-P-MARKETING-0-1'] }]);
  assert.equal(lead.matches[1].relations[0].kind, 'specializes_same_gap');
  assert.equal(lead.matches[0].handoffs[0].status, 'research_only');
  assert.equal(lead.matches[0].alternatives[0].id, 'FK-P-MARKETING-0-1');
  assert.equal(lead.matches[0].ruleId, 'FK-R-MARKETING-0-0');
  assert.equal(lead.matches[0].signals[0].ref, 'intel:policy-one#detail:p1');
  assert.equal(partner.matches[0].channel, 'partner_consultation');
  assert.equal(partner.groups[0].netGapCount, 0);
  assert(!JSON.stringify(output).includes('KEYWORD-HIT-ONLY'));
  assert(!JSON.stringify(output).includes('recommendation_position'));
  assert.deepEqual({ dataset, runs }, before);
});

test('fails closed on unadmitted source, stale archive, altered raw artifact and duplicate business context', () => {
  const { dataset, digest, runs } = marketingFixture();
  for (const [change, error] of [
    [row => { row.result.source.intel_id = 'missing'; }, /MATCH_SOURCE_NOT_ADMITTED/],
    [row => { row.result.source.intel_id = 'rejected'; }, /MATCH_SOURCE_NOT_ADMITTED/],
    [row => { row.result.source.dataset_version = 'stale'; }, /MATCH_DATASET_MISMATCH/],
    [row => { row.result.source.dataset_sha256 = 'c'.repeat(64); }, /MATCH_DATASET_MISMATCH/],
    [row => { row.rawMatches[0].name = 'changed'; }, /MATCH_ARTIFACT_MISMATCH/]
  ]) {
    const [row] = structuredClone(runs);
    change(row);
    assert.throws(() => projectMarketing(dataset, digest, [row]), error);
  }
  const denied = structuredClone(dataset);
  denied.intel.find(row => row._id === 'policy-one').admission = 'REJECTED_OR_HIDDEN';
  assert.throws(() => projectMarketing(denied, digest, runs), /MATCH_SOURCE_NOT_ADMITTED/);
  assert.throws(() => projectMarketing(dataset, digest, [runs[0], runs[0]]), /DUPLICATE_BUSINESS_CONTEXT/);
});
