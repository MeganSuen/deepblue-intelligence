'use strict';

const api = require('../../utils/api');
const config = require('../../utils/config');
const util = require('../../utils/util');

function sourceCategory(value) {
  if (typeof value !== 'string') return null;
  try {
    const category = decodeURIComponent(value);
    return config.categories.includes(category) ? category : null;
  } catch {
    return null;
  }
}

Page({
  data: {
    historical: api.historical, operator: false, briefOperator: false, statusBarHeight: 20, barHeight: 44, cat: '', sourceDate: '', list: [], sourceError: '',
    showDetail: false, detailAnimClass: '', detailItem: null, detailParts: [], detailAiParts: []
  },

  onLoad(options) {
    const { statusBarHeight, capsuleBottom } = util.metrics();
    this.setData({ statusBarHeight, barHeight: capsuleBottom - statusBarHeight,
      headerPhoto: util.legacyImage(api.historical, 'bg-1.jpg') });
    const cat = sourceCategory(options?.cat);
    if (cat === null) {
      this.setData({ sourceError: '未找到此分类的来源' });
      return;
    }
    const sourceDate = api.historical || api.isolatedBrief() ? options?.date : api.date;
    if (!api.briefDates.includes(sourceDate)) {
      this.setData({ sourceError: '未找到此日期的简报' });
      return;
    }
    this.setData({ cat, sourceDate });
    this.refreshSources();
  },

  onShow() {
    const operator = api.operatorMode();
    this.setData({ operator, briefOperator: operator && api.canManageBrief(this.data.sourceDate) });
    util.syncAgent(this);
    this.refreshSources();
  },
  onDetailAsk: util.askIntel,
  onLinkedLeadTap: util.openIntelLead,
  refreshSources() {
    const { cat, sourceDate, detailItem } = this.data;
    if (!cat || !sourceDate) return;
    const list = api.briefSources(cat, sourceDate).map(util.card);
    const withheld = api.brief(sourceDate).reviewWithheld?.includes(cat);
    if (detailItem && !list.some(item => item._id === detailItem._id)) this.closeDetail();
    this.setData({ list, sourceError: withheld ? '此分类因人工复核暂停展示' :
      api.historical && !list.length ? '暂无可查看的来源' : '' });
    util.syncDetailFavorite(this);
  },
  onBack() { api.back(); },
  onReviewIntel() {
    if (this.data.detailItem) util.action(() => api.navigate('review', this.data.detailItem._id));
  },
  onDemoteBrief(event) {
    const id = event.currentTarget.dataset.id;
    const { cat, sourceDate, briefOperator } = this.data;
    if (!briefOperator || !this.data.list.some(item => item._id === id)) return;
    wx.showModal({
      title: '仅从简报降级',
      content: '情报仍在情报页，简报将按候补顺序递补。',
      success: ({ confirm }) => {
        if (!confirm) return;
        util.action(() => api.briefDemote({ date: sourceDate, category: cat, id }), () => {
          this.refreshSources();
          util.toast('已降级');
        });
      }
    });
  },
  onCopyIntel: util.copyIntel,
  onFavoriteTap(event) {
    util.action(() => {
      this.refreshSources();
      const id = event.currentTarget.dataset.id;
      if (this.data.list.some(item => item._id === id)) return api.toggleFavorite(id);
    }, () => this.refreshSources());
  },
  onIntelTap(event) {
    const id = event.currentTarget.dataset.id;
    this.refreshSources();
    if (!this.data.list.some(item => item._id === id)) return;
    util.action(() => api.intelDetail(id), item => {
      this.setData(util.detail(item));
      this.refreshSources();
    });
  },
  closeDetail() { this.setData({ showDetail: false, detailItem: null, detailParts: [], detailAiParts: [] }); },
  preventTouchMove() {}
});
