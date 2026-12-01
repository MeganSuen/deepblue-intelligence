'use strict';

const api = require('../../utils/api');
const config = require('../../utils/config');
const util = require('../../utils/util');

const perPage = 10;
const fields = ['title', 'targetOrg', 'deadline', 'location', 'remark'];
const emptyTodo = () => ({ title: '', targetOrg: '', deadline: '', location: '', remark: '' });

Page({
  data: {
    historical: api.historical,
    capsuleBottom: 64, headerHeight: 112, activeTab: 'leads', displayLeads: [], sortedTodos: [], pagedTodos: [],
    leadSearchText: '', todoSearchText: '', refreshing: false, todoPage: 1, todoTotalPages: 1,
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
    const displayLeads = api.listLeads().filter(item => [item.title, item.description].join(' ').toLowerCase().includes(leadQuery));
    const sortedTodos = api.listTodos()
      .filter(item => [item.title, item.targetOrg].join(' ').toLowerCase().includes(todoQuery))
      .sort((a, b) => Number(a.completed) - Number(b.completed) ||
        (a.deadline || '9999').localeCompare(b.deadline || '9999') || a._id.localeCompare(b._id))
      .map(item => ({ ...item, targetDisplay: item.targetOrg, createdDateText: item.createdAt,
        isExpired: !item.completed && !!item.deadline && item.deadline < api.date,
        countdownText: item.completed ? '已完成' : '' }));
    const todoTotalPages = Math.max(1, Math.ceil(sortedTodos.length / perPage));
    const todoPage = Math.max(1, Math.min(todoTotalPages, this.data.todoPage));
    this.setData({ displayLeads, sortedTodos, todoPage, todoTotalPages, refreshing: false,
      pagedTodos: sortedTodos.slice((todoPage - 1) * perPage, todoPage * perPage) });
  },

  onTabSwitch(event) {
    const activeTab = event.currentTarget.dataset.tab;
    if (activeTab === 'leads' || activeTab === 'todos') this.setData({ activeTab });
  },
  onRefresh() { this.loadLists(); },
  onLeadSearchInput(event) { this.setData({ leadSearchText: event.detail.value }); this.loadLists(); },
  onLeadSearchConfirm() { this.loadLists(); },
  onTodoSearchInput(event) { this.setData({ todoSearchText: event.detail.value, todoPage: 1 }); this.loadLists(); },
  onTodoSearchConfirm() { this.loadLists(); },
  onTodoPrev() { this.setData({ todoPage: this.data.todoPage - 1 }); this.loadLists(); },
  onTodoNext() { this.setData({ todoPage: this.data.todoPage + 1 }); this.loadLists(); },

  onAdoptLead(event) {
    util.action(() => {
      const result = api.adoptLead(event.currentTarget.dataset.id);
      this.loadLists();
      util.toast(result.outcome === 'ADOPTED' ? '已添加本地跟进待办' : '此样例已采纳');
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
    const name = event.currentTarget.dataset.name;
    if (config.serviceOptions.includes(name)) this.setData({ showProductInfo: true,
      productInfo: { name, desc: '此标签示意通用服务方向，用于本地演示。' } });
  },
  onCloseProductInfo() { this.setData({ showProductInfo: false }); },

  onEditLead(event) {
    util.action(() => {
      const lead = api.getLead(event.currentTarget.dataset.id);
      const editProductMap = {};
      for (const name of lead.products) editProductMap[name] = true;
      this.setData({ showEditForm: true, editLeadId: lead._id,
        editForm: { title: lead.title, description: lead.description, urgency: lead.urgency }, editProductMap });
    });
  },
  onEditFormInput(event) {
    const { f } = event.currentTarget.dataset;
    if (f === 'title' || f === 'description') this.setData({ editForm: { ...this.data.editForm, [f]: event.detail.value } });
  },
  onEditUrgency(event) {
    const urgency = event.currentTarget.dataset.u;
    if (['urgent', 'normal', 'watch'].includes(urgency)) this.setData({ editForm: { ...this.data.editForm, urgency } });
  },
  onEditProductToggle(event) {
    const name = event.currentTarget.dataset.p;
    if (config.serviceOptions.includes(name)) this.setData({ editProductMap: { ...this.data.editProductMap,
      [name]: !this.data.editProductMap[name] } });
  },
  onCancelEdit() { this.setData({ showEditForm: false, editLeadId: '' }); },
  onSaveEdit() {
    util.action(() => {
      api.editLead({ id: this.data.editLeadId, ...this.data.editForm,
        products: config.serviceOptions.filter(name => this.data.editProductMap[name]) });
      this.onCancelEdit();
      this.loadLists();
    });
  },

  onNewTodo() { this.setData({ showTodoForm: true, editTodoId: '', todoForm: emptyTodo() }); },
  onEditTodo(event) {
    util.action(() => {
      const item = api.getTodo(event.currentTarget.dataset.id);
      const todoForm = emptyTodo();
      for (const field of fields) todoForm[field] = item[field];
      this.setData({ showTodoForm: true, editTodoId: item._id, todoForm });
    });
  },
  onFormInput(event) {
    const { f } = event.currentTarget.dataset;
    if (fields.includes(f)) this.setData({ todoForm: { ...this.data.todoForm, [f]: event.detail.value } });
  },
  onDateChange(event) { this.setData({ todoForm: { ...this.data.todoForm, deadline: event.detail.value } }); },
  onCancelForm() { this.setData({ showTodoForm: false, editTodoId: '' }); },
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
    wx.showModal({ title: '删除本地待办', content: '删除当前演示中的这条待办？',
      success: result => {
        if (!result.confirm) return;
        util.action(() => { api.deleteTodo(id); this.loadLists(); });
      } });
  },
  stopPropagation() {}
});
