'use strict';

const api = require('../../utils/api');
const config = require('../../utils/config');
const util = require('../../utils/util');

const pageSize = 6;
const themes = api.industryTags;

Page({
  data: {
    historical: api.historical, title: config.title, todayDate: api.date, capsuleBottom: 64, headerHeight: 112, scrollHeight: 480,
    brandLogo: util.legacyImage(api.historical, 'dolphin-smile.png'),
    emptyImage: util.legacyImage(api.historical, 'dolphin-hello.png'), operator: false,
    cities: config.cities, roles: config.roles, currentCity: '全国', currentRole: config.roles[0],
    categories: ['全部', ...config.categories, '只看重要'], activeCategory: '全部',
    themeIndustries: themes, activeTheme: '', hotspots: [], activeHotspot: '', activeHotspotLabel: '', showThemeMenu: false, themeMenuTop: 112, searchText: '', intelList: [],
    currentPage: 1, totalPages: 1, jumpPage: '', filterFixed: false, isCollapsed: false,
    refreshing: false, briefVM: null, showDetail: false, detailItem: null, detailAnimClass: '',
    detailParts: [], detailAiParts: [], showCityPicker: false, showRolePicker: false
  },

  onLoad() {
    const { capsuleBottom, headerHeight, windowHeight } = util.metrics();
    this.setData({ capsuleBottom, headerHeight, scrollHeight: Math.max(0, windowHeight - headerHeight) });
    this.syncPreferences();
  },

  onShow() {
    this.syncPreferences();
    const date = api.briefDate();
    this.setData({ operator: api.operatorMode(), todayDate: date, briefVM: util.briefView(api.brief(date), {}, api.historical) });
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
      currentRole: prefs.role, hotspots: api.industryThemes(),
      themeIndustries: [...prefs.industries.filter(name => themes.includes(name)), ...themes.filter(name => !prefs.industries.includes(name))] });
    this.loadList(page);
  },

  onReady() { this.measureSticky(); },
  onResize() { this.measureSticky(); },

  measureSticky() {
    const query = wx.createSelectorQuery().in(this);
    query.select('.page-header').boundingClientRect();
    query.select('.top-zone').boundingClientRect();
    query.exec(results => {
      const [header, top] = results || [];
      if (!header || !top || header.bottom <= 0 || top.height <= 0) return;
      this.topZoneHeight = top.height;
      this.setData({ headerHeight: header.bottom,
        scrollHeight: Math.max(0, wx.getWindowInfo().windowHeight - header.bottom),
        filterFixed: (this.lastScroll || 0) >= top.height });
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
    const rows = api.listIntel({ category: this.data.activeCategory, search: this.data.searchText, industry: this.data.activeTheme, theme: this.data.activeHotspot });
    const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
    const currentPage = Math.max(1, Math.min(requestedPage, totalPages));
    this.setData({ currentPage, totalPages, jumpPage: '', refreshing: false,
      intelList: rows.slice((currentPage - 1) * pageSize, currentPage * pageSize).map(util.card) });
  },

  onRefresh() { this.loadList(this.data.currentPage); },
  onSearchInput(event) {
    this.setData({ searchText: event.detail.value.slice(0, 100) });
    this.loadList(1);
  },
  onSearchConfirm() { this.loadList(1); },
  onCategoryTap(event) {
    const category = event.currentTarget.dataset.cat;
    if (!this.data.categories.includes(category)) return;
    this.setData({ activeCategory: category, activeTheme: '', activeHotspot: '', activeHotspotLabel: '' });
    this.loadList(1);
  },
  onThemeTap(event) {
    const theme = event.currentTarget.dataset.theme;
    if (!themes.includes(theme)) return;
    this.setData({ activeCategory: '全部', activeHotspot: '', activeHotspotLabel: '', activeTheme: this.data.activeTheme === theme ? '' : theme });
    this.loadList(1);
  },
  toggleHotspotMenu(event) {
    const y = event.detail?.y;
    this.setData({ showThemeMenu: !this.data.showThemeMenu,
      themeMenuTop: Number.isFinite(y) && y > 0 ? Math.min(y + 12, this.data.headerHeight + this.data.scrollHeight - 120) : this.data.headerHeight });
  },
  closeHotspotMenu() { this.setData({ showThemeMenu: false }); },
  onHotspotTap(event) {
    const industry = event.currentTarget.dataset.industry;
    const theme = this.data.hotspots.find(item => item.industry === industry);
    if (!theme) return;
    const active = this.data.activeHotspot !== industry;
    this.setData({ activeCategory: '全部', activeTheme: '', showThemeMenu: false,
      activeHotspot: active ? industry : '', activeHotspotLabel: active ? theme.label : '' });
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
  onReviewIntel() {
    if (this.data.detailItem) util.action(() => api.navigate('review', this.data.detailItem._id));
  },
  onCopyIntel: util.copyIntel,
  onFavoriteTap(event) {
    util.action(() => {
      api.toggleFavorite(event.currentTarget.dataset.id);
      util.syncDetailFavorite(this);
      this.loadList(this.data.currentPage);
    });
  },
  onIntelTap(event) { this.openIntel(event.currentTarget.dataset.id); },
  openIntel(id) {
    util.action(() => {
      this.setData(util.detail(api.intelDetail(id)));
      this.loadList(this.data.currentPage);
    });
  },
  closeDetail() { this.setData({ showDetail: false, detailItem: null, detailParts: [], detailAiParts: [] }); },
  preventTouchMove() {},
  stopPropagation() {},

  onCityTap() { this.setData({ showCityPicker: true }); },
  closeCityPicker() { this.setData({ showCityPicker: false }); },
  onCitySelect(event) {
    util.action(() => {
      api.saveSettings({ city: event.currentTarget.dataset.city });
      this.setData({ showCityPicker: false });
      this.syncPreferences();
    });
  },
  onRoleTap() { this.setData({ showRolePicker: true }); },
  closeRolePicker() { this.setData({ showRolePicker: false }); },
  onRoleSelect(event) {
    util.action(() => {
      api.saveSettings({ role: event.currentTarget.dataset.role });
      this.setData({ showRolePicker: false });
      this.syncPreferences();
    });
  }
});
