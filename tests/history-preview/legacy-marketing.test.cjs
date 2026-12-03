'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { prepare } = require('../../scripts/history/transform.cjs');
const { projectLegacy } = require('../../scripts/history/legacy-marketing.cjs');
const { archiveModule } = require('../../miniprogram/utils/dataset-fingerprint');
const { readLegacyProjection } = require('../../miniprogram/utils/legacy-marketing');
const { fixture } = require('./fixtures.cjs');

test('legacy projection retains source-backed original segments, urgency, labels and history without private ownership', () => {
  const input = fixture();
  const { dataset } = prepare(input.intel, [input.brief], input.sources);
  const bytes = Buffer.from(archiveModule(dataset));
  const example = { title: '模拟融资事项', description: '保留原句，省略另外片段。', action_suggestion: '核对公开公告',
    sourceIntelId: 'policy-one', status: 'adopted', createdAt: { $date: '2026-07-20T00:00:00Z' },
    infoDate: '07-19', deadlineHint: '本季度内', urgency: 'medium', subjectCompany: '合成企业',
    hasChain: true, park: '测试园区', targetType: '企业', products: ['历史方向甲', '待隔离方向乙'],
    openid: 'private-user-identifier', remark: 'private note' };
  const { data, summary } = projectLegacy([
    { ...example, _id: 'one' }, { ...example, _id: 'two', sourceIntelId: 'rejected' },
    { ...example, _id: 'three', sourceIntelId: '' }, { ...example, _id: 'four', sourceIntelId: 'ambiguous' },
    { ...example, _id: 'five', description: '联系电话 13800138000' },
    { ...example, _id: 'six', status: 'ignored' }
  ], bytes, 'a'.repeat(64), {
    one: { keep: { description: [[0, 4]] }, productIndexes: [0] }, five: {}, six: { productIndexes: [0] }
  });
  assert.deepEqual(summary.admitted, { adopted: 1, ignored: 1 });
  assert.deepEqual(summary.excluded, { SOURCE_NOT_VISIBLE: 2, SOURCE_UNCONFIRMED: 1, PRIVATE_OR_INVALID_CONTENT: 1 });
  assert.equal(data.leads[0].description, '保留原句');
  assert.equal(data.leads[0].actionSuggestion, '核对公开公告');
  assert.equal(data.leads[0].deadlineHint, '本季度内');
  assert.equal(data.leads[0].originalInfoDate, '07-19');
  assert.equal(data.leads[0].archiveDate, '2026-07-20');
  assert.deepEqual(data.leads[0].products, ['历史方向甲']);
  assert.doesNotMatch(JSON.stringify(data), /private|13800138000|openid|待隔离方向乙/);
  const visible = new Map(dataset.intel.map(item => [item._id, item]));
  const restored = readLegacyProjection(dataset, data, visible, []);
  assert.deepEqual(restored.map(item => item.status), ['archived', 'archived']);
  assert.deepEqual(restored.map(item => item.legacyStatus), ['adopted', 'ignored']);
  assert.equal(restored[0].intelTitle, visible.get('policy-one').title);
  assert.deepEqual(readLegacyProjection(dataset, { ...data, datasetSha256: 'b'.repeat(64) }, visible, []), []);
  const invalid = structuredClone(data);
  invalid.leads[0].remark = 'injected';
  assert.deepEqual(readLegacyProjection(dataset, invalid, visible, []), []);
  assert.deepEqual(readLegacyProjection(dataset, data, new Map(), []), []);
});
