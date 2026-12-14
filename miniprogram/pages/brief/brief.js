'use strict';

const api = require('../../utils/api');
const config = require('../../utils/config');
const util = require('../../utils/util');

const genericTopics = new Set([...config.categories, '其他', '其它', '其他行业', '未分类', '未知', '综合', '通用', '全部', '无', '-', 'n/a']);

function featuredTopics(card, sources) {
  const briefText = (card.title + '\n' + card.summary).normalize('NFKC').toLowerCase();
  const topics = new Map();
  for (const source of sources) {
    const seen = new Set();
    for (const value of source.industries || []) {
      if (typeof value !== 'string') continue;
      const label = value.trim();
      const key = label.normalize('NFKC').toLowerCase();
      if (!key || genericTopics.has(key) || seen.has(key)) continue;
      seen.add(key);
      const existing = topics.get(key);
      if (existing) existing.count++;
      else topics.set(key, { label, count: 1, inBrief: briefText.includes(key) });
    }
  }
  return [...topics.values()]
    .filter(topic => topic.inBrief || topic.count > 1)
    .sort((a, b) => Number(b.inBrief) - Number(a.inBrief) || b.count - a.count)
    .slice(0, 3)
    .map(topic => topic.label);
}

Page({
  data: {
    industryDisplayNames: util.industryDisplayNames,
    cloudMessage: api.mobileDataMessage(),
    historical: api.historical, statusBarHeight: 20, barHeight: 44, vm: null, role: config.roles[0], roles: config.roles, roleIndex: 0,
    dates: api.briefDates, dateIndex: api.briefDates.indexOf(api.date), operational: false, pendingRecomputes: [],
    showDetail: false, detailAnimClass: '', detailCategory: '', dpTitle: '', dpParts: [], dpAiParts: [], dpRoleNote: ''
  },

  onLoad() {
    const { statusBarHeight, capsuleBottom } = util.metrics();
    this.setData({ statusBarHeight, barHeight: capsuleBottom - statusBarHeight,
      headerPhoto: util.legacyImage(api.historical, 'bg-1.jpg') });
    this.showDate(api.briefDate());
    this.syncRole();
  },

  showDate(date) {
    this.brief = api.brief(date);
    const sources = Object.fromEntries(config.categories.map(category => [category, api.briefSources(category, date)]));
    const operational = api.isOperationalBrief(date);
    const pendingRecomputes = operational && api.operatorMode() && api.canManageBrief(date) ?
      [...new Set([...(this.brief.reviewWithheld || []), ...(this.brief.unavailable || [])])] : [];
    const vm = util.briefView(this.brief, sources, api.historical);
    vm.cards = vm.cards.map(card => ({ ...card, topics: featuredTopics(card, sources[card.cat]) }));
    this.setData({ dateIndex: this.data.dates.indexOf(date), vm, operational, pendingRecomputes });
  },

  onDateChange(event) {
    const index = Number(event.detail.value);
    const date = this.data.dates[index];
    if ((!api.historical && !api.isolatedBrief()) || !date || date === this.brief.date) return;
    this.closeDetail();
    util.action(() => api.selectBriefDate(date), () => this.showDate(date));
  },

  onShow() {
    this.setData({ cloudMessage: api.mobileDataMessage(), dates: api.briefDates, isolatedBrief: api.isolatedBrief() });
    this.showDate(api.briefDate());
    this.syncRole();
  },

  syncRole() {
    const role = api.settings().role;
    this.setData({ role, roleIndex: config.roles.indexOf(role) });
    if (this.data.detailCategory) this.showCard(this.data.detailCategory);
  },

  onRoleChange(event) {
    const role = config.roles[Number(event.detail.value)];
    if (!role) return;
    util.action(() => api.saveSettings({ role }), () => this.syncRole());
  },

  onBack() { api.back(); },
  onSynthTap(event) { this.showCard(event.currentTarget.dataset.cat); },
  showCard(category) {
    if (!this.brief || !config.categories.includes(category)) return;
    const card = api.brief(this.brief.date).synthCards[category];
    if (!card) { this.closeDetail(); return; }
    const role = this.data.role;
    this.setData({ showDetail: true, detailAnimClass: 'detail-slide-in', detailCategory: category,
      dpTitle: card.title, dpParts: util.detailMarkdown(card.detail || ''), dpAiParts: util.detailMarkdown(card.aiAnalysis[role] || ''),
      dpRoleNote: role + ' · AI 分析' });
  },
  closeDetail() {
    this.setData({ showDetail: false, detailCategory: '', dpTitle: '', dpParts: [], dpAiParts: [], dpRoleNote: '' });
  },
  preventTouchMove() {},
  onRecompute(event) {
    const category = event.currentTarget.dataset.cat;
    const { date } = this.brief;
    if (!this.data.pendingRecomputes.includes(category)) return;
    wx.showModal({ title: '重算本类简报', content: '按当前有效候补重算本类综合卡和简报要点。', success: ({ confirm }) => {
      if (confirm) util.action(() => api.briefRecompute({ date, category }), () => {
        this.showDate(date);
        util.toast('已重算');
      });
    } });
  },
  onOpenSource(event) {
    util.action(() => api.navigate('source', event.currentTarget.dataset.cat,
      api.historical || api.isolatedBrief() ? this.brief.date : undefined));
  }
});
