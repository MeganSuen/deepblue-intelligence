'use strict';

const api = require('../../utils/api');
const util = require('../../utils/util');

const labels = Object.freeze({
  empty: '暂无采集记录',
  staged: '批次已处理',
  briefPending: '简报待完成',
  crawlFailed: '采集处理失败',
  briefFailed: '简报生成失败'
});

Page({
  data: { statusBarHeight: 20, barHeight: 44, loading: false, error: '', overview: null },
  onLoad() {
    const { statusBarHeight, capsuleBottom } = util.metrics();
    this.setData({ statusBarHeight, barHeight: capsuleBottom - statusBarHeight });
  },
  onShow() { return this.refresh(); },
  onHide() { this.pendingRequest = (this.pendingRequest || 0) + 1; },
  async refresh() {
    const request = this.pendingRequest = (this.pendingRequest || 0) + 1;
    this.setData({ loading: false, error: '', overview: null });
    if (!api.monitorAvailable()) {
      this.setData({ error: '当前运营监控不可用' });
      return;
    }
    this.setData({ loading: true });
    try {
      const result = await api.getMonitorData();
      if (request !== this.pendingRequest || !api.monitorAvailable()) return;
      this.setData({ loading: false, overview: { ...result, statusText: labels[result.latestStatus] || labels.empty,
        logs: result.logs.map(item => ({ ...item, statusText: labels[item.outcome] || labels.empty })) } });
    } catch {
      if (request === this.pendingRequest) this.setData({ loading: false, error: '采集记录加载失败，请刷新重试。' });
    }
  },
  onBack() { api.back(); },
  openReview() { util.action(() => api.navigate('review')); }
});
