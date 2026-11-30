'use strict';

const api = require('../../utils/api');
const config = require('../../utils/config');
const util = require('../../utils/util');

Page({
  data: {
    statusBarHeight: 20, barHeight: 44, cat: '', list: [], sourceError: '',
    showDetail: false, detailAnimClass: '', detailItem: null, detailParts: [], detailAiParts: []
  },

  onLoad({ cat } = {}) {
    const { statusBarHeight, capsuleBottom } = util.metrics();
    this.setData({ statusBarHeight, barHeight: capsuleBottom - statusBarHeight });
    if (!config.categories.includes(cat)) {
      this.setData({ sourceError: '此分类没有本地来源样例' });
      return;
    }
    this.setData({ cat, list: api.briefSources(cat).map(util.card) });
  },

  onBack() { api.back(); },
  onIntelTap(event) {
    const id = event.currentTarget.dataset.id;
    if (!this.data.list.some(item => item._id === id)) return;
    this.setData(util.detail(api.intelDetail(id)));
    this.setData({ list: api.briefSources(this.data.cat).map(util.card) });
  },
  closeDetail() { this.setData({ showDetail: false, detailItem: null, detailParts: [], detailAiParts: [] }); },
  preventTouchMove() {}
});
