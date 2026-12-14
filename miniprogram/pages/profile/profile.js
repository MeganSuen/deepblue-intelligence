'use strict';

const api = require('../../utils/api');
const config = require('../../utils/config');
const util = require('../../utils/util');

Page({
  data: {
    industryDisplayNames: util.industryDisplayNames,
    cloudMessage: api.mobileDataMessage(),
    operator: false, showOperatorPanel: false, nickname: '', nicknameInput: '', showNicknamePicker: false,
    weekRead: null, favoriteCount: null, statsPlaceholder: '读取中…', monitorAvailable: false,
    historical: api.historical, aboutCloud: api.mobileEnabled,
    brandLogo: util.legacyImage(api.historical, 'dolphin-smile.png'),
    headerPhoto: util.legacyImage(api.historical, 'bg-1.jpg'),
    capsuleBottom: 64, cities: config.cities, roles: config.roles,
    industryGroups: config.industryGroups, industryLimit: config.industryPreferenceLimit,
    currentCity: '全国', currentRole: config.roles[0], selectedIndustries: [], draftIndustries: [], draftIndustryMap: {},
    district: '', districts: [], selectedParks: [], draftParks: [], draftParkMap: {}, parkOptions: [],
    priorityIndustries: [], locationPicker: '', showRolePicker: false, showIndustryPicker: false
  },

  onLoad() {
    this.setData({ capsuleBottom: util.metrics().capsuleBottom });
    this.sync();
  },
  onShow() { return this.onMobileRefresh(); },
  onMobileRefresh() { this.sync(); return this.loadStats(); },
  onHide() {
    this.statsRequest = (this.statsRequest || 0) + 1;
    if (!this.savingDraft && (this.data.locationPicker || this.data.showIndustryPicker)) this.closePicker();
  },
  async loadStats() {
    const request = this.statsRequest = (this.statsRequest || 0) + 1;
    const scope = api.profileScope();
    if (scope === null || api.mobileDataMessage()) {
      this.statsScope = undefined;
      this.setData({ weekRead: null, favoriteCount: null, statsPlaceholder: '暂不可用' });
      return;
    }
    if (this.statsScope !== scope || this.data.weekRead === null) {
      this.setData({ weekRead: null, favoriteCount: null, statsPlaceholder: '读取中…' });
    }
    this.statsScope = scope;
    let counts;
    try {
      counts = await api.browsingStats();
    } catch {
      counts = null;
    }
    if (request !== this.statsRequest || scope !== api.profileScope()) return;
    const valid = !api.mobileDataMessage() && Number.isSafeInteger(counts?.readCount) && counts.readCount >= 0 &&
      Number.isSafeInteger(counts?.favCount) && counts.favCount >= 0;
    this.setData({ weekRead: valid ? counts.readCount : null, favoriteCount: valid ? counts.favCount : null,
      statsPlaceholder: '暂不可用' });
  },
  sync() {
    const { city, district, parks, role, industries, nickname } = api.settings();
    const { cities, districts, parks: parkOptions } = api.regionChoices();
    const operator = api.operatorMode();
    this.setData({ cloudMessage: api.mobileDataMessage(), historical: api.historical,
      aboutCloud: api.mobileEnabled || api.cloudConnected(), showOperatorPanel: api.canOperate() && this.data.showOperatorPanel,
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
  openFavorites() { this.openRecords(); },
  openReading() { this.openRecords('reading'); },
  openRecords(mode) {
    const message = api.mobileDataMessage();
    if (message) return util.toast(message);
    api.navigate('favorites', mode);
  },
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
    this.draftBaseline = { selections: this.data.selectedParks, scope: api.profileScope() };
    this.setParkDraft(this.draftBaseline.selections.slice());
    this.setData({ locationPicker: 'park' });
  },
  setParkDraft(draftParks) {
    this.setData({ draftParks, draftParkMap: Object.fromEntries(draftParks.map(name => [name, true])) });
  },
  togglePark(event) {
    const name = event.currentTarget.dataset.v;
    if (this.savingDraft || this.data.locationPicker !== 'park' || !this.data.parkOptions.includes(name)) return;
    const parks = this.data.draftParks;
    this.setParkDraft(parks.includes(name) ? parks.filter(park => park !== name) : [...parks, name]);
  },
  clearParks() { if (!this.savingDraft) this.setParkDraft([]); },
  savePark() {
    if (this.data.locationPicker === 'park') return this.saveDraft('parks', this.data.draftParks);
  },
  openRole() { this.setData({ showRolePicker: true }); },
  selectRole(event) { this.saveChoice({ role: event.currentTarget.dataset.v }); },
  openIndustry() {
    this.draftBaseline = { selections: api.settings().industries, scope: api.profileScope() };
    this.setIndustryDraft(this.draftBaseline.selections.slice());
    this.setData({ showIndustryPicker: true });
  },
  toggleIndustry(event) {
    const value = event.currentTarget.dataset.v;
    if (this.savingDraft || !this.data.showIndustryPicker || !config.industries.includes(value)) return;
    const current = this.data.draftIndustries;
    if (current.includes(value)) this.setIndustryDraft(current.filter(name => name !== value));
    else if (current.length < config.industryPreferenceLimit) this.setIndustryDraft([...current, value]);
    else util.toast('最多选择' + config.industryPreferenceLimit + '个行业');
  },
  clearIndustries() { if (!this.savingDraft) this.setIndustryDraft([]); },
  saveIndustry() {
    if (this.data.showIndustryPicker) return this.saveDraft('industries', this.data.draftIndustries);
  },
  saveDraft(field, draft) {
    if (this.savingDraft) return;
    const baseline = this.draftBaseline;
    if (!baseline || baseline.scope !== api.profileScope()) return this.closePicker();
    if (draft.length === baseline.selections.length && draft.every(value => baseline.selections.includes(value))) {
      return this.closePicker();
    }
    this.savingDraft = true;
    const result = this.saveChoice({ [field]: draft });
    if (result?.then) return result.finally(() => { this.savingDraft = false; });
    this.savingDraft = false;
  },
  saveChoice(patch) { return util.action(() => api.saveSettings(patch), () => this.closePicker()); },
  closePicker() {
    this.draftBaseline = null;
    this.setData({ locationPicker: '', showRolePicker: false, showIndustryPicker: false, showNicknamePicker: false,
      draftParks: [], draftParkMap: {}, draftIndustries: [], draftIndustryMap: {} });
    this.sync();
  },
  stopPropagation() {}
});
