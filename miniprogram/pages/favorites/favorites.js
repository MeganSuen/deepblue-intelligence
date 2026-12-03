'use strict';

const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    capsuleBottom: 64, operator: false, searchText: '', favList: [],
    emptyImage: util.legacyImage(api.historical, 'dolphin-hello.png'),
    showDetail: false, detailItem: null, detailAnimClass: '', detailParts: [], detailAiParts: []
  },

  onLoad() { this.setData({ capsuleBottom: util.metrics().capsuleBottom }); },
  onShow() { this.setData({ operator: api.operatorMode() }); this.refresh(); },
  refresh() {
    const { detailItem, searchText } = this.data;
    if (detailItem && !api.isFavorite(detailItem._id)) this.closeDetail();
    this.setData({ favList: api.listFavorites(searchText).map(util.card) });
  },
  onSearchInput(event) { this.setData({ searchText: event.detail.value.slice(0, 100) }); this.refresh(); },
  onSearchConfirm() { this.refresh(); },
  onIntelTap(event) {
    const { id } = event.currentTarget.dataset;
    if (api.isFavorite(id)) util.action(() => {
      this.setData(util.detail(api.intelDetail(id)));
      this.refresh();
    });
  },
  onCopyIntel: util.copyIntel,
  onFavoriteTap(event) {
    const { id } = event.currentTarget.dataset;
    if (api.isFavorite(id)) util.action(() => { api.toggleFavorite(id); this.refresh(); });
  },
  onReviewIntel() {
    if (this.data.detailItem) util.action(() => api.navigate('review', this.data.detailItem._id));
  },
  closeDetail() { this.setData({ showDetail: false, detailItem: null, detailParts: [], detailAiParts: [] }); },
  preventTouchMove() {},
  onBack() { api.back(); }
});
