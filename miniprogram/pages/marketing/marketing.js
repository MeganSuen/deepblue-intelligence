'use strict';

const api = require('../../utils/api');
const config = require('../../utils/config');
const util = require('../../utils/util');

const perPage = 10;
const fields = ['title', 'targetOrg', 'deadline', 'location', 'remark'];
const emptyTodo = () => ({ title: '', targetOrg: '', deadline: '', location: '', remark: '' });
const emptyFollowUp = () => ({ title: '', remark: '', actionPlan: '', urgency: '' });
const urgencyLabels = { urgent: '紧急', high: '高', normal: '关注', medium: '中', watch: '参考', low: '低' };
const leadViews = [{ key: 'pending', label: '待处理' }, { key: 'adopted', label: '历史已采纳' }, { key: 'ignored', label: '历史已忽略' }];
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

Page({
  data: {
    historical: api.historical, marketingReady: false,
    brandLogo: util.legacyImage(api.historical, 'dolphin-smile.png'),
    emptyImage: util.legacyImage(api.historical, 'dolphin-cheer.png'),
    capsuleBottom: 64, headerHeight: 112, activeTab: 'leads', displayLeads: [], sortedTodos: [], pagedTodos: [],
    leadSearchText: '', leadViews, leadView: 'pending', leadPage: 1, leadTotalPages: 1,
    todoSearchText: '', refreshing: false, todoPage: 1, todoTotalPages: 1, todoSourceInvalidated: false,
    showTodoForm: false, editTodoId: '', todoForm: emptyTodo(), showEditForm: false, editLeadId: '',
    editForm: {}, editProductMap: {}, serviceOptions: config.serviceOptions, showProductInfo: false, productInfo: {}
  },

  onLoad() {
    const { capsuleBottom, headerHeight } = util.metrics();
    this.setData({ capsuleBottom, headerHeight });
    this.loadLists();
  },
  onShow() { this.loadLists(); },

  loadLists() {
    const leadQuery = this.data.leadSearchText.trim().toLowerCase();
    const todoQuery = this.data.todoSearchText.trim().toLowerCase();
    const leads = api.listLeads(this.data.leadView);
    const pending = this.data.leadView === 'pending' ? leads : api.listLeads();
    const pendingIds = new Set(pending.flatMap(lead => [lead, ...(lead.alternatives || [])]).map(lead => lead._id));
    const { leadId } = this.data.productInfo;
    if (leadId && !pendingIds.has(leadId)) this.onCloseProductInfo();
    if (this.data.editLeadId && !pendingIds.has(this.data.editLeadId)) this.onCancelEdit();
    const allTodos = api.listTodos();
    if (this.data.editTodoId) {
      const todo = allTodos.find(item => item._id === this.data.editTodoId);
      if (!todo) this.onCancelForm();
      else this.setData({ todoSourceInvalidated: Boolean(todo.sourceInvalidated) });
    }
    const decorate = item => ({ ...item, urgencyLabel: urgencyLabels[item.urgency], manualPriority: urgencyLabels[item.followUp?.urgency],
      pendingText: evidenceText([...new Set((item.matches || []).filter(match => match.status === 'verify')
        .flatMap(match => match.pending))].slice(0, 4)) });
    const filtered = leads.filter(item => [item, ...(item.alternatives || [])].some(lead =>
      [lead.title, lead.subjectCompany, lead.description, lead.actionSuggestion, lead.followUp?.title, ...lead.products]
        .join(' ').toLowerCase().includes(leadQuery)));
    const leadTotalPages = Math.max(1, Math.ceil(filtered.length / perPage));
    const leadPage = Math.max(1, Math.min(leadTotalPages, this.data.leadPage));
    const displayLeads = filtered.slice((leadPage - 1) * perPage, leadPage * perPage)
      .map(item => ({ ...decorate(item), alternatives: (item.alternatives || []).map(decorate) }));
    const today = api.today();
    const sortedTodos = allTodos
      .filter(item => [item.title, item.targetOrg].join(' ').toLowerCase().includes(todoQuery))
      .sort((a, b) => Number(a.completed) - Number(b.completed) ||
        (a.deadline || '9999').localeCompare(b.deadline || '9999') || a._id.localeCompare(b._id))
      .map(item => ({ ...item, targetDisplay: item.targetOrg, createdDateText: item.createdAt,
        isExpired: !item.completed && !!item.deadline && item.deadline < today,
        countdownText: item.completed ? '已完成' : this.data.historical && item.deadline && item.deadline < today ? '已逾期' : '' }));
    const todoTotalPages = Math.max(1, Math.ceil(sortedTodos.length / perPage));
    const todoPage = Math.max(1, Math.min(todoTotalPages, this.data.todoPage));
    this.setData({ marketingReady: api.marketingReady(), displayLeads, leadPage, leadTotalPages, sortedTodos, todoPage, todoTotalPages, refreshing: false,
      pagedTodos: sortedTodos.slice((todoPage - 1) * perPage, todoPage * perPage) });
  },

  onTabSwitch(event) {
    const activeTab = event.currentTarget.dataset.tab;
    if (activeTab === 'leads' || activeTab === 'todos') this.setData({ activeTab });
  },
  onRefresh() { this.loadLists(); },
  onLeadSearchInput(event) { this.setData({ leadSearchText: event.detail.value, leadPage: 1 }); this.loadLists(); },
  onLeadView(event) {
    const view = event.currentTarget.dataset.view;
    if (!leadViews.some(item => item.key === view)) return;
    this.setData({ leadView: view, leadPage: 1 });
    this.loadLists();
  },
  onLeadPrev() { this.setData({ leadPage: this.data.leadPage - 1 }); this.loadLists(); },
  onLeadNext() { this.setData({ leadPage: this.data.leadPage + 1 }); this.loadLists(); },
  onLeadSearchConfirm() { this.loadLists(); },
  onTodoSearchInput(event) { this.setData({ todoSearchText: event.detail.value, todoPage: 1 }); this.loadLists(); },
  onTodoSearchConfirm() { this.loadLists(); },
  onTodoPrev() { this.setData({ todoPage: this.data.todoPage - 1 }); this.loadLists(); },
  onTodoNext() { this.setData({ todoPage: this.data.todoPage + 1 }); this.loadLists(); },

  onAdoptLead(event) {
    util.action(() => {
      const result = api.adoptLead(event.currentTarget.dataset.id);
      this.loadLists();
      util.toast(this.data.historical
        ? result.outcome === 'ADOPTED' ? '已添加核实待办' : '此线索已采纳'
        : result.outcome === 'ADOPTED' ? '已添加跟进待办' : '此线索已采纳');
    });
  },
  onIgnoreLead(event) {
    util.action(() => {
      api.ignoreLead(event.currentTarget.dataset.id);
      this.loadLists();
    });
  },
  onSourceTap(event) { util.action(() => api.navigate('intel', event.currentTarget.dataset.id)); },

  onProductTap(event) {
    const { name, leadId, matchId } = event.currentTarget.dataset;
    if (this.data.historical) return util.action(() => {
      this.onCloseProductInfo();
      const { lead, match } = api.leadMatch(leadId, matchId);
      const group = lead.groups.find(item => item.candidateIds.includes(match.id));
      const describe = items => items.map(item => item.name + (statusLabel(item.status) ? '（' + statusLabel(item.status) + '）' : '')).join('、');
      this.setData({ showProductInfo: true, productInfo: {
        ...match, leadId, statusText: statusLabel(match.status) || '待核',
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
        this.setData({ showEditForm: true, editLeadId: lead._id, editForm: lead.followUp || emptyFollowUp() });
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
  onSaveEdit() {
    util.action(() => {
      api.editLead({ id: this.data.editLeadId, ...this.data.editForm,
        ...(this.data.historical ? {} : { products: config.serviceOptions.filter(name => this.data.editProductMap[name]) }) });
      this.onCancelEdit();
      this.loadLists();
    });
  },

  onNewTodo() {
    this.setData({ showTodoForm: true, editTodoId: '', todoForm: emptyTodo(), todoSourceInvalidated: false });
  },
  onEditTodo(event) {
    util.action(() => {
      const item = api.getTodo(event.currentTarget.dataset.id);
      const todoForm = emptyTodo();
      for (const field of fields) todoForm[field] = item[field] || '';
      this.setData({ showTodoForm: true, editTodoId: item._id, todoForm, todoSourceInvalidated: Boolean(item.sourceInvalidated) });
    });
  },
  onFormInput(event) {
    const { f } = event.currentTarget.dataset;
    if (fields.includes(f)) {
      this.setData({ todoForm: { ...this.data.todoForm, [f]: event.detail.value } });
    }
  },
  onDateChange(event) { this.setData({ todoForm: { ...this.data.todoForm, deadline: event.detail.value } }); },
  onClearDeadline() { this.onDateChange({ detail: { value: '' } }); },
  onCancelForm() { this.setData({ showTodoForm: false, editTodoId: '', todoForm: emptyTodo(), todoSourceInvalidated: false }); },
  onSaveTodo() {
    util.action(() => {
      api.saveTodo({ id: this.data.editTodoId, ...this.data.todoForm });
      this.onCancelForm();
      this.loadLists();
    });
  },
  onToggleTodo(event) {
    util.action(() => {
      const item = api.getTodo(event.currentTarget.dataset.id);
      api.completeTodo(item._id, !item.completed);
      this.loadLists();
    });
  },
  onDeleteTodo(event) {
    const id = event.currentTarget.dataset.id;
    wx.showModal({ title: '删除待办', content: '确认删除这条待办？',
      success: result => {
        if (!result.confirm) return;
        util.action(() => { api.deleteTodo(id); this.loadLists(); });
      } });
  },
  stopPropagation() {}
});
