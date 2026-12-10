'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { assess } = require('../../scripts/simbank/adapter.cjs');
const { discover, hash, paths } = require('../../scripts/simbank/release.cjs');
const { compile } = require('../../scripts/simbank/contract.cjs');

const repo = path.resolve(__dirname, '../..');
const tmp = path.join(repo, 'tmp/B02-05-SIMBANK-01');
const draft = 'https://json-schema.org/draft/2020-12/schema';
const str = { type: 'string' };
const business = { subject: 'Synthetic company', project: 'Synthetic project', transaction: 'Synthetic trade', purpose: 'Synthetic working funds' };
const payload = {
  scope: business, as_of: '2026-12-01', financing_preference: 'unconfirmed',
  signals: { demo: { state: 'asserted', value: true } }, evidence: {}
};
const query = 'synthetic fixture';
const source = { kind: 'synthetic_reference', case_id: 'unit-test' };
const inputSchema = {
  $schema: draft, type: 'object', required: ['signals', 'evidence'], additionalProperties: false,
  dependentRequired: { scope: ['as_of'] },
  properties: {
    as_of: { type: 'string', format: 'date' },
    scope: { type: 'object', required: Object.keys(business), additionalProperties: false,
      properties: Object.fromEntries(Object.keys(business).map(key => [key, { type: 'string', minLength: 1 }])) },
    financing_preference: { enum: ['unconfirmed', 'confirmed'] },
    signals: { type: 'object' }, evidence: { type: 'object' }
  }
};
const outputSchema = {
  $schema: draft, type: 'array', items: {
    type: 'object', required: ['candidate', 'status', 'triggered_rule_ids', 'path_diagnostics'],
    properties: {
      candidate: { type: 'string', pattern: '^FK-P-' },
      status: { enum: ['priority', 'verify', 'research_only', 'excluded'] },
      triggered_rule_ids: { type: 'array', items: str, uniqueItems: true },
      path_diagnostics: { type: 'array', minItems: 1 }
    }
  }
};

const matchFixture = `import json
from pathlib import Path
import sys
data = json.loads((Path(__file__).resolve().parents[1] / "data/knowledge.json").read_text())
json.loads(Path(sys.argv[-1]).read_text())
print(json.dumps(data["fixture_units" if "--opportunity-units" in sys.argv else "fixture_matches"]))
`;
const searchFixture = `import json
from pathlib import Path
print(json.dumps(json.loads((Path(__file__).resolve().parents[1] / "retrieval/chunks.json").read_text())))
`;

function knowledge(version) {
  const statuses = ['verify', 'verify', 'research_only', 'excluded'];
  const products = statuses.map((_, index) => ({
    id: 'FK-P-SYNTHETIC-' + index, name: 'Synthetic offer ' + index, mechanism_type: 'loan',
    offer_relations: index === 1 ? [{ kind: 'alternative', target: 'FK-P-SYNTHETIC-0' }] : []
  }));
  const rules = products.map((offer, index) => ({
    id: 'FK-R-SYNTHETIC-' + index, candidate: offer.id, source_ids: ['FK-S-SYNTHETIC'], signals: ['demo']
  }));
  const rows = rules.map((rule, index) => ({
    candidate: rule.candidate, name: products[index].name, scope: business, rule_id: rule.id,
    status: statuses[index], triggered_rule_ids: [rule.id], applicable_rule_ids: index === 3 ? [] : [rule.id],
    path_diagnostics: [{ rule_id: rule.id, status: statuses[index], signals: rule.signals, source_ids: rule.source_ids }],
    common_evidence: { pending_evidence: ['borrower'], failed_evidence: [], blockers: [], evidence_status: { borrower: 'unknown' } },
    source_ids: rule.source_ids, alternatives_to_verify: index === 0 ? [products[1].id] : [], handoff: [],
    financing_preference: 'unconfirmed', next_action: 'Check the synthetic borrower and purpose',
    recommendation_position: { context: business, lane: 'cash_debt_candidates', key: 'cash_debt_candidates',
      incremental_capacity_established: false, relations: products[index].offer_relations }
  }));
  return {
    knowledge_version: version, schema_version: '3.1.0', products, services: [], rules,
    sources: [{ id: 'FK-S-SYNTHETIC', title: 'Synthetic citation', publisher: 'Test', locator: 'Test paragraph' }],
    fixture_matches: rows,
    fixture_units: [{ scope: business, lane: 'cash_debt_candidates', entry: 'cash_debt_candidates', net_gap_count: 1,
      offers: rows.slice(0, 2).map(row => ({ candidate: row.candidate, status: row.status, relations: row.recommendation_position.relations })) }]
  };
}

function packageFixture(t, options = {}) {
  const marker = options.cloud ? 'private_cvm_authorized_projects_read_only' : 'owner_authorized_local_projects_read_only';
  const version = options.version ?? '17.4.2';
  execFileSync('git', ['check-ignore', '--quiet', '--', 'tmp/B02-05-SIMBANK-01/testpack-check'], { cwd: repo });
  fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
  const root = options.root ?? fs.mkdtempSync(path.join(tmp, 'testpack-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const placement = 'releases/' + version;
  const release = path.join(root, placement);
  const write = (relative, value) => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const bytes = Buffer.from(typeof value === 'string' ? value : JSON.stringify(value));
    fs.writeFileSync(file, bytes);
    return { bytes: bytes.length, sha256: hash(bytes) };
  };
  const data = knowledge(version);
  options.change?.(data);
  const files = Object.entries({
    [paths.search]: searchFixture,
    [paths.chunks]: { products: [{ id: data.products[0].id, chunk_id: 'synthetic-chunk', title: 'Synthetic offer',
      score: 1, refs: [], source_ids: ['FK-S-SYNTHETIC'] }] },
    [paths.match]: options.matcher ?? matchFixture,
    [paths.knowledge]: data,
    [paths.inputSchema]: inputSchema,
    [paths.outputSchema]: outputSchema
  }).map(([relative, value]) => ({ path: relative, ...write(placement + '/' + relative, value) }));
  const publication = { consume_scope: marker, stage: options.cloud ? 'cloud_validated' : 'local_validated',
    publication_status: 'approved_for_scope' };
  const manifestFile = placement + '/manifest.json';
  const manifest = { package_id: 'shanghai-tech-bank', knowledge_version: version, schema_version: '3.1.0', files, ...publication };
  const manifestDigest = write(manifestFile, manifest).sha256;
  const pointer = { manifest: manifestFile, manifest_sha256: manifestDigest, schema_version: '3.1.0', ...publication };
  const current = { ...pointer, version_path: placement, knowledge_version: version };
  const entry = { ...pointer, current_version: version, version_tree: 'releases', package_id: 'shanghai-tech-bank',
    current_entry: 'CURRENT.json', package_root: '.', knowledge_attribute: 'fictional_simulation' };
  write('CURRENT.json', current);
  write('KNOWLEDGE_CATALOG.json', { packages: [entry] });
  return { root, release, version, current, entry, write, manifestDigest };
}

test('discovers the catalog-selected version, validates asset fingerprints and detects rotation', t => {
  const fixture = packageFixture(t);
  const pack = discover(fixture.root);
  assert.deepEqual(pack.identity, { package_id: 'shanghai-tech-bank', knowledge_version: fixture.version,
    schema_version: '3.1.0', manifest_sha256: fixture.manifestDigest });
  const asset = pack.asset(paths.inputSchema);
  assert.equal(pack.verify()[paths.inputSchema], hash(asset.bytes));
  fixture.write('CURRENT.json', { ...fixture.current, knowledge_version: '99.0.0' });
  assert.throws(() => pack.verify(), /KB_RELEASE_CHANGED/);
  assert.throws(() => discover(fixture.root), /KB_VERSION_OR_SCHEMA_MISMATCH/);
});

test('cloud FINAL pins an approved immutable release and the next business discovers a rotated pointer', t => {
  fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
  const base = fs.mkdtempSync(path.join(fs.realpathSync(tmp), 'cvm-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const first = packageFixture(t, { cloud: true, root: path.join(base, 'releases/a/bundle/FINAL') });
  const second = packageFixture(t, { cloud: true, root: path.join(base, 'releases/b/bundle/FINAL'), version: '17.4.3' });
  const final = path.join(base, 'FINAL');
  fs.symlinkSync(path.relative(base, first.root), final);
  const pinned = discover(final, { cloud: true });
  pinned.asset(paths.search);
  fs.symlinkSync(second.root, final + '.next');
  fs.renameSync(final + '.next', final);
  assert.equal(pinned.identity.knowledge_version, first.version);
  assert.equal(pinned.verify()[paths.search], hash(pinned.asset(paths.search).bytes));
  assert.equal(discover(final, { cloud: true }).identity.knowledge_version, second.version);
  assert.throws(() => discover(final), /UNSAFE_KB_ROOT/);
  assert.throws(() => discover(second.root), /KB_SCOPE_NOT_APPROVED/);

  const local = packageFixture(t, { root: path.join(base, 'releases/local/bundle/FINAL') });
  fs.unlinkSync(final);
  fs.symlinkSync(local.root, final);
  assert.throws(() => discover(final, { cloud: true }), /KB_SCOPE_NOT_APPROVED/);
  fs.unlinkSync(final);
  fs.symlinkSync('../outside/FINAL', final);
  assert.throws(() => discover(final, { cloud: true }), /UNSAFE_CLOUD_KB_POINTER/);
  fs.unlinkSync(final);
  fs.symlinkSync('a', path.join(base, 'releases', 'alias'));
  fs.symlinkSync('releases/alias/bundle/FINAL', final);
  assert.throws(() => discover(final, { cloud: true }), /UNSAFE_PACKAGE_PATH/);
  fs.appendFileSync(path.join(first.release, paths.search), '\n# changed bytes\n');
  assert.throws(() => pinned.verify(), /KB_ASSET_DIGEST_MISMATCH/);
});

test('fails closed for a wrong package, version, manifest digest or tampered program', t => {
  const fixture = packageFixture(t);
  fixture.write('KNOWLEDGE_CATALOG.json', { packages: [{ ...fixture.entry, package_id: 'different-package' }] });
  assert.throws(() => discover(fixture.root), /WRONG_KB_PACKAGE/);
  fixture.write('KNOWLEDGE_CATALOG.json', { packages: [{ ...fixture.entry, schema_version: '9.1.0' }] });
  assert.throws(() => discover(fixture.root), /KB_VERSION_OR_SCHEMA_MISMATCH/);
  fixture.write('KNOWLEDGE_CATALOG.json', { packages: [fixture.entry] });
  fixture.write('CURRENT.json', { ...fixture.current, manifest_sha256: '0'.repeat(64) });
  assert.throws(() => discover(fixture.root), /KB_MANIFEST_DIGEST_MISMATCH/);
  fixture.write('CURRENT.json', fixture.current);
  const pack = discover(fixture.root);
  fs.appendFileSync(path.join(fixture.release, paths.match), '\n# changed bytes\n');
  assert.throws(() => pack.asset(paths.match), /KB_ASSET_DIGEST_MISMATCH/);
});

test('rejects traversal, symlink assets, and paths absent from the manifest', t => {
  const fixture = packageFixture(t);
  const pack = discover(fixture.root);
  assert.throws(() => pack.asset('../../outside'), /UNLISTED_KB_ASSET/);
  const moved = packageFixture(t);
  const pinned = discover(moved.root);
  fs.renameSync(moved.release, moved.release + '.moved');
  fs.symlinkSync(moved.release + '.moved', moved.release);
  assert.throws(() => pinned.asset(paths.knowledge), /UNSAFE_PACKAGE_PATH/);
  const target = path.join(fixture.release, paths.search);
  fs.renameSync(target, target + '.safe');
  fs.symlinkSync(target + '.safe', target);
  assert.throws(() => pack.asset(paths.search), /UNSAFE_PACKAGE_PATH/);
  const escaped = '../' + fixture.version;
  fixture.write('CURRENT.json', { ...fixture.current, version_path: escaped, manifest: escaped + '/manifest.json' });
  fixture.write('KNOWLEDGE_CATALOG.json', { packages: [{ ...fixture.entry, version_tree: '..', manifest: escaped + '/manifest.json' }] });
  assert.throws(() => discover(fixture.root), /INVALID_PACKAGE_PATH/);
});

test('validates the supported schema subset and denies invalid date, missing reference, extra data and unknown keywords', () => {
  const validate = compile(inputSchema);
  assert(validate(payload));
  assert(!validate({ ...payload, as_of: '2026-02-30' }));
  const { as_of, ...undated } = payload;
  assert(!validate(undated));
  assert(!validate({ ...payload, stray: true }));
  const observation = compile({
    type: 'object', required: ['state', 'value'],
    properties: { state: { enum: ['verified', 'unknown'] }, value: { type: ['boolean', 'null'] }, ref: str },
    if: { properties: { state: { const: 'verified' } } },
    then: { required: ['ref'], properties: { ref: { minLength: 1 }, value: { type: 'boolean' } } }
  });
  assert(observation({ state: 'unknown', value: null }));
  assert(!observation({ state: 'verified', value: true }));
  assert(!observation({ state: 'verified', value: null, ref: 'synthetic' }));
  assert.throws(() => compile({ type: 'string', maxLength: 10 }), /UNSUPPORTED_KB_SCHEMA/);
  assert.throws(() => compile({ $ref: 'https://example.invalid/schema' }), /UNSUPPORTED_KB_SCHEMA/);
});

test('executes the independent synthetic CLIs and retains scope, status, citations and same-need alternatives', t => {
  const fixture = packageFixture(t);
  const pack = discover(fixture.root);
  const before = Object.fromEntries(Object.values(paths).map(file => [file, hash(pack.asset(file).bytes)]));
  const { directory, result } = assess(pack, { payload, query, source });
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  assert.equal(result.knowledge.manifest_sha256, fixture.manifestDigest);
  assert.equal(result.retrieval.products[0].chunk_id, 'synthetic-chunk');
  assert.deepEqual(result.matches.map(row => row.status), ['verify', 'verify', 'research_only', 'excluded']);
  assert.equal(result.matches[0].common_evidence.evidence_status.borrower, 'unknown');
  assert.equal(result.matches[0].source_ids[0], result.citations.sources[0].id);
  assert.deepEqual(result.matches[0].scope, business);
  assert.deepEqual(result.matches[0].alternatives_to_verify, [result.matches[1].candidate]);
  assert.equal(result.opportunity_units.length, 1);
  assert.equal(result.opportunity_units[0].net_gap_count, 1);
  assert.equal(result.opportunity_units[0].offers.length, 2);
  assert.equal(result.opportunity_units[0].offers[1].relations[0].target, result.matches[0].candidate);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, 'matches.raw.json'))), result.matches);
  assert.deepEqual(pack.verify(), before);
  assert(!fs.existsSync(path.join(fixture.release, 'tests/__pycache__')));
});

test('does not turn historical assertions or unknown financing preference into verified demand', t => {
  const pack = discover(packageFixture(t).root);
  const historicalSource = { kind: 'historical', intel_id: 'synthetic-record', published_at: '2026-06-01' };
  const historical = structuredClone(payload);
  historical.signals.demo = { state: 'verified', value: true, observed_at: historicalSource.published_at, scope: business };
  assert.throws(() => assess(pack, { payload: historical, query, source: historicalSource }), /HISTORICAL_REPORT_IS_NOT_VERIFICATION/);
  historical.financing_preference = 'confirmed';
  assert.throws(() => assess(pack, { payload: historical, query, source: historicalSource }), /HISTORICAL_INTENT_MUST_REMAIN_UNCONFIRMED/);
  const promoted = discover(packageFixture(t, { change(data) { data.fixture_matches[0].status = 'priority'; } }).root);
  historical.financing_preference = 'unconfirmed';
  historical.signals.demo.state = 'asserted';
  historical.signals.demo.ref = 'intel:synthetic-record#detail:p1';
  assert.throws(() => assess(promoted, { payload: historical, query, source: historicalSource }), /HISTORICAL_NEED_NOT_ESTABLISHED/);
});

test('rejects malformed output and duplicate cash units and returns no fabricated successful result', t => {
  const malformed = discover(packageFixture(t, { change(data) { data.fixture_matches[0].status = 'made-up'; } }).root);
  assert.throws(() => assess(malformed, { payload, query, source }), /MATCH_OUTPUT_SCHEMA_REJECTED/);
  const duplicate = discover(packageFixture(t, { change(data) { data.fixture_units.push(data.fixture_units[0]); } }).root);
  assert.throws(() => assess(duplicate, { payload, query, source }), /INVALID_OR_DUPLICATE_OPPORTUNITY_UNIT/);
  const failing = discover(packageFixture(t, { matcher: 'raise SystemExit(27)\n' }).root);
  assert.throws(() => assess(failing, { payload, query, source }), /MATCHER_FAILED/);
});

test('denies attempted filesystem writes by a verified child and leaves the checked package intact', t => {
  const fixture = packageFixture(t, { matcher: 'from pathlib import Path\nPath(__file__).with_name("forbidden.txt").write_text("must not write")\n' });
  const pack = discover(fixture.root);
  const old = pack.asset(paths.match).bytes;
  assert.throws(() => assess(pack, { payload, query, source }), /MATCHER_FAILED/);
  assert(!fs.existsSync(path.join(fixture.release, 'tests/forbidden.txt')));
  assert(pack.asset(paths.match).bytes.equals(old));
});
