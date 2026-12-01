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
    historical: api.historical, statusBarHeight: 20, barHeight: 44, cat: '', sourceDate: '', list: [], sourceError: '',
    showDetail: false, detailAnimClass: '', detailItem: null, detailParts: [], detailAiParts: []
  },

  onLoad(options) {
    const { statusBarHeight, capsuleBottom } = util.metrics();
    this.setData({ statusBarHeight, barHeight: capsuleBottom - statusBarHeight });
    const cat = sourceCategory(options?.cat);
    if (cat === null) {
      this.setData({ sourceError: '此分类没有本地来源样例' });
      return;
    }
    const sourceDate = api.historical ? options?.date : api.date;
    if (!api.briefDates.includes(sourceDate)) {
      this.setData({ sourceError: '没有此日期的本地历史简报' });
      return;
    }
    const list = api.briefSources(cat, sourceDate).map(util.card);
    this.setData({ cat, sourceDate, list, sourceError: api.historical && !list.length ? '此分类历史来源暂不可展示' : '' });
  },

  onBack() { api.back(); },
  onIntelTap(event) {
    const id = event.currentTarget.dataset.id;
    if (!this.data.list.some(item => item._id === id)) return;
    this.setData(util.detail(api.intelDetail(id)));
    this.setData({ list: api.briefSources(this.data.cat, this.data.sourceDate).map(util.card) });
  },
  closeDetail() { this.setData({ showDetail: false, detailItem: null, detailParts: [], detailAiParts: [] }); },
  preventTouchMove() {}
});
