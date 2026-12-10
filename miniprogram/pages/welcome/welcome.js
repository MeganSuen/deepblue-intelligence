'use strict';

const api = require('../../utils/api');
const config = require('../../utils/config');
const util = require('../../utils/util');

Page({
  data: {
    nickname: '', selectedRole: config.roles[0], roles: config.roles, ready: false,
    canStart: false, saving: false, welcomeImage: util.legacyImage(api.historical, 'dolphin-smile.png')
  },

  onLoad() { this.loadPreferences(); },

  onMobileRefresh(failed) {
    this.connectionFailed = failed;
    if (!failed) return this.loadPreferences();
    if (!api.cloudConnected()) {
      this.initial = null;
      this.setData({ nickname: '', selectedRole: config.roles[0], ready: false, canStart: false });
    }
    const message = api.mobileDataMessage();
    if (message) util.toast(message);
  },

  loadPreferences() {
    if (this.finished || this.initial || (api.mobileEnabled && !api.cloudConnected())) return;
    this.initial = api.settings();
    this.completed = api.welcomeCompleted();
    const nickname = this.completed || this.initial.nickname ? this.initial.nickname
      : 'DeepBlue' + (Math.floor(Math.random() * 9000) + 1000);
    this.setData({ nickname, selectedRole: this.initial.role, ready: true, canStart: true });
  },

  onNicknameInput(event) {
    if (!this.data.ready || this.data.saving) return;
    const nickname = event.detail.value.trim();
    this.setData({ nickname, canStart: nickname.length > 0 });
  },

  onRoleSelect(event) {
    const role = event.currentTarget.dataset.role;
    if (this.data.ready && !this.data.saving && config.roles.includes(role)) this.setData({ selectedRole: role });
  },

  async onStart() {
    if (this.connectionFailed) return getApp().refreshMobile();
    if (!this.initial || !this.data.canStart || this.data.saving || this.finished) return;
    this.setData({ saving: true });
    try {
      const { selectedRole: role } = this.data;
      const nickname = this.data.nickname.slice(0, 20);
      const patch = {
        ...(nickname !== this.initial.nickname ? { nickname } : {}),
        ...(role !== this.initial.role ? { role } : {})
      };
      if (!this.completed) await api.completeWelcome(patch);
      else if (Object.keys(patch).length) await api.saveSettings(patch);
      this.initial = { ...this.initial, ...patch };
      this.completed = true;
      this.finished = true;
      wx.switchTab({ url: '/pages/intel/intel', fail: () => { this.finished = false; } });
    } catch (error) {
      util.toast(error.message);
    } finally {
      this.setData({ saving: false });
    }
  }
});
