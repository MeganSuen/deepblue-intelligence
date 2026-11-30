'use strict';

const config = require('./utils/config');
const api = require('./utils/api');

App({
  globalData: { runMode: config.RUN_MODE },
  onLaunch() {
    api.startDemo();
  }
});
