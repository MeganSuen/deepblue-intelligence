'use strict';

const { multiDateFixture } = require('./fixtures.cjs');
const { prepare } = require('../../scripts/history/transform.cjs');
const { prepareEnrichment } = require('../../scripts/history/enrichment.cjs');
const { archiveModule } = require('../../miniprogram/utils/dataset-fingerprint');

function enrichmentFixture() {
  const archive = multiDateFixture();
  const records = Object.fromEntries(archive.intel.map(item => [item._id, item]));
  Object.assign(records['policy-one'], {
    city: '上海', district: '示例东区', park: '同名园', subjectCompany: '示例器件公司',
    chainHits: ['合成产业链'], sasacHits: ['合成国资条目'], sourceCount: 9, sourcesDisplay: '合成发布者',
    originalUrl: 'https://news.example.com/article?id=123', eventFingerprint: 'event-42', eventChainId: ''
  });
  Object.assign(records['policy-two'], {
    city: '上海', district: '示例东区', park: '另一园', industries: ['大模型'],
    originalUrl: 'https://news.example.com/article?access_token=private-test'
  });
  Object.assign(records['pending-pool'], { city: '上海', district: '示例西区', park: '同名园' });
  Object.assign(records['excluded-theme'], { city: '上海', district: '示例西区', industries: ['养老科技'] });
  Object.assign(records.unreviewed, { city: '北京', district: '示例北区', park: '同名园' });
  archive.intel.push({ ...records.unreviewed, _id: 'combined-city', city: '北京/苏州' });
  archive.intel.push({ ...records['policy-one'], _id: 'a-without-priority', industries: ['人工智能'], park: '另一园' });
  const sources = { ...archive.sources, admin: 'c'.repeat(64) };
  const admin = [{ _id: 'priority_industries', industries: { 养老科技: 7, 大模型: 7 } },
    { _id: 'industry_theme', industries: ['养老科技', '大模型'], labels: { 养老科技: '合成主题甲', 大模型: '合成主题乙' } }];
  const { dataset } = prepare(archive.intel, archive.briefs, sources);
  const baseline = Buffer.from(archiveModule(dataset));
  const { data, coverage } = prepareEnrichment(archive.intel, archive.briefs, admin, sources, baseline);
  return { archive, records, dataset, baseline, data, sources, admin, coverage };
}

module.exports = { enrichmentFixture };
