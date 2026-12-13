'use strict';

const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: {
    statusBarHeight: 20, barHeight: 44, historical: api.historical, operator: false,
    reading: false, searchText: '', favList: [], listStatus: '读取中…',
    emptyImage: util.legacyImage(api.historical, 'dolphin-hello.png'),
    showDetail: false, detailItem: null, detailAnimClass: '', detailParts: [], detailAiParts: []
  },

  onLoad(options) {
    const { statusBarHeight, capsuleBottom } = util.metrics();
    this.setData({ statusBarHeight, barHeight: capsuleBottom - statusBarHeight, reading: options?.mode === 'reading',
      headerPhoto: util.legacyImage(api.historical, 'bg-1.jpg') });
  },
  onShow() { return this.onMobileRefresh(); },
  onMobileRefresh() {
    this.setData({ operator: api.operatorMode() });
    util.syncAgent(this);
    return this.refresh();
  },
  onHide() {
    this.listRequest = (this.listRequest || 0) + 1;
    this.detailRequest = (this.detailRequest || 0) + 1;
  },
  onDetailAsk: util.askIntel,
  onLinkedLeadTap: util.openIntelLead,
  refresh() {
    const { detailItem, searchText, reading } = this.data;
    const scope = api.profileScope();
    const message = api.mobileDataMessage();
    const request = this.listRequest = (this.listRequest || 0) + 1;
    if (scope !== this.listScope || message) {
      this.closeDetail();
      this.setData({ favList: [] });
    }
    this.listScope = scope;
    if (message || scope === null) {
      this.setData({ listStatus: message || '暂不可用' });
      return;
    }
    if (detailItem && (!api.intelAvailable(detailItem._id) || (!reading && !api.isFavorite(detailItem._id)))) {
      this.closeDetail();
    }
    const finish = rows => {
      if (request !== this.listRequest || scope !== api.profileScope()) return;
      if (!Array.isArray(rows) || api.mobileDataMessage()) {
        this.closeDetail();
        this.setData({ favList: [], listStatus: api.mobileDataMessage() || '暂不可用' });
        return;
      }
      this.setData({ favList: rows.map(util.card), listStatus: '' });
      util.syncDetailFavorite(this);
    };
    try {
      const rows = reading ? api.listReading(searchText) : api.listFavorites(searchText);
      if (!rows?.then) return finish(rows);
      this.setData({ listStatus: '读取中…' });
      return rows.then(finish, () => finish(null));
    } catch {
      finish(null);
    }
  },
  onSearchInput(event) { this.setData({ searchText: event.detail.value.slice(0, 100) }); this.refresh(); },
  onSearchConfirm() { this.refresh(); },
  hasListedIntel(id) {
    return this.listScope === api.profileScope() && !api.mobileDataMessage() && api.intelAvailable(id) &&
      (this.data.detailItem?._id === id ||
        (!this.data.listStatus && this.data.favList.some(item => item._id === id)));
  },
  onIntelTap(event) {
    const { id } = event.currentTarget.dataset;
    if (!this.hasListedIntel(id)) return;
    const request = this.detailRequest = (this.detailRequest || 0) + 1;
    const scope = this.listScope;
    return util.action(() => api.intelDetail(id), item => {
      if (request !== this.detailRequest || scope !== api.profileScope() || !this.hasListedIntel(id)) return;
      this.setData(util.detail(item));
      return this.refresh();
    });
  },
  onCopyIntel: util.copyIntel,
  onFavoriteTap(event) {
    const { id } = event.currentTarget.dataset;
    if (this.hasListedIntel(id) && (this.data.reading || api.isFavorite(id))) {
      return util.action(() => api.toggleFavorite(id), () => this.refresh());
    }
  },
  onReviewIntel() {
    if (this.data.detailItem) util.action(() => api.navigate('review', this.data.detailItem._id));
  },
  closeDetail() {
    this.detailRequest = (this.detailRequest || 0) + 1;
    this.setData({ showDetail: false, detailItem: null, detailParts: [], detailAiParts: [] });
  },
  preventTouchMove() {},
  onBack() { api.back(); }
});
