'use strict';

const api = require('../../utils/api');
const config = require('../../utils/config');
const util = require('../../utils/util');

Page({
  data: {
    historical: api.historical,
    capsuleBottom: 64, headerHeight: 112, cities: config.cities, roles: config.roles, industryGroups: config.industryGroups,
    currentCity: '全国', currentRole: config.roles[0], selectedIndustries: [], selectedIndustriesMap: {},
    showCityPicker: false, showRolePicker: false, showIndustryPicker: false
  },

  onLoad() {
    const { capsuleBottom, headerHeight } = util.metrics();
    this.setData({ capsuleBottom, headerHeight });
    this.sync();
  },
  onShow() { this.sync(); },
  sync() {
    const { city, role, industries } = api.settings();
    this.setData({ currentCity: city, currentRole: role });
    this.setIndustries(industries);
  },
  setIndustries(selectedIndustries) {
    const selectedIndustriesMap = {};
    for (const name of selectedIndustries) selectedIndustriesMap[name] = true;
    this.setData({ selectedIndustries, selectedIndustriesMap });
  },

  openCity() { this.setData({ showCityPicker: true }); },
  selectCity(event) { this.saveChoice({ city: event.currentTarget.dataset.v }); },
  openRole() { this.setData({ showRolePicker: true }); },
  selectRole(event) { this.saveChoice({ role: event.currentTarget.dataset.v }); },
  openIndustry() {
    this.setIndustries(api.settings().industries);
    this.setData({ showIndustryPicker: true });
  },
  toggleIndustry(event) {
    const value = event.currentTarget.dataset.v;
    if (!config.industryGroups.some(group => group.values.includes(value))) return;
    const current = this.data.selectedIndustries;
    if (current.includes(value)) this.setIndustries(current.filter(name => name !== value));
    else if (current.length < 5) this.setIndustries([...current, value]);
    else util.toast('最多选择五个行业');
  },
  saveIndustry() { this.saveChoice({ industries: this.data.selectedIndustries }); },
  saveChoice(patch) { util.action(() => { api.saveSettings(patch); this.closePicker(); }); },
  closePicker() {
    this.setData({ showCityPicker: false, showRolePicker: false, showIndustryPicker: false });
    this.sync();
  },
  stopPropagation() {}
});
