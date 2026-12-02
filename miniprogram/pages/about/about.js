'use strict';

const api = require('../../utils/api');
const util = require('../../utils/util');

Page({
  data: { capsuleBottom: 64, historical: api.historical, operator: false },
  onLoad() { this.setData({ capsuleBottom: util.metrics().capsuleBottom }); },
  onShow() { this.setData({ operator: api.operatorMode() }); },
  onBack() { api.back(); },
  onToggleOperator() {
    api.setOperatorMode(!api.operatorMode());
    this.onShow();
  }
});
