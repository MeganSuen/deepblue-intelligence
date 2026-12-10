'use strict';

const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    capsuleBottom: 64, historical: api.historical, operator: false, searchText: '', favList: [],
    emptyImage: util.legacyImage(api.historical, 'dolphin-hello.png'),
    showDetail: false, detailItem: null, detailAnimClass: '', detailParts: [], detailAiParts: []
  },

  onLoad() { this.setData({ capsuleBottom: util.metrics().capsuleBottom }); },
  onShow() { this.setData({ operator: api.operatorMode() }); util.syncAgent(this); this.refresh(); },
  onDetailAsk: util.askIntel,
  onLinkedLeadTap: util.openIntelLead,
  refresh() {
    const { detailItem, searchText } = this.data;
    if (detailItem && !api.isFavorite(detailItem._id)) this.closeDetail();
    const request = this.favoriteRequest = (this.favoriteRequest || 0) + 1;
    return util.action(() => api.listFavorites(searchText), rows => {
      if (request === this.favoriteRequest) this.setData({ favList: rows.map(util.card) });
    });
  },
  onSearchInput(event) { this.setData({ searchText: event.detail.value.slice(0, 100) }); this.refresh(); },
  onSearchConfirm() { this.refresh(); },
  onIntelTap(event) {
    const { id } = event.currentTarget.dataset;
    if (api.isFavorite(id)) util.action(() => api.intelDetail(id), item => {
      this.setData(util.detail(item));
      this.refresh();
    });
  },
  onCopyIntel: util.copyIntel,
  onFavoriteTap(event) {
    const { id } = event.currentTarget.dataset;
    if (api.isFavorite(id)) util.action(() => api.toggleFavorite(id), () => this.refresh());
  },
  onReviewIntel() {
    if (this.data.detailItem) util.action(() => api.navigate('review', this.data.detailItem._id));
  },
  closeDetail() { this.setData({ showDetail: false, detailItem: null, detailParts: [], detailAiParts: [] }); },
  preventTouchMove() {},
  onBack() { api.back(); }
});
