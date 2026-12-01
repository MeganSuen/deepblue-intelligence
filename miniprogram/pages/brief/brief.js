'use strict';

const api = require('../../utils/api');
const config = require('../../utils/config');
const util = require('../../utils/util');

Page({
  data: {
    historical: api.historical, statusBarHeight: 20, barHeight: 44, vm: null, role: config.roles[0], roles: config.roles, roleIndex: 0,
    dates: api.briefDates, dateIndex: api.briefDates.indexOf(api.date),
    showDetail: false, detailAnimClass: '', dpTitle: '', dpParts: [], dpAiParts: [], dpRoleNote: ''
  },

  onLoad() {
    const { statusBarHeight, capsuleBottom } = util.metrics();
    this.setData({ statusBarHeight, barHeight: capsuleBottom - statusBarHeight });
    this.showDate(api.date);
    this.syncRole();
  },

  showDate(date) {
    this.brief = api.brief(date);
    const sources = Object.fromEntries(config.categories.map(category => [category, api.briefSources(category, date)]));
    this.setData({ dateIndex: this.data.dates.indexOf(date), vm: util.briefView(this.brief, sources, api.historical) });
  },

  onDateChange(event) {
    const index = Number(event.detail.value);
    const date = this.data.dates[index];
    if (!api.historical || !date || date === this.brief.date) return;
    this.closeDetail();
    this.showDate(date);
  },

  onShow() {
    this.showDate(this.brief?.date || api.date);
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
    api.saveSettings({ role });
    this.syncRole();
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
      dpRoleNote: role + (api.historical ? ' · 历史 AI 分析' : ' · 合成样例视角') });
  },
  closeDetail() {
    this.detailCategory = null;
    this.setData({ showDetail: false, dpTitle: '', dpParts: [], dpAiParts: [], dpRoleNote: '' });
  },
  preventTouchMove() {},
  onOpenSource(event) {
    util.action(() => api.navigate('source', event.currentTarget.dataset.cat, api.historical ? this.brief.date : undefined));
  }
});
