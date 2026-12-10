'use strict';

const api = require('../../utils/api');
const config = require('../../utils/config');
const util = require('../../utils/util');
let cachedStats;

Page({
  data: {
    cloudMessage: api.mobileDataMessage(),
    operator: false, showOperatorPanel: false, nickname: '', nicknameInput: '', showNicknamePicker: false,
    weekRead: null, favoriteCount: null, quota: null, statsPlaceholder: "读取中…", monitorAvailable: false,
    brandLogo: util.legacyImage(api.historical, 'dolphin-smile.png'),
    starIcon: util.legacyImage(api.historical, 'icon-star.svg'),
    aboutIcon: util.legacyImage(api.historical, 'icon-about.svg'),
    capsuleBottom: 64, headerHeight: 112, cities: config.cities, roles: config.roles,
    industryGroups: config.industryGroups, industryLimit: config.industryPreferenceLimit,
    currentCity: '全国', currentRole: config.roles[0], selectedIndustries: [], draftIndustries: [], draftIndustryMap: {},
    district: '', districts: [], selectedParks: [], draftParks: [], draftParkMap: {}, parkOptions: [],
    priorityIndustries: [], locationPicker: '', showRolePicker: false, showIndustryPicker: false
  },

  onLoad() {
    const { capsuleBottom, headerHeight } = util.metrics();
    this.setData({ capsuleBottom, headerHeight });
    this.sync();
  },
  onShow() { this.sync(); return this.loadStats(); },
  onHide() {
    this.statsRequest = (this.statsRequest || 0) + 1;
    if (this.data.locationPicker || this.data.showIndustryPicker) this.closePicker();
  },
  loadStats() {
    const request = this.statsRequest = (this.statsRequest || 0) + 1;
    const scope = api.profileScope();
    if (!cachedStats || cachedStats.scope !== scope) {
      cachedStats = { scope, weekRead: null, favoriteCount: null, quota: null };
      this.setData({ weekRead: null, favoriteCount: null, quota: null, statsPlaceholder: '读取中…' });
    } else if (this.statsScope !== scope) {
      const { weekRead, favoriteCount, quota } = cachedStats;
      this.setData({ weekRead, favoriteCount, quota });
    }
    this.statsScope = scope;
    if (scope === null || api.mobileDataMessage()) return;
    return Promise.allSettled([api.getStats(), api.getQuota()]).then(([stats, quota]) => {
      if (request !== this.statsRequest || scope !== api.profileScope() || cachedStats.scope !== scope) return;
      if (stats.status === 'fulfilled' && Number.isSafeInteger(stats.value?.readCount) &&
          Number.isSafeInteger(stats.value?.favCount)) {
        cachedStats.weekRead = stats.value.readCount;
        cachedStats.favoriteCount = stats.value.favCount;
      }
      if (quota.status === 'fulfilled' && quota.value) cachedStats.quota = quota.value;
      const { weekRead, favoriteCount, quota: confirmedQuota } = cachedStats;
      this.setData({ weekRead, favoriteCount, quota: confirmedQuota, statsPlaceholder: '暂不可用' });
    });
  },
  sync() {
    const { city, district, parks, role, industries, nickname } = api.settings();
    const { cities, districts, parks: parkOptions } = api.regionChoices();
    const operator = api.operatorMode();
    this.setData({ cloudMessage: api.mobileDataMessage(), showOperatorPanel: api.canOperate() && this.data.showOperatorPanel,
      nickname, operator, monitorAvailable: api.monitorAvailable(), currentCity: city, currentRole: role, selectedIndustries: industries,
      cities, district, districts, selectedParks: parks, parkOptions, priorityIndustries: operator ? api.priorityIndustries() : [] });
  },
  setIndustryDraft(draftIndustries) {
    const draftIndustryMap = {};
    for (const name of draftIndustries) draftIndustryMap[name] = true;
    this.setData({ draftIndustries, draftIndustryMap });
  },

  openReview() { util.action(() => api.navigate('review')); },
  openMonitor() { util.action(() => api.navigate('monitor')); },
  openOperatorPanel() { if (api.canOperate()) this.setData({ showOperatorPanel: true }); },
  closeOperatorPanel() { this.setData({ showOperatorPanel: false }); },
  toggleOperator() {
    api.setOperatorMode(!api.operatorMode());
    this.closeOperatorPanel();
    this.sync();
  },
  openFavorites() {
    const message = api.mobileDataMessage();
    if (message) return util.toast(message);
    api.navigate('favorites');
  },
  openAbout() { api.navigate('about'); },
  openNickname() { this.setData({ showNicknamePicker: true, nicknameInput: this.data.nickname }); },
  onNicknameInput(event) { this.setData({ nicknameInput: event.detail.value }); },
  saveNickname() { this.saveChoice({ nickname: this.data.nicknameInput }); },
  openCity() {
    this.sync();
    this.setData({ locationPicker: 'city' });
  },
  selectCity(event) {
    if (this.data.locationPicker === 'city') this.saveChoice({ city: event.currentTarget.dataset.v });
  },
  openDistrict() {
    this.sync();
    if (this.data.currentCity === '全国') return util.toast('请先选择所在城市');
    if (!this.data.districts.length) return util.toast('当前城市暂无可选区域');
    this.setData({ locationPicker: 'district' });
  },
  selectDistrict(event) {
    const district = event.currentTarget.dataset.v;
    if (this.data.locationPicker === 'district') this.saveChoice({ district: district === this.data.district ? '' : district });
  },
  openPark() {
    this.sync();
    if (this.data.currentCity === '全国') return util.toast('请先选择所在城市');
    if (!this.data.district) return util.toast('请先选择所在区域');
    if (!this.data.parkOptions.length) return util.toast('所在区域暂无可选园区');
    this.setParkDraft(this.data.selectedParks.slice());
    this.setData({ locationPicker: 'park' });
  },
  setParkDraft(draftParks) {
    this.setData({ draftParks, draftParkMap: Object.fromEntries(draftParks.map(name => [name, true])) });
  },
  togglePark(event) {
    const name = event.currentTarget.dataset.v;
    if (this.data.locationPicker !== 'park' || !this.data.parkOptions.includes(name)) return;
    const parks = this.data.draftParks;
    this.setParkDraft(parks.includes(name) ? parks.filter(park => park !== name) : [...parks, name]);
  },
  clearParks() { this.setParkDraft([]); },
  savePark() {
    if (this.data.locationPicker === 'park') this.saveChoice({ parks: this.data.draftParks });
  },
  openRole() { this.setData({ showRolePicker: true }); },
  selectRole(event) { this.saveChoice({ role: event.currentTarget.dataset.v }); },
  openIndustry() {
    this.setIndustryDraft(api.settings().industries);
    this.setData({ showIndustryPicker: true });
  },
  toggleIndustry(event) {
    const value = event.currentTarget.dataset.v;
    if (!config.industries.includes(value)) return;
    const current = this.data.draftIndustries;
    if (current.includes(value)) this.setIndustryDraft(current.filter(name => name !== value));
    else if (current.length < config.industryPreferenceLimit) this.setIndustryDraft([...current, value]);
    else util.toast('最多选择' + config.industryPreferenceLimit + '个行业');
  },
  clearIndustries() { this.setIndustryDraft([]); },
  saveIndustry() { this.saveChoice({ industries: this.data.draftIndustries }); },
  saveChoice(patch) { util.action(() => api.saveSettings(patch), () => this.closePicker()); },
  closePicker() {
    this.setData({ locationPicker: '', showRolePicker: false, showIndustryPicker: false, showNicknamePicker: false,
      draftParks: [], draftParkMap: {}, draftIndustries: [], draftIndustryMap: {} });
    this.sync();
  },
  stopPropagation() {}
});
