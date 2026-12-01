'use strict';

const dataset = require('../demo-data/dataset');
const config = require('./config');
const { latestIntelDate, rankIntel } = require('./intel-ranking');
const copy = value => JSON.parse(JSON.stringify(value));
const historical = dataset.mode === 'HISTORICAL';
const browseIndustries = historical ? [...new Set([...config.industries, ...dataset.industryTags])] : config.industries;
const briefDates = Object.freeze(historical ? Object.keys(dataset.briefs) : [dataset.date]);
const historicalOperations = new Set([
  'settings', 'saveSettings', 'listIntel', 'intelDetail', 'brief', 'briefSources', 'consumeIntelSelection', 'listLeads', 'listTodos'
]);
const tabs = Object.freeze({ intel: '/pages/intel/intel', marketing: '/pages/marketing/marketing', profile: '/pages/profile/profile' });
let state;

function start() {
  const intel = copy(dataset.intel).filter(item => !historical || item.admission === 'APPROVED_PRIVATE');
  const briefs = historical ? copy(dataset.briefs) : { [dataset.date]: copy(dataset.brief) };
  if (historical) {
    const visible = new Map(intel.map(item => [item._id, item]));
    for (const brief of Object.values(briefs)) enforceBriefVisibility(brief, visible);
  }
  state = {
    intel, latestIntelDate: latestIntelDate(intel), briefs,
    leads: historical ? [] : copy(dataset.leads), todos: historical ? [] : copy(dataset.todos),
    settings: { city: '全国', role: config.roles[0], industries: [] }, read: new Set(), pendingIntel: null, nextTodo: 1
  };
}

function enforceBriefVisibility(brief, visible) {
  const selectable = (id, category) => {
    const item = visible.get(id);
    return item && item.ingestedDate === brief.date && item.category === category && !item.briefDemoted;
  };
  for (const category of config.categories) {
    const featured = brief.featured[category];
    const pool = brief.pool[category];
    if (!brief.synthCards[category] && !featured.length && !brief.briefBullets[category] && !pool?.length) continue;
    if (!brief.synthCards[category] || !featured.length || !featured.every(id => selectable(id, category)) ||
        (pool && (pool.some(id => !selectable(id, category)) || featured.some((id, index) => id !== pool[index])))) {
      brief.featured[category] = [];
      brief.pool[category] = null;
      brief.synthCards[category] = null;
      brief.briefBullets[category] = '';
      if (!brief.unavailable.includes(category)) brief.unavailable.push(category);
    }
  }
}

function refuse(message) {
  throw new Error(message);
}

function clean(value, limit) {
  if (typeof value !== 'string' || value.length > limit) refuse('输入有误，请检查表单');
  return value.trim();
}

function needTitle(value, limit = 80) {
  const title = clean(value, limit);
  if (!title) refuse('请输入标题');
  return title;
}

function day(value) {
  if (!value) return '';
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) refuse('请选择有效日期');
  const parsed = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) refuse('请选择有效日期');
  return value;
}

function choose(value, choices) {
  if (!choices.includes(value)) refuse('此选项不在本地演示范围内');
  return value;
}

function listChoices(values, choices, max) {
  if (!Array.isArray(values) || values.length > max || new Set(values).size !== values.length) refuse('选择数量有误');
  return values.map(value => choose(value, choices));
}

function row(rows, id) {
  const found = rows.find(item => item._id === id);
  if (!found) refuse('此本地记录不存在');
  return found;
}

function pendingLead(id) {
  const lead = row(state.leads, id);
  if (lead.status !== 'pending') refuse('此商机样例已处理');
  return lead;
}

function viewIntel(item) {
  return { ...copy(item), isRead: state.read.has(item._id) };
}

const operations = Object.freeze({
  settings: () => copy(state.settings),
  saveSettings(patch) {
    const allowed = ['city', 'role', 'industries'];
    if (Object.keys(patch).some(key => !allowed.includes(key))) refuse('此设置不可修改');
    const updated = copy(state.settings);
    if ('city' in patch) updated.city = choose(patch.city, config.cities);
    if ('role' in patch) updated.role = choose(patch.role, config.roles);
    if ('industries' in patch) {
      updated.industries = listChoices(patch.industries, config.industries, config.industryPreferenceLimit);
    }
    state.settings = updated;
    return copy(updated);
  },
  listIntel({ category = '全部', search = '', industry = '' }) {
    choose(category, ['全部', '只看重要', ...config.categories]);
    if (industry) choose(industry, browseIndustries);
    const query = clean(search, 100).toLowerCase();
    const city = state.settings.city;
    const matches = state.intel.filter(item =>
      (category === '全部' || (category === '只看重要' ? item.importance === 'important' : item.category === category)) &&
      (!industry || (item.industries.includes(industry) && (!historical || !item.themeExcluded))) &&
      (city === '全国' || item.city === '全国' || item.city === city) &&
      (!query || [item.title, item.summary, ...item.industries].join(' ').toLowerCase().includes(query))
    );
    return rankIntel(matches, state.settings, state.latestIntelDate).map(viewIntel);
  },
  intelDetail({ id }) {
    const item = row(state.intel, id);
    state.read.add(id);
    return viewIntel(item);
  },
  brief({ date = dataset.date }) {
    const output = copy(state.briefs[choose(date, briefDates)]);
    if (historical) return output;
    const byCategory = {};
    const byIndustry = {};
    for (const category of config.categories) byCategory[category] = output.featured[category].length;
    for (const item of state.intel) {
      for (const name of item.industries) byIndustry[name] = (byIndustry[name] || 0) + 1;
    }
    output.stats = { total: state.intel.length, byCategory,
      hotTracks: Object.keys(byIndustry).sort((a, b) => byIndustry[b] - byIndustry[a] || a.localeCompare(b)).slice(0, 5)
        .map(name => ({ name, count: byIndustry[name] })) };
    return output;
  },
  briefSources({ category, date = dataset.date }) {
    const brief = state.briefs[choose(date, briefDates)];
    return brief.featured[choose(category, config.categories)].map(id => viewIntel(row(state.intel, id)));
  },
  consumeIntelSelection() {
    const id = state.pendingIntel;
    state.pendingIntel = null;
    return id;
  },
  listLeads: () => copy(state.leads.filter(item => item.status === 'pending')),
  getLead: ({ id }) => copy(pendingLead(id)),
  editLead({ id, title, description, urgency, products }) {
    const item = pendingLead(id);
    const patch = { title: needTitle(title), description: clean(description, 500),
      urgency: choose(urgency, ['urgent', 'normal', 'watch']), products: listChoices(products, config.serviceOptions, 5) };
    Object.assign(item, patch);
    return copy(item);
  },
  ignoreLead({ id }) {
    pendingLead(id).status = 'ignored';
  },
  adoptLead({ id }) {
    const lead = row(state.leads, id);
    if (lead.status === 'adopted') return { outcome: 'ALREADY_ADOPTED' };
    pendingLead(id);
    const todo = {
      _id: 'follow-up-' + id, title: '跟进：' + lead.title, targetOrg: lead.subjectCompany, deadline: lead.deadline,
      location: '', remark: lead.description, products: copy(lead.products), sourceIntelId: lead.sourceIntelId,
      sourceTitle: lead.intelTitle, createdAt: dataset.date, completed: false
    };
    state.todos.push(todo);
    lead.status = 'adopted';
    return { outcome: 'ADOPTED', todoId: todo._id };
  },
  listTodos: () => copy(state.todos),
  getTodo: ({ id }) => copy(row(state.todos, id)),
  saveTodo({ id, title, targetOrg, deadline, location, remark }) {
    const patch = { title: needTitle(title, 100), targetOrg: clean(targetOrg, 80), deadline: day(deadline),
      location: clean(location, 80), remark: clean(remark, 300) };
    if (id) return copy(Object.assign(row(state.todos, id), patch));
    const item = { ...patch, _id: 'manual-' + state.nextTodo++, completed: false, products: [],
      sourceIntelId: '', sourceTitle: '', createdAt: dataset.date };
    state.todos.push(item);
    return copy(item);
  },
  completeTodo({ id, completed }) {
    if (typeof completed !== 'boolean') refuse('完成状态有误');
    row(state.todos, id).completed = completed;
  },
  deleteTodo({ id }) {
    row(state.todos, id);
    state.todos = state.todos.filter(item => item._id !== id);
  }
});

function request(operation, input = {}) {
  if (typeof operation !== 'string' || !Object.prototype.hasOwnProperty.call(operations, operation)) refuse('此操作尚未接入本地演示');
  if (historical && !historicalOperations.has(operation)) refuse('历史商机工作流尚未接入');
  if (!input || Object.getPrototypeOf(input) !== Object.prototype) refuse('操作参数有误');
  return operations[operation](input);
}

function navigate(page, selection, date) {
  if (page === 'brief' && selection === undefined && date === undefined) return wx.navigateTo({ url: '/pages/brief/brief' });
  if (page === 'source') {
    const category = choose(selection, config.categories);
    let url = '/pages/source/source?cat=' + encodeURIComponent(category);
    if (historical) {
      const brief = state.briefs[choose(date, briefDates)];
      if (!brief.featured[category].length) refuse('此分类历史来源暂不可展示');
      url += '&date=' + encodeURIComponent(date);
    } else if (date !== undefined) {
      refuse('此选项不在本地演示范围内');
    }
    return wx.navigateTo({ url });
  }
  if (date !== undefined || typeof page !== 'string' || !Object.prototype.hasOwnProperty.call(tabs, page) || (page !== 'intel' && selection !== undefined)) {
    refuse('此页面不在本地演示范围内');
  }
  if (page === 'intel') state.pendingIntel = selection === undefined ? null : row(state.intel, selection)._id;
  return wx.switchTab({ url: tabs[page] });
}

function back() {
  if (getCurrentPages().length > 1) return wx.navigateBack({ delta: 1 });
  return navigate('intel');
}

start();
module.exports = Object.freeze({
  start, request, navigate, back, date: dataset.date, mode: dataset.mode, historical, briefDates,
  industryTags: Object.freeze(browseIndustries.slice())
});
