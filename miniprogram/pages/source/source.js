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
    historical: api.historical, operator: false, statusBarHeight: 20, barHeight: 44, cat: '', sourceDate: '', list: [], sourceError: '',
    showDetail: false, detailAnimClass: '', detailItem: null, detailParts: [], detailAiParts: []
  },

  onLoad(options) {
    const { statusBarHeight, capsuleBottom } = util.metrics();
    this.setData({ statusBarHeight, barHeight: capsuleBottom - statusBarHeight });
    const cat = sourceCategory(options?.cat);
    if (cat === null) {
      this.setData({ sourceError: '未找到此分类的来源' });
      return;
    }
    const sourceDate = api.historical ? options?.date : api.date;
    if (!api.briefDates.includes(sourceDate)) {
      this.setData({ sourceError: '未找到此日期的简报' });
      return;
    }
    this.setData({ cat, sourceDate });
    this.refreshSources();
  },

  onShow() { this.setData({ operator: api.operatorMode() }); this.refreshSources(); },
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
  onCopyIntel: util.copyIntel,
  onFavoriteTap(event) {
    util.action(() => {
      this.refreshSources();
      const id = event.currentTarget.dataset.id;
      if (this.data.list.some(item => item._id === id)) api.toggleFavorite(id);
      this.refreshSources();
    });
  },
  onIntelTap(event) {
    const id = event.currentTarget.dataset.id;
    this.refreshSources();
    if (!this.data.list.some(item => item._id === id)) return;
    this.setData(util.detail(api.intelDetail(id)));
    this.refreshSources();
  },
  closeDetail() { this.setData({ showDetail: false, detailItem: null, detailParts: [], detailAiParts: [] }); },
  preventTouchMove() {}
});
