'use strict';

const api = require('../../utils/api');
const config = require('../../utils/config');
const util = require('../../utils/util');

Page({
  data: {
    cloudMessage: api.mobileDataMessage(),
    historical: api.historical, statusBarHeight: 20, barHeight: 44, vm: null, role: config.roles[0], roles: config.roles, roleIndex: 0,
    dates: api.briefDates, dateIndex: api.briefDates.indexOf(api.date), operational: false, pendingRecomputes: [],
    showDetail: false, detailAnimClass: '', dpTitle: '', dpParts: [], dpAiParts: [], dpRoleNote: ''
  },

  onLoad() {
    const { statusBarHeight, capsuleBottom } = util.metrics();
    this.setData({ statusBarHeight, barHeight: capsuleBottom - statusBarHeight });
    this.showDate(api.briefDate());
    this.syncRole();
  },

  showDate(date) {
    this.brief = api.brief(date);
    const sources = Object.fromEntries(config.categories.map(category => [category, api.briefSources(category, date)]));
    const operational = api.isOperationalBrief(date);
    const pendingRecomputes = operational && api.operatorMode() && api.canManageBrief(date) ?
      [...new Set([...(this.brief.reviewWithheld || []), ...(this.brief.unavailable || [])])] : [];
    this.setData({ dateIndex: this.data.dates.indexOf(date), vm: util.briefView(this.brief, sources, api.historical),
      operational, pendingRecomputes });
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
    if (this.detailCategory) this.showCard(this.detailCategory);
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
    this.detailCategory = category;
    const role = this.data.role;
    this.setData({ showDetail: true, detailAnimClass: 'dp-slide-in',
      dpTitle: card.title, dpParts: util.parts(card.detail), dpAiParts: util.parts(card.aiAnalysis[role]),
      dpRoleNote: role + ' · AI 分析' });
  },
  closeDetail() {
    this.detailCategory = null;
    this.setData({ showDetail: false, dpTitle: '', dpParts: [], dpAiParts: [], dpRoleNote: '' });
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
