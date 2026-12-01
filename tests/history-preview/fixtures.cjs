'use strict';

const date = '2026-07-20';
const sources = { intel: 'a'.repeat(64), brief: 'b'.repeat(64) };

function item(_id, category = '政策', extras = {}) {
  return {
    _id, category, categoryL1: category, city: '全国', importance: 'normal', industries: ['养老科技'],
    published: true, rejected: false, reviewStatus: 'pending',
    title: '测试档案 ' + _id, summary: '可测试摘要',
    detail: '### 事实\n虚构测试记录。\n【AI 分析，仅供参考】\n### 观察\n虚构的长期融资需求。',
    publishTime: '2026-07-19 12:01:45', createdAt: { $date: '2026-07-19T16:02:01.12Z' },
    sources: [{ id: 'legacy/source', name: '合成来源' }], sourcesDisplay: '',
    originalUrl: 'https://example.invalid/unpackaged', ...extras
  };
}

function fixture() {
  const intel = [
    item('policy-one'), item('policy-two'),
    item('pending-pool'), item('excluded-theme', '政策', { themeExcluded: true }),
    item('demoted', '行业', { briefDemoted: true }),
    item('rejected', '行业', { rejected: true, reviewStatus: 'rejected', isReverseExample: true }),
    item('ambiguous', '行业', { reviewStatus: undefined }),
    item('hidden', '行业', { isHidden: true }),
    item('unreviewed', '同业')
  ];
  const card = { title: '虚构简报', summary: '虚构小结', detail: '虚构分类事实',
    aiAnalysis: { 总行管理层: '风险组合', 研究员: '研究变量', 营销团队: '服务场景' } };
  const brief = {
    date, stats: { total: 30, byCategory: { 政策: 17, 同业: 5, 行业: 8 },
      byIndustry: { 养老科技: 15 }, hotTracks: [{ name: '养老科技', count: 15 }] },
    featured: { 政策: ['policy-two', 'policy-one'], 同业: [], 行业: ['rejected'] },
    pool: { 政策: ['policy-two', 'policy-one', 'pending-pool'], 同业: [], 行业: ['rejected'] },
    synthCards: { 政策: card, 同业: null, 行业: { ...card, title: '隔离行业文本' } },
    briefBullets: { 政策: '虚构要点', 同业: '', 行业: '隔离行业要点' }
  };
  const approvals = ['policy-one', 'policy-two', 'excluded-theme', 'demoted', 'rejected', 'ambiguous', 'hidden'];
  const review = { schema: 1, date, sources, intel: Object.fromEntries(approvals.map(id =>
    [id, { decision: 'APPROVED_PRIVATE' }])),
  cards: { 政策: { decision: 'APPROVED_PRIVATE' }, 行业: { decision: 'APPROVED_PRIVATE' } } };
  return { intel, brief, review, sources, date };
}

module.exports = { fixture };
