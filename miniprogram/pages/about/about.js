'use strict';

const api = require('../../utils/api');
const util = require('../../utils/util');
const config = require('../../utils/config');

Page({
  data: { capsuleBottom: 64, title: config.title, historical: api.historical, cloud: api.mobileEnabled },
  onLoad() { this.setData({ capsuleBottom: util.metrics().capsuleBottom }); },
  onShow() { this.setData({ historical: api.historical, cloud: api.mobileEnabled || api.cloudConnected() }); },
  onBack() { api.back(); }
});
