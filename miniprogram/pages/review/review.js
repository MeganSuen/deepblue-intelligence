'use strict';

const api = require('../../utils/api');
const util = require('../../utils/util');
const { reasonLabels } = require('../../utils/intel-review');

const tabs = [
  { status: 'pending', label: '待审' }, { status: 'kept', label: '已保留' }, { status: 'rejected', label: '已剔除' }
];
const reasons = Object.entries(reasonLabels).map(([code, label]) => ({ code, label }));

Page({
  data: {
    statusBarHeight: 20, barHeight: 44, operator: false, tabs, reasons, status: 'pending',
    search: '', counts: {}, reasonStats: [], items: [], currentPage: 1, totalPages: 1,
    detail: null, draft: null, selectedReasons: {}
  },

  onLoad(options) {
    const { statusBarHeight, capsuleBottom } = util.metrics();
    this.setData({ statusBarHeight, barHeight: capsuleBottom - statusBarHeight });
    if (!this.checkOperator()) return;
    if (typeof options?.id === 'string') {
      util.action(() => {
        let id;
        try { id = decodeURIComponent(options.id); } catch { throw new Error('复核记录参数无效'); }
        this.showDetail(api.reviewDetail(id));
      });
    }
  },
  onShow() {
    if (!this.checkOperator()) return;
    this.refresh();
    const detail = this.data.detail;
    if (!detail) return;
    try {
      const current = api.reviewDetail(detail.id, detail.status);
      if (current.session !== detail.session) this.closeDetail();
    } catch {
      this.closeDetail();
    }
  },
  checkOperator() {
    const operator = api.operatorMode();
    this.setData({ operator });
    if (!operator) {
      this.closeDetail();
      this.setData({ items: [], counts: {}, reasonStats: [] });
    }
    return operator;
  },
  refresh(page = this.data.currentPage) {
    if (!this.checkOperator()) return;
    const { status, search } = this.data;
    const { items, counts, reasonCounts, currentPage, totalPages } = api.reviewList({ status, search, page });
    const reasonStats = reasons.filter(item => reasonCounts[item.code])
      .map(item => ({ ...item, count: reasonCounts[item.code] }));
    this.setData({ items, counts, reasonStats, currentPage, totalPages });
  },
  onTab(event) {
    const { status } = event.currentTarget.dataset;
    if (!tabs.some(tab => tab.status === status)) return;
    this.setData({ status });
    this.refresh(1);
  },
  onSearch(event) {
    this.setData({ search: event.detail.value.slice(0, 100) });
    this.refresh(1);
  },
  onPrevious() { if (this.data.currentPage > 1) this.refresh(this.data.currentPage - 1); },
  onNext() { if (this.data.currentPage < this.data.totalPages) this.refresh(this.data.currentPage + 1); },
  onBack() { api.back(); },
  onDetail(event) {
    util.action(() => this.showDetail(api.reviewDetail(event.currentTarget.dataset.id, this.data.status)));
  },
  showDetail({ record, review, session }) {
    this.setData({ detail: {
      id: record._id, session, status: review.reviewStatus,
      title: record.title, source: record.source, date: record.publishDate, category: record.category,
      facts: util.parts(record.detail || record.summary), analysis: util.parts(record.analysis),
      reasonText: (review.rejectReasons || []).map(code => reasonLabels[code]).join('、')
    } });
  },
  closeDetail() { this.setData({ detail: null, draft: null, selectedReasons: {} }); },
  onKeep(event) {
    util.action(() => this.submit(this.reviewTarget(event), 'kept'));
  },
  onReject(event) {
    util.action(() => this.setData({ draft: this.reviewTarget(event), selectedReasons: {} }));
  },
  reviewTarget(event) {
    const id = event.currentTarget.dataset.id;
    const { detail, status } = this.data;
    if (detail?.id === id) return { id, expectedState: detail.status, session: detail.session };
    const selected = api.reviewDetail(id, status);
    return { id, expectedState: selected.review.reviewStatus, session: selected.session };
  },
  onReason(event) {
    const { code } = event.currentTarget.dataset;
    const { draft, selectedReasons } = this.data;
    if (draft && Object.prototype.hasOwnProperty.call(reasonLabels, code)) {
      this.setData({ selectedReasons: { ...selectedReasons, [code]: !selectedReasons[code] } });
    }
  },
  onCancelReject() { this.setData({ draft: null, selectedReasons: {} }); },
  onConfirmReject(event) {
    const { draft, selectedReasons } = this.data;
    if (!draft) return;
    const codes = event.currentTarget.dataset.skip ? [] :
      reasons.filter(item => selectedReasons[item.code]).map(item => item.code);
    util.action(() => this.submit(draft, 'rejected', codes));
  },
  submit(target, transition, rejectReasons = []) {
    api.submitReview({ ...target, transition, rejectReasons });
    this.closeDetail();
    this.refresh();
    util.toast(transition === 'kept' ? '已保留' : '已剔除，仅本次运行有效');
  },
  stopPropagation() {}
});
