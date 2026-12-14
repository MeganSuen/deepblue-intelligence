'use strict';

const api = require('../../utils/api');
const config = require('../../utils/config');
const util = require('../../utils/util');
let productDetails;
try { productDetails = require('../../demo-data/active-product-details'); } catch { productDetails = null; }

const perPage = 10;
const fields = ['title', 'targetOrg', 'targetContact', 'deadline', 'location', 'remark'];
const emptyTodo = () => ({ title: '', targetOrg: '', targetContact: '', deadline: '', location: '', remark: '' });
const emptyFollowUp = actionPlan => ({ title: '', remark: '', actionPlan: actionPlan || '', urgency: '' });
const todoTitleForDisplay = item => item._id.startsWith('follow-up-') && item.title === '跟进营销线索'
  ? '跟进营销商机' : item.title;
const urgencyLabels = { urgent: '紧急', high: '高', normal: '关注', medium: '中', watch: '参考', low: '低' };
const evidenceLabels = {
  borrower: '借款主体', equity_paid: '股权款到账', verified_budget: '用途预算', repayment: '偿债来源', fund_controls: '资金控制',
  entity_verified: '主体核验', account_roles: '账户权限', treasury_scope: '财资范围', insurable_evidence: '可保与交付资料',
  insurer_qualified: '承保方资质', goods_order: '货物订单生效', pre_delivery: '交付阶段', round_closed: '股权融资完成',
  first_set: '首台套设备推出', order_signed: '订单签署'
};
const groupLabels = {
  cash_debt_candidates: '同一用途的现金债务备选',
  independent_service_or_transfer: '独立服务或风险转移',
  credit_commitment: '信用责任'
};
const evidenceText = keys => keys.map(key => evidenceLabels[key] ?? key).join('、');
const statusLabel = status => ({ research_only: '研究储备', excluded: '排除', partner_reference: '合作方参考' })[status] ?? '';

function leadCard(item) {
  const variants = [item, ...(item.alternatives || [])];
  const official = (item.matches || []).filter(match => match.status === 'verify')
    .map(match => ({ ...match, label: match.name + (match.channel === 'partner_consultation' ? '（合作机构咨询）' : '') }));
  const directions = [...new Set(variants.filter(lead => lead.origin === 'legacy').flatMap(lead => lead.products))];
  const actions = [...new Set([...official.map(match => match.nextAction), ...variants.map(lead => lead.actionSuggestion)].filter(Boolean))];
  const manual = variants.map(lead => lead.followUp).filter(Boolean)
    .map(followUp => [followUp.title, followUp.actionPlan, followUp.remark, urgencyLabels[followUp.urgency]].filter(Boolean).join(' · '))
    .filter(Boolean);
  const heading = item.scope && official.length
    ? [item.scope.subject, item.scope.transaction.replace(/^报道(?:宣布)?(?:的)?/, '').replace(/^完成的/, '完成'), '，关注' + official[0].name].join('')
    : item.title;
  return { ...item, heading, official, directions, actions, manual };
}

Page({
  data: {
    cloudMessage: api.mobileDataMessage(),
    historical: api.historical, marketingReady: false, cloudConnected: false,
    brandLogo: util.legacyImage(api.historical, 'dolphin-smile.png'),
    emptyImage: util.legacyImage(api.historical, 'dolphin-hello.png'),
    capsuleBottom: 64, activeTab: 'leads', displayLeads: [], sortedTodos: [], pagedTodos: [],
    clippedLeadText: {}, expandedLeadText: {},
    leadSearchText: '', leadPage: 1, leadTotalPages: 1, leadScrollTarget: '',
    todoSearchText: '', refreshing: false, todoPage: 1, todoTotalPages: 1, todoSourceInvalidated: false,
    showTodoForm: false, editTodoId: '', todoForm: emptyTodo(), todoTitleDisplay: '', showEditForm: false, editLeadId: '',
    editForm: {}, editProductMap: {}, serviceOptions: config.serviceOptions, showProductInfo: false, productInfo: {}
  },

  onLoad() {
    const { capsuleBottom } = util.metrics();
    this.setData({ capsuleBottom });
    this.loadLists();
  },
  onShow() {
    this.setData({ cloudMessage: api.mobileDataMessage() });
    const sourceIntelId = api.consumeLeadIntelSelection();
    this.onCloseProductInfo();
    this.onCancelEdit();
    this.onCancelForm();
    this.setData({ activeTab: 'leads', leadPage: 1, leadSearchText: '', leadScrollTarget: '' });
    this.loadLists(sourceIntelId);
    api.refreshLeadList().then(() => this.loadLists(sourceIntelId), () => {});
  },

  onReady() { this.measureLeadText(); },
  onResize() { this.measureLeadText(); },

  measureLeadText() {
    const version = (this.leadMeasureVersion || 0) + 1;
    this.leadMeasureVersion = version;
    const query = wx.createSelectorQuery().in(this);
    query.selectAll('.lc-measure').fields({ size: true, dataset: true, computedStyle: ['line-height'] });
    query.exec(([rows]) => {
      if (version !== this.leadMeasureVersion || !Array.isArray(rows)) return;
      const clippedLeadText = {};
      for (const row of rows) {
        const lineHeight = parseFloat(row.lineHeight || row['line-height']);
        if (row.dataset?.key && lineHeight > 0 && row.height > 3 * lineHeight + 1) {
          clippedLeadText[row.dataset.key] = true;
        }
      }
      this.setData({ clippedLeadText });
    });
  },
  onToggleLeadText(event) {
    const { key } = event.currentTarget.dataset;
    if (!Object.hasOwn(this.data.clippedLeadText, key)) return;
    const expandedLeadText = { ...this.data.expandedLeadText };
    if (expandedLeadText[key]) delete expandedLeadText[key];
    else expandedLeadText[key] = true;
    this.setData({ expandedLeadText });
  },

  loadLists(focusSource) {
    const leadQuery = this.data.leadSearchText.trim().toLowerCase();
    const todoQuery = this.data.todoSearchText.trim().toLowerCase();
    const leads = api.listLeads();
    const pendingIds = new Set(leads.flatMap(lead => [lead, ...(lead.alternatives || [])]).map(lead => lead._id));
    const { leadId } = this.data.productInfo;
    if (leadId && !pendingIds.has(leadId)) this.onCloseProductInfo();
    if (this.data.editLeadId && !pendingIds.has(this.data.editLeadId)) this.onCancelEdit();
    const allTodos = api.listTodos();
    if (this.data.editTodoId) {
      const todo = allTodos.find(item => item._id === this.data.editTodoId);
      if (!todo) this.onCancelForm();
      else this.setData({ todoSourceInvalidated: Boolean(todo.sourceInvalidated) });
    }
    const filtered = leads.filter(item => [item, ...(item.alternatives || [])].some(lead =>
      [lead.title, lead.subjectCompany, lead.description, lead.actionSuggestion, lead.followUp?.title, ...lead.products,
        ...(lead.matches || []).filter(match => match.status === 'verify').map(match => match.name)]
        .join(' ').toLowerCase().includes(leadQuery)));
    const leadTotalPages = Math.max(1, Math.ceil(filtered.length / perPage));
    const focusIndex = focusSource ? filtered.findIndex(item => [item, ...(item.alternatives || [])]
      .some(lead => lead.sourceIntelId === focusSource)) : -1;
    const leadPage = focusIndex >= 0 ? Math.floor(focusIndex / perPage) + 1 : Math.max(1, Math.min(leadTotalPages, this.data.leadPage));
    const leadScrollTarget = focusIndex >= 0 ? 'lead-' + filtered[focusIndex]._id : '';
    const displayLeads = filtered.slice((leadPage - 1) * perPage, leadPage * perPage)
      .map(leadCard);
    const today = api.today();
    const sortedTodos = allTodos
      .map(item => ({ ...item, displayTitle: todoTitleForDisplay(item) }))
      .filter(item => [item.displayTitle, item.title].some(title =>
        [title, item.targetOrg, item.targetContact].join(' ').toLowerCase().includes(todoQuery)))
      .sort((a, b) => Number(a.completed) - Number(b.completed) ||
        (a.deadline || '9999').localeCompare(b.deadline || '9999') || a._id.localeCompare(b._id))
      .map(item => ({ ...item, targetDisplay: [item.targetOrg, item.targetContact].filter(Boolean).join(' · '), createdDateText: item.createdAt,
        isExpired: !item.completed && !!item.deadline && item.deadline < today,
        countdownText: item.completed ? '已完成' : this.data.historical && item.deadline && item.deadline < today ? '已逾期' : '' }));
    const todoTotalPages = Math.max(1, Math.ceil(sortedTodos.length / perPage));
    const todoPage = Math.max(1, Math.min(todoTotalPages, this.data.todoPage));
    this.setData({ marketingReady: api.marketingReady(), cloudConnected: api.cloudConnected(), displayLeads, leadPage, leadTotalPages, leadScrollTarget, sortedTodos, todoPage, todoTotalPages, refreshing: false,
      pagedTodos: sortedTodos.slice((todoPage - 1) * perPage, todoPage * perPage) }, () => this.measureLeadText());
  },

  onTabSwitch(event) {
    const activeTab = event.currentTarget.dataset.tab;
    if (activeTab === 'leads' || activeTab === 'todos') this.setData({ activeTab }, () => this.measureLeadText());
  },
  onRefresh() {
    if (api.mobileDataMessage()) return getApp().refreshMobile();
    this.loadLists();
  },
  onLeadSearchInput(event) { this.setData({ leadSearchText: event.detail.value, leadPage: 1 }); this.loadLists(); },
  onLeadPrev() { this.setData({ leadPage: this.data.leadPage - 1 }); this.loadLists(); },
  onLeadNext() { this.setData({ leadPage: this.data.leadPage + 1 }); this.loadLists(); },
  onLeadSearchConfirm() { this.loadLists(); },
  onTodoSearchInput(event) { this.setData({ todoSearchText: event.detail.value, todoPage: 1 }); this.loadLists(); },
  onTodoSearchConfirm() { this.loadLists(); },
  onTodoPrev() { this.setData({ todoPage: this.data.todoPage - 1 }); this.loadLists(); },
  onTodoNext() { this.setData({ todoPage: this.data.todoPage + 1 }); this.loadLists(); },

  onAdoptLead(event) {
    util.action(() => api.adoptLead(event.currentTarget.dataset.id), result => {
      this.loadLists();
      util.toast(this.data.historical
        ? result.outcome === 'ADOPTED' ? '已添加核实待办' : '此商机已采纳'
        : result.outcome === 'ADOPTED' ? '已添加跟进待办' : '此商机已采纳');
    });
  },
  onIgnoreLead(event) {
    util.action(() => api.ignoreLead(event.currentTarget.dataset.id), () => this.loadLists());
  },
  onSourceTap(event) { util.action(() => api.navigate('intel', event.currentTarget.dataset.id)); },

  onProductTap(event) {
    const { name, leadId, matchId } = event.currentTarget.dataset;
    if (this.data.historical) return util.action(() => {
      this.onCloseProductInfo();
      const { lead, match } = api.leadMatch(leadId, matchId);
      const entry = productDetails?.manifest && productDetails.manifest === lead.knowledgeManifest
        ? productDetails.entries?.[match.id] : null;
      const details = entry?.name === match.name ? entry : match.details;
      const group = lead.groups.find(item => item.candidateIds.includes(match.id));
      const describe = items => items.map(item => item.name + (statusLabel(item.status) ? '（' + statusLabel(item.status) + '）' : '')).join('、');
      this.setData({ showProductInfo: true, productInfo: {
        ...match, leadId, details,
        partner: match.channel === 'partner_consultation', sourceIntelId: lead.sourceIntelId,
        version: lead.knowledgeVersion, assessedAt: lead.assessedAt, evidence: evidenceText(match.pending),
        commonEvidence: evidenceText(match.commonPending), ruleText: match.ruleIds.join('、'), sourcesText: match.sourceIds.join('、'),
        signalText: match.signals.map(item => (evidenceLabels[item.id] ?? item.id) +
          (item.state === 'asserted' ? '（报道所述）' : '（存在冲突）') + ' · ' +
          (item.anchor.startsWith('detail:p') ? '正文第 ' + item.anchor.slice(8) + ' 段' :
            item.anchor === 'summary' ? '摘要' : '标题')).join('；'),
        alternativesText: describe(match.alternatives), handoffText: describe(match.handoffs),
        relationsText: match.relations.map(item => item.kind + ' · ' + item.name).join('、'),
        groupText: group ? groupLabels[group.lane] : '', groupSize: group?.candidateIds.length
      } });
    });
    if (config.serviceOptions.includes(name)) this.setData({ showProductInfo: true,
      productInfo: { name, desc: '通用服务方向，具体适用条件仍需核实。' } });
  },
  onCloseProductInfo() { this.setData({ showProductInfo: false, productInfo: {} }); },

  onEditLead(event) {
    util.action(() => {
      const lead = api.getLead(event.currentTarget.dataset.id);
      if (this.data.historical) {
        this.setData({ showEditForm: true, editLeadId: lead._id, editForm: lead.followUp || emptyFollowUp(lead.actionSuggestion) });
        return;
      }
      const editProductMap = {};
      for (const name of lead.products) editProductMap[name] = true;
      this.setData({ showEditForm: true, editLeadId: lead._id,
        editForm: { title: lead.title, description: lead.description, urgency: lead.urgency }, editProductMap });
    });
  },
  onEditFormInput(event) {
    const { f } = event.currentTarget.dataset;
    const allowed = this.data.historical ? ['title', 'remark', 'actionPlan'] : ['title', 'description'];
    if (allowed.includes(f)) this.setData({ editForm: { ...this.data.editForm, [f]: event.detail.value } });
  },
  onEditUrgency(event) {
    const urgency = event.currentTarget.dataset.u;
    const choices = this.data.historical ? ['', 'urgent', 'normal', 'watch'] : ['urgent', 'normal', 'watch'];
    if (choices.includes(urgency)) this.setData({ editForm: { ...this.data.editForm, urgency } });
  },
  onEditProductToggle(event) {
    const name = event.currentTarget.dataset.p;
    if (!this.data.historical && config.serviceOptions.includes(name)) this.setData({ editProductMap: { ...this.data.editProductMap,
      [name]: !this.data.editProductMap[name] } });
  },
  onCancelEdit() { this.setData({ showEditForm: false, editLeadId: '', editForm: {} }); },
  onAskLead() {
    if (api.cloudConnected() && this.data.editLeadId) util.action(() => api.navigate('agentLead', this.data.editLeadId));
  },
  onSaveEdit() {
    util.action(() => api.editLead({ id: this.data.editLeadId, ...this.data.editForm,
      ...(this.data.historical ? {} : { products: config.serviceOptions.filter(name => this.data.editProductMap[name]) }) }), () => {
      this.onCancelEdit();
      this.loadLists();
    });
  },

  onNewTodo() {
    this.setData({ showTodoForm: true, editTodoId: '', todoForm: emptyTodo(), todoTitleDisplay: '', todoSourceInvalidated: false });
  },
  onEditTodo(event) {
    util.action(() => {
      const item = api.getTodo(event.currentTarget.dataset.id);
      const todoForm = emptyTodo();
      for (const field of fields) todoForm[field] = item[field] || '';
      this.setData({ showTodoForm: true, editTodoId: item._id, todoForm,
        todoTitleDisplay: todoTitleForDisplay(item), todoSourceInvalidated: Boolean(item.sourceInvalidated) });
    });
  },
  onFormInput(event) {
    const { f } = event.currentTarget.dataset;
    if (fields.includes(f)) {
      this.setData({ todoForm: { ...this.data.todoForm, [f]: event.detail.value },
        ...(f === 'title' ? { todoTitleDisplay: event.detail.value } : {}) });
    }
  },
  onDateChange(event) { this.setData({ todoForm: { ...this.data.todoForm, deadline: event.detail.value } }); },
  onClearDeadline() { this.onDateChange({ detail: { value: '' } }); },
  onCancelForm() { this.setData({ showTodoForm: false, editTodoId: '', todoForm: emptyTodo(), todoTitleDisplay: '', todoSourceInvalidated: false }); },
  onSaveTodo() {
    util.action(() => api.saveTodo({ id: this.data.editTodoId, ...this.data.todoForm }), () => {
      this.onCancelForm();
      this.loadLists();
    });
  },
  onToggleTodo(event) {
    util.action(() => {
      const item = api.getTodo(event.currentTarget.dataset.id);
      return api.completeTodo(item._id, !item.completed);
    }, () => this.loadLists());
  },
  onDeleteTodo(event) {
    const id = event.currentTarget.dataset.id;
    wx.showModal({ title: '删除待办', content: '确认删除这条待办？',
      success: result => {
        if (!result.confirm) return;
        util.action(() => api.deleteTodo(id), () => this.loadLists());
      } });
  },
  stopPropagation() {}
});
