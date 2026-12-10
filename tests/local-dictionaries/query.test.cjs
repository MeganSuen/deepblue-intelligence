'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { readRecords } = require('../../scripts/dictionaries/literal.cjs');
const { openDictionaries, buildIndex, find } = require('../../scripts/dictionaries/archive.cjs');
const { createHistoricalReview } = require('../../scripts/dictionaries/historical.cjs');
const { createWorkflow } = require('../../scripts/agent/workflow.cjs');

function fixtureIndex(kind, rows) {
  return buildIndex(kind, visit => {
    rows.forEach((row, index) => visit(row, index + 1));
    return rows.length;
  });
}

test('reads only the literal export, with comments, string lists and trailing commas', () => {
  const exportText = '// contract\nmodule.exports = [{name: "样例\\\"甲", name_shorts: [\'甲地科创\',],},]; // end';
  const parsed = [];
  assert.equal(readRecords(Buffer.from(exportText), row => parsed.push({ ...row })), 1);
  assert.deepEqual(parsed, [{ name: '样例"甲', name_shorts: ['甲地科创'] }]);
  for (const body of [
    'module.exports = [{ name: compute() }];',
    'module.exports = [{ name: "A", name: "B" }];',
    'module.exports = []; process.exit();'
  ]) assert.throws(() => readRecords(Buffer.from(body), () => {}), /INVALID_DICTIONARY_LITERAL/);
});

test('exact and alias queries retain ordinals, collapse duplicate references and flag ambiguity/conflicts', () => {
  const fullName = '样例甲科创发展有限公司';
  const index = fixtureIndex('enterprise-parks', [
    { name: fullName, name_shorts: ['甲地科创', '甲科'], city: '甲城', district: '一区', park: '甲园' },
    { name: fullName, name_shorts: ['甲地科创'], city: '甲城', district: '一区', park: '甲园' },
    { name: fullName, name_shorts: ['甲地企业'], city: '甲城', district: '二区', park: '乙园' },
    { name: '样例乙创新发展有限公司', name_shorts: ['甲地科创'], city: '乙城' }
  ]);
  const lookup = value => find(index, value, { version: 'fixture' });
  const result = lookup(fullName);
  assert.equal(result.status, 'CONFLICT');
  assert.equal(result.count, 1);
  assert.equal(result.candidates[0].basis, 'EXACT_NAME');
  assert.deepEqual(result.candidates[0].variants.map(row => row.rows), [[1, 2], [3]]);
  assert.equal(lookup('甲地企业').candidates[0].basis, 'EXACT_ALIAS');
  assert.deepEqual(lookup('甲地企业').candidates[0].matchedRows, [3]);
  assert.equal(lookup('甲地科创').status, 'AMBIGUOUS');
  assert.equal(lookup('甲地科创').count, 2);
  for (const value of ['甲科', '关于甲地科创的报道', '样例丙科技有限公司']) {
    assert.equal(lookup(value).status, 'NO_MATCH');
  }
  result.candidates[0].variants[0].rows.pop();
  assert.deepEqual(lookup(fullName).candidates[0].variants[0].rows, [1, 2]);
});

test('investor legal names join duplicate references without exposing contact fields', () => {
  const name = '合成投资机构有限公司';
  const index = fixtureIndex('invest-institutions', [
    { name: '虚构合成资本', fullName: name, name_shorts: ['合成私募'], keyPerson: '不得进入查询索引' },
    { name: '合成资本私募', fullName: name, name_shorts: [] },
    { name: '虚构合成资本', fullName: '不同合成机构有限公司', name_shorts: [] }
  ]);
  const result = find(index, name, {});
  assert.equal(result.status, 'MATCH');
  assert.equal(result.candidates[0].basis, 'REGISTERED_FULL_NAME');
  assert.deepEqual(result.candidates[0].variants[0].rows, [1, 2]);
  assert.equal(find(index, '虚构合成资本', {}).status, 'AMBIGUOUS');
  assert.doesNotMatch(JSON.stringify(result), /keyPerson|不得进入查询索引/);
});

test('fixed manifest entries still require verified bytes and accessible independent files', t => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'dictionary-fixtures-'));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const relative = 'dictionaries/2026-08-14/trusted-domains.js';
  const manifest = { archivedAssets: [{ archiveRelativePath: relative, size: 7704, recordCount: 136,
    sha256: '1a7a0db405736b4890e5f9c96c8ce6d9817052cd261312994022b5992f2df3f0' }] };
  const manifestFile = path.join(root, 'ASSET_MANIFEST.json');
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  const archives = openDictionaries(root);
  assert.equal(archives.lookup('trusted-domains', 'news.gov.cn').status, 'MISSING');
  assert.equal(archives.lookup('trusted-domains', 'https://news.gov.cn@other.gov.cn').status, 'INVALID_QUERY');
  assert.equal(archives.lookup('trusted-domains', 'https://news.gov.cn:8081/a').status, 'INVALID_QUERY');
  assert.equal(archives.lookup('enterprise-parks', '虚构公司').status, 'INVALID_ASSET');
  assert.throws(() => archives.lookup('constructor', '虚构公司'), /UNKNOWN_DICTIONARY/);
  fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
  fs.writeFileSync(path.join(root, relative), Buffer.alloc(7704, 65));
  assert.equal(openDictionaries(root).lookup('trusted-domains', 'news.gov.cn').status, 'INVALID_ASSET');
  manifest.archivedAssets.push(manifest.archivedAssets[0]);
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  assert.equal(openDictionaries(root).lookup('trusted-domains', 'news.gov.cn').status, 'INVALID_ASSET');
  const symlink = path.join(root, 'link');
  fs.symlinkSync(root, symlink);
  assert.throws(() => openDictionaries(symlink), /UNSAFE_DICTIONARY_ROOT/);
  assert.throws(() => openDictionaries(path.join(root, 'backup', 'bundle')), /UNSAFE_DICTIONARY_ROOT/);
});

const article = {
  _id: 'news-a', admission: 'APPROVED_PRIVATE', title: '合成园区公布申报细则',
  summary: '合成园区公布申报细则并开放申报。', detail: '在园内登记的企业可以准备申报。',
  category: '政策', publishDate: '2026-01-01', city: '甲城'
};
const dataset = { mode: 'HISTORICAL', intel: [article, { ...article, _id: 'news-b', rejected: true }] };

test('historical review limits lookups to admitted IDs and treats metadata as separate references', () => {
  const calls = [];
  const review = createHistoricalReview(dataset, { lookup: (...input) => calls.push(input) },
    [{ ...article, subjectCompany: '合成园区', park: '合成园区', originalUrl: 'https://news.gov.cn/article' }]);
  const result = review.forIntel(article._id, new Set());
  assert.equal(result.metadata, 'AVAILABLE');
  assert.equal(result.subject.basis, 'ARCHIVE_SUBJECT');
  assert.equal(result.archiveGeography.park, '合成园区');
  assert.equal(article.park, undefined);
  assert.deepEqual(calls.map(([kind]) => kind), [
    'enterprise-parks', 'enterprise-chain', 'enterprise-sasac', 'invest-institutions', 'cluster-parks',
    'cluster-parks', 'trusted-domains'
  ]);
  for (const id of ['news-b', 'missing', 'news-a']) {
    assert.throws(() => review.forIntel(id, new Set(['news-a'])), /SOURCE_UNAVAILABLE/);
    assert.throws(() => review.forDraft(id, '合成园区', new Set(['news-a'])), /SOURCE_UNAVAILABLE/);
  }
  assert.equal(calls.length, 7);
  assert.equal(createHistoricalReview(dataset, {}, null).forIntel(article._id, new Set()).metadata, 'UNAVAILABLE');
  assert.throws(() => createHistoricalReview({ ...dataset, mode: 'SYNTHETIC' }, {}), /HISTORICAL_MODE_REQUIRED/);
});

test('Agent prepares local references and checks an anchored lead subject without changing either public result or prompt', async () => {
  const calls = [];
  const body = [];
  const local = [];
  const privateMarker = '专用字典字段且不可出站';
  const review = createHistoricalReview(dataset, { lookup(kind, value) {
    calls.push([kind, value]);
    return { status: 'MATCH', privateMarker };
  }, mentions(kind, text) {
    if (kind !== 'cluster-parks' || !text.includes('合成园区')) return { status: 'MATCH', candidates: [] };
    return { status: 'MATCH', candidates: [{ name: privateMarker, variants: [{ values: { city: '甲城' } }] }] };
  } }, [{ ...article, subjectCompany: '档案主体名称' }]);
  const draft = { subject: '合成园区', title: '跟进园区申报细则',
    description: '合成园区公布申报细则，可按公开说明跟踪受理安排。',
    actionSuggestion: '联系公开窗口核对申报流程与材料要求。',
    basis: 'summary', targetType: '园区', urgency: 'medium' };
  const dependencies = { dataset, digest: 'fixture',
    pack: { identity: {}, asset: () => ({ bytes: Buffer.from('{"rules":[],"products":[]}') }) },
    search: () => [{ chunk_id: 'fixture', title: '合成规则', text: '公开适用范围' }],
    generate: async function* ({ kind, messages, dictionaryContext }) {
      local.push(dictionaryContext);
      body.push(JSON.stringify(messages));
      yield kind === 'chat' ? '先核对公开申报条件。' : JSON.stringify(draft);
    } };
  const input = { sourceId: article._id, question: '政策如何申报', rejected: new Set(), signal: new AbortController().signal };
  const plain = createWorkflow(dependencies);
  const wired = createWorkflow({ ...dependencies, dictionaryReview: review });
  for (const kind of ['chat', 'lead']) {
    const expected = await plain.run({ ...input, kind });
    const { dictionaryContext, ...result } = await wired.run({ ...input, kind });
    assert.deepEqual(result, expected);
    assert.equal(dictionaryContext.intel.length, 1);
    assert.equal(dictionaryContext.draft?.basis, kind === 'lead' ? 'SOURCE_ANCHORED_DRAFT_SUBJECT' : undefined);
    assert.equal(body.at(-1), body.at(-2));
    assert.equal(local.at(-2), undefined);
    assert.deepEqual(local.at(-1).clusterParksHits, [{ name: privateMarker, city: '甲城' }]);
    assert.doesNotMatch(body.at(-1), /专用字典字段且不可出站|档案主体名称/);
  }
  assert.equal(calls.length, 15);
  const rejected = new Set([article._id]);
  await assert.rejects(wired.run({ ...input, kind: 'lead', rejected }), /SOURCE_UNAVAILABLE/);
  assert.equal(calls.length, 15);
});

test('the operations dictionary prepares bounded local context and normalizes Shanghai geography without extending the authorized host', async () => {
  const { openOperationsDictionary } = require('../../server/crawl-recovery/operations/live-dictionary.cjs');
  const { tagging } = require('../../server/crawl-recovery/workflow/tagging.cjs');
  const hit = (name, values) => ({ status: 'MATCH', candidates: [{ name, variants: [{ values }] }] });
  const enterprise = '合成研发服务有限公司';
  const archive = {
    mentions(kind, text) {
      if (kind === 'invest-institutions' && text.includes('合成创投')) {
        return hit('合成创投', { fields: ['集成电路'], contact: 'LOCAL_PRIVATE' });
      }
      if (kind === 'enterprise-parks' && text.includes(enterprise)) {
        return hit(enterprise, { city: '上海', district: '示例区', park: '同名园' });
      }
      return { status: 'NO_MATCH', candidates: [] };
    },
    subject(kind, name) {
      if (kind === 'enterprise-parks' && name === enterprise) {
        return hit(enterprise, { city: '上海', district: '示例区', park: '同名园' });
      }
      return { status: 'NO_MATCH', candidates: [] };
    },
    trusted() { return { status: 'MATCH' }; }
  };
  const dictionary = openOperationsDictionary(undefined, 'news.example.org',
    { 上海: { 示例区: ['同名园'] }, 北京: { 测试区: ['同名园'] } }, archive);
  assert.equal(dictionary.prefilter({ url: 'https://news.example.org/a' }), true);
  assert.equal(dictionary.trusted('https://extra.example.org/a'), false);
  assert.equal(dictionary.trusted('https://news.example.org/a'), true);
  const { cityLabels } = require('../../miniprogram/utils/intel-geography');
  assert.deepEqual(cityLabels('上海市/北京、上海'), ['上海', '北京']);
  assert.deepEqual(dictionary.normalizeGeography('上海', '上海市示例、示例区', '上海市同名园'), {
    districts: ['示例区'], parks: ['同名园']
  });

  const article = { title: '技术研讨会', content: enterprise + '和合成创投参与公开研讨会' };
  const local = dictionary.context(article);
  assert.deepEqual(local.investHits, [{ name: '合成创投', fields: ['集成电路'] }]);
  assert.equal(dictionary.briefContext([{ ...article, city: '北京', summary: article.content }]).parksHits.length, 0);
  assert.equal(dictionary.context({ ...article, city: '北京' }).parksHits.length, 0);
  const result = city => tagging({ id: 'synthetic-1', card: article, article, extracted: { city }, dictionaryContext: local },
    async (_method, payload) => {
      assert.equal(payload.dictionaryContext.investHits[0].name, '合成创投');
      return { subjectCompany: enterprise, district: '', park: '', eventFingerprint: '合成机构参加公开研讨会' };
    }, dictionary);
  assert.equal((await result('上海')).park, '');
  assert.equal((await result('北京')).park, '');
});

test('lead references use the original article and omit parks inferred solely from an archive address', () => {
  const subject = '合成企业股份有限公司';
  const source = { ...article, city: '上海', title: subject + '与合成创投举行路演' };
  const result = (name, values) => ({ candidates: [{ name, variants: [{ values }] }] });
  const review = createHistoricalReview({ ...dataset, intel: [source] }, {
    mentions(kind, text) {
      if (kind === 'enterprise-parks' && text.includes(subject)) {
        return result(subject, { park: '只见于地址的园区', city: '上海' });
      }
      if (kind === 'invest-institutions') {
        if (text.includes('追问专用投资机构')) return result('追问专用投资机构', { fields: ['生物医药'] });
        if (text.includes('合成创投')) return result('合成创投', { fields: ['新能源'] });
      }
      return { candidates: [] };
    }
  }, []);
  const references = review.forContext([source._id], '追问专用投资机构', new Set(), { articleOnly: true });
  assert.deepEqual(references.parksHits, []);
  assert.deepEqual(references.investHits, [{ name: '合成创投', fields: ['新能源'] }]);
});
