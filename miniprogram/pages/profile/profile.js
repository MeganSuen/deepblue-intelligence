'use strict';

const api = require('../../utils/api');
const config = require('../../utils/config');
const util = require('../../utils/util');

Page({
  data: {
    operator: false, nickname: '', nicknameInput: '', showNicknamePicker: false,
    brandLogo: util.legacyImage(api.historical, 'dolphin-smile.png'),
    starIcon: util.legacyImage(api.historical, 'icon-star.svg'),
    aboutIcon: util.legacyImage(api.historical, 'icon-about.svg'),
    capsuleBottom: 64, headerHeight: 112, cities: config.cities, roles: config.roles,
    industryGroups: config.industryGroups, industryLimit: config.industryPreferenceLimit,
    currentCity: '全国', currentRole: config.roles[0], selectedIndustries: [], draftIndustries: [], draftIndustryMap: {},
    district: '', parks: [], districts: [], parkOptions: [], parkDraft: [], parkDraftMap: {}, priorityIndustries: [],
    showCityPicker: false, showRolePicker: false, showIndustryPicker: false, showDistrictPicker: false, showParkPicker: false
  },

  onLoad() {
    const { capsuleBottom, headerHeight } = util.metrics();
    this.setData({ capsuleBottom, headerHeight });
    this.sync();
  },
  onShow() { this.sync(); },
  sync() {
    const { city, district, parks, role, industries, nickname } = api.settings();
    const { cities, districts, parks: parkOptions } = api.regionChoices();
    const operator = api.operatorMode();
    this.setData({ nickname, operator, currentCity: city, currentRole: role, selectedIndustries: industries,
      cities, district, parks, districts, parkOptions, priorityIndustries: operator ? api.priorityIndustries() : [] });
  },
  setIndustryDraft(draftIndustries) {
    const draftIndustryMap = {};
    for (const name of draftIndustries) draftIndustryMap[name] = true;
    this.setData({ draftIndustries, draftIndustryMap });
  },

  openCity() { this.setData({ showCityPicker: true }); },
  openReview() { util.action(() => api.navigate('review')); },
  openFavorites() { api.navigate('favorites'); },
  openAbout() { api.navigate('about'); },
  openNickname() { this.setData({ showNicknamePicker: true, nicknameInput: this.data.nickname }); },
  onNicknameInput(event) { this.setData({ nicknameInput: event.detail.value }); },
  saveNickname() { this.saveChoice({ nickname: this.data.nicknameInput }); },
  selectCity(event) { this.saveChoice({ city: event.currentTarget.dataset.v }); },
  openDistrict() {
    if (!this.data.districts.length) return util.toast('当前城市暂无档案区域');
    this.setData({ showDistrictPicker: true });
  },
  selectDistrict(event) {
    const selected = event.currentTarget.dataset.v;
    this.saveChoice({ district: selected === this.data.district ? '' : selected });
  },
  openPark() {
    if (!this.data.district) return util.toast('请先选择关注区域');
    if (!this.data.parkOptions.length) return util.toast('当前区域暂无档案园区');
    this.setParkDraft(this.data.parks);
    this.setData({ showParkPicker: true });
  },
  setParkDraft(parkDraft) {
    this.setData({ parkDraft, parkDraftMap: Object.fromEntries(parkDraft.map(name => [name, true])) });
  },
  togglePark(event) {
    const name = event.currentTarget.dataset.v;
    if (!this.data.parkOptions.includes(name)) return;
    const draft = this.data.parkDraft;
    this.setParkDraft(draft.includes(name) ? draft.filter(park => park !== name) : [...draft, name]);
  },
  clearParks() { this.setParkDraft([]); },
  saveParks() { this.saveChoice({ parks: this.data.parkDraft }); },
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
  saveChoice(patch) { util.action(() => { api.saveSettings(patch); this.closePicker(); }); },
  closePicker() {
    this.setData({ showCityPicker: false, showRolePicker: false, showIndustryPicker: false, showNicknamePicker: false,
      showDistrictPicker: false, showParkPicker: false });
    this.sync();
  },
  stopPropagation() {}
});
