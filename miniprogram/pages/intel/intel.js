'use strict';

const { cityBadge } = require('../../utils/intel-geography');
const api = require('../../utils/api');
const config = require('../../utils/config');
const util = require('../../utils/util');

const categories = [
  { key: '全部', label: '最新' },
  { key: '只看重要', label: '要闻' },
  ...config.categories.map(key => ({ key, label: key }))
];

Page({
  data: {
    industryDisplayNames: util.industryDisplayNames,
    cloudMessage: api.mobileDataMessage(),
    historical: api.historical, title: config.title, todayDate: api.date, capsuleBottom: 64, headerHeight: 112, scrollHeight: 480,
    brandLogo: util.legacyImage(api.historical, 'dolphin-smile.png'),
    emptyImage: util.legacyImage(api.historical, 'dolphin-hello.png'), operator: false,
    homeBriefBackground: util.legacyImage(api.historical, 'bg-1.jpg'),
    cities: config.cities, roles: config.roles, currentCity: '全国', currentRole: config.roles[0],
    categories, activeCategory: '全部', hasUnreadIntel: false,
    hotspots: [], activeHotspot: '', showThemeMenu: false, themeMenuTop: 112, searchText: '', intelList: [],
    currentPage: 1, totalPages: 1, jumpPage: '', filterFixed: false, isCollapsed: false,
    refreshing: false, listLoading: false, listError: '', briefVM: null, showDetail: false, detailItem: null, detailAnimClass: '',
    detailParts: [], detailAiParts: [], showCityPicker: false, showRolePicker: false
  },

  onLoad() {
    const { capsuleBottom, headerHeight, windowHeight } = util.metrics();
    this.setData({ capsuleBottom, headerHeight, scrollHeight: Math.max(0, windowHeight - headerHeight) });
    if (!api.mobileEnabled) this.syncPreferences();
  },

  onShow() {
    const cloudMessage = api.mobileDataMessage();
    this.setData({ cloudMessage });
    if (cloudMessage) return;
    this.syncPreferences();
    const date = api.briefDate();
    this.setData({ operator: api.operatorMode(), todayDate: date, briefVM: util.briefView(api.brief(date), {}, api.historical) },
      () => this.measureSticky());
    if (this.data.detailItem && !api.intelAvailable(this.data.detailItem._id)) this.closeDetail();
    util.syncDetailFavorite(this);
    const pending = api.consumeIntelSelection();
    if (pending) this.openIntel(pending);
  },

  syncPreferences() {
    const prefs = api.settings();
    const preferenceKey = JSON.stringify([prefs.city, prefs.district, [...prefs.parks].sort(), prefs.role, [...prefs.industries].sort()]);
    const page = this.preferenceKey === preferenceKey ? this.data.currentPage : 1;
    this.preferenceKey = preferenceKey;
    this.setData({ currentCity: prefs.city, cities: api.regionChoices().cities,
      currentRole: prefs.role, hotspots: api.industryThemes() });
    this.loadList(page);
  },

  onReady() { this.measureSticky(); },
  onResize() {
    const { capsuleBottom } = util.metrics();
    this.setData({ capsuleBottom }, () => this.measureSticky());
  },
  onUnload() {
    this.listRequest = (this.listRequest || 0) + 1;
    if (this.searchTimer) clearTimeout(this.searchTimer);
  },

  measureSticky() {
    const query = wx.createSelectorQuery().in(this);
    query.select('.page-header').boundingClientRect();
    query.select('.top-zone').boundingClientRect();
    query.exec(results => {
      const [header, top] = results || [];
      if (!header || header.bottom <= 0) return;
      this.topZoneHeight = top?.height || 0;
      this.setData({ headerHeight: header.bottom,
        scrollHeight: Math.max(0, wx.getWindowInfo().windowHeight - header.bottom),
        filterFixed: this.topZoneHeight > 0 && (this.lastScroll || 0) >= this.topZoneHeight });
    });
  },

  onMainScroll(event) {
    this.lastScroll = event.detail.scrollTop;
    const fixed = this.topZoneHeight > 0 && this.lastScroll >= this.topZoneHeight;
    if (fixed !== this.data.filterFixed) this.setData({ filterFixed: fixed });
  },

  toggleCollapse() {
    this.setData({ isCollapsed: !this.data.isCollapsed }, () => this.measureSticky());
  },

  loadList(requestedPage) {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    const request = this.listRequest = (this.listRequest || 0) + 1;
    const { activeCategory, searchText, activeHotspot } = this.data;
    const render = ({ rows, currentPage, totalPages, hasUnreadIntel }) => {
      if (request !== this.listRequest) return;
      const reset = currentPage !== this.data.currentPage;
      const linkedIds = new Set(api.pendingLeadIntelIds());
      this.setData({ currentPage, totalPages, jumpPage: '', refreshing: false, listLoading: false, listError: '',
        hasUnreadIntel,
        intelList: rows.map(item => ({ ...util.card(item), cityBadge: cityBadge(item, this.data.currentCity), hasLinkedLead: linkedIds.has(item._id) })) },
      reset ? () => this.resetListScroll() : undefined);
    };
    const failed = () => {
      if (request === this.listRequest) this.setData({ listLoading: false, refreshing: false, listError: '情报加载失败，请下拉重试。' });
    };
    const page = api.intelPage({ page: Math.max(1, requestedPage), category: activeCategory, search: searchText, theme: activeHotspot });
    if (!page?.then) return render(page);
    this.setData({ listLoading: true, listError: '' });
    return page.then(render, failed);
  },

  resetListScroll() {
    const top = this.data.filterFixed ? (this.topZoneHeight || 0) + 2 : 0;
    const query = wx.createSelectorQuery().in(this);
    const scroll = query.select('.main-scroll');
    if (typeof scroll.node !== 'function') return;
    scroll.node(result => result?.node?.scrollTo?.({ top, duration: 0 }));
    query.exec();
  },

  onRefresh() {
    if (api.mobileDataMessage()) return getApp().refreshMobile();
    this.loadList(this.data.currentPage);
  },
  onSearchInput(event) {
    this.setData({ searchText: event.detail.value.slice(0, 100) });
    if (!api.mobileEnabled) return this.loadList(1);
    clearTimeout(this.searchTimer);
    this.listRequest = (this.listRequest || 0) + 1;
    this.searchTimer = setTimeout(() => this.loadList(1), 180);
  },
  onSearchConfirm() { this.loadList(1); },
  onCategoryTap(event) {
    const category = event.currentTarget.dataset.cat;
    if (!categories.some(tab => tab.key === category)) return;
    this.setData({ activeCategory: category, activeHotspot: '', showThemeMenu: false });
    this.loadList(1);
  },
  onDemoteTheme(event) {
    const { id } = event.currentTarget.dataset;
    const { activeHotspot: theme, intelList } = this.data;
    if (!api.operatorMode() || !theme || !intelList.some(item => item._id === id)) return;
    wx.showModal({
      title: '移出产业热点',
      content: '情报仍保留在普通分类中。',
      success: ({ confirm }) => {
        if (!confirm) return;
        util.action(() => api.excludeTheme({ id, theme }), () => {
          if (this.data.activeHotspot !== theme) return;
          if (this.data.detailItem?._id === id) this.closeDetail();
          this.loadList(this.data.currentPage);
          util.toast('已移出产业热点');
        });
      }
    });
  },
  toggleHotspotMenu(event) {
    if (!this.data.hotspots.length) return;
    const y = event.detail?.y;
    this.setData({ showThemeMenu: !this.data.showThemeMenu,
      themeMenuTop: Number.isFinite(y) && y > 0 ? Math.min(y + 12, this.data.headerHeight + this.data.scrollHeight - 120) : this.data.headerHeight });
  },
  onHotspotBackdropTap(event) {
    const { x, y } = event.detail || {};
    if (!Number.isFinite(x) || !Number.isFinite(y)) return this.setData({ showThemeMenu: false });
    const controls = this.data.filterFixed ? '.freeze-fixed' : '.main-scroll';
    const query = wx.createSelectorQuery().in(this);
    query.select(controls + ' .ask-capsule').boundingClientRect();
    query.exec(([ask]) => {
      if (!this.data.showThemeMenu) return;
      // 问深蓝仍是有效入口，其余遮罩区域维持点按关闭。
      if (ask && x >= ask.left && x < ask.right && y >= Math.max(ask.top, this.data.headerHeight) && y < ask.bottom) {
        return this.onAgentEntry();
      }
      this.setData({ showThemeMenu: false });
    });
  },
  onHotspotTap(event) {
    const industry = event.currentTarget.dataset.industry;
    if (!this.data.hotspots.some(item => item.industry === industry)) return;
    this.setData({ activeCategory: '全部', activeHotspot: industry, showThemeMenu: false });
    this.loadList(1);
  },
  onPrevPage() { this.loadList(this.data.currentPage - 1); },
  onNextPage() { this.loadList(this.data.currentPage + 1); },
  onPageTap(event) { this.goToPage(event.currentTarget.dataset.p); },
  onPageJumpInput(event) { this.setData({ jumpPage: event.detail.value }); },
  onPageJump() { this.goToPage(this.data.jumpPage); },
  goToPage(value) {
    const page = Number(value);
    if (Number.isInteger(page) && page >= 1 && page <= this.data.totalPages) this.loadList(page);
  },

  onBriefTap() { api.navigate('brief'); },
  onAgentEntry() {
    if (this.data.showThemeMenu) this.setData({ showThemeMenu: false });
    return util.action(() => api.navigate('agent'));
  },
  onDetailAsk: util.askIntel,
  onLinkedLeadTap: util.openIntelLead,
  onReviewIntel() {
    if (this.data.detailItem) util.action(() => api.navigate('review', this.data.detailItem._id));
  },
  onCopyIntel: util.copyIntel,
  onFavoriteTap(event) {
    util.action(() => api.toggleFavorite(event.currentTarget.dataset.id), () => {
      util.syncDetailFavorite(this);
      this.loadList(this.data.currentPage);
    });
  },
  onIntelTap(event) { this.openIntel(event.currentTarget.dataset.id); },
  openIntel(id) {
    util.action(() => api.intelDetail(id), item => {
      this.setData(util.detail(item));
      this.loadList(this.data.currentPage);
    });
  },
  closeDetail() { this.setData({ showDetail: false, detailItem: null, detailParts: [], detailAiParts: [] }); },
  preventTouchMove() {},
  stopPropagation() {},

  onCityTap() { this.setData({ showCityPicker: true }); },
  closeCityPicker() { this.setData({ showCityPicker: false }); },
  onCitySelect(event) {
    util.action(() => api.saveSettings({ city: event.currentTarget.dataset.city }), () => {
      this.setData({ showCityPicker: false });
      this.syncPreferences();
    });
  },
  onRoleTap() { this.setData({ showRolePicker: true }); },
  closeRolePicker() { this.setData({ showRolePicker: false }); },
  onRoleSelect(event) {
    util.action(() => api.saveSettings({ role: event.currentTarget.dataset.role }), () => {
      this.setData({ showRolePicker: false });
      this.syncPreferences();
    });
  }
});
