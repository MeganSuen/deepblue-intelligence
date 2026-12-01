'use strict';

const api = require('./utils/api');

App({
  globalData: { runMode: api.mode },
  onLaunch() {
    api.startDemo();
  }
});
