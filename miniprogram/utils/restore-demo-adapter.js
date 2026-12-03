'use strict';

const dataset = require('../demo-data/dataset');
const config = require('./config');
const { latestIntelDate, rankIntel } = require('./intel-ranking');
const review = require('./intel-review');
const { applyEnrichment, sourceLink } = require('./intel-enrichment');
const geography = require('./intel-geography');
const { readLegacyProjection, opportunityKey, eventCards } = require('./legacy-marketing');
const copy = value => JSON.parse(JSON.stringify(value));
const historical = dataset.mode === 'HISTORICAL';
const browseIndustries = historical ? [...new Set([...config.industries, ...dataset.industryTags])] : config.industries;
const storedEnrichment = (() => {
  try { return require('../demo-data/active-enrichment'); } catch { return null; }
})();
const storedLegacyMarketing = (() => {
  try { return require('../demo-data/active-legacy-marketing'); } catch { return null; }
})();
const briefDates = Object.freeze(historical ? Object.keys(dataset.briefs) : [dataset.date]);
const historicalOperations = new Set([
  'settings', 'saveSettings', 'listIntel', 'intelDetail', 'brief', 'briefSources', 'consumeIntelSelection',
  'marketingReady', 'listLeads', 'leadMatch', 'getLead', 'editLead', 'listTodos', 'adoptLead', 'ignoreLead', 'getTodo', 'saveTodo', 'completeTodo', 'deleteTodo',
  'intelAvailable', 'listFavorites', 'isFavorite', 'toggleFavorite',
  'intelCopy', 'regionChoices', 'industryThemes', 'priorityIndustries',
  'briefDate', 'selectBriefDate', 'operatorMode', 'setOperatorMode', 'reviewList', 'reviewDetail', 'submitReview'
]);
const historicalLeadActions = new Set(['adoptLead', 'ignoreLead', 'getLead', 'editLead']);
const todoFields = ['title', 'targetOrg', 'deadline', 'location', 'remark'];
const leadFields = ['title', 'remark', 'actionPlan', 'urgency'];
const reviewOperations = new Set(['reviewList', 'reviewDetail', 'submitReview']);
const tabs = Object.freeze({ intel: '/pages/intel/intel', marketing: '/pages/marketing/marketing', profile: '/pages/profile/profile' });
const pages = Object.freeze({ brief: '/pages/brief/brief', favorites: '/pages/favorites/favorites', about: '/pages/about/about' });
let state;
let reviewSession = 0;

function readMarketing(visible) {
  try {
    const prepared = require('../demo-data/active-marketing');
    if (prepared?.mode !== 'HISTORICAL' || prepared.datasetVersion !== dataset.version ||
      prepared.knowledge?.package_id !== 'shanghai-tech-bank' || typeof prepared.knowledge.knowledge_version !== 'string' ||
      !Array.isArray(prepared.leads) || !prepared.leads.length) return [];
    const ids = new Set();
    return prepared.leads.map(lead => {
      const intel = visible.get(lead.sourceIntelId);
      if (!intel || typeof lead._id !== 'string' || ids.has(lead._id) ||
        !['subject', 'transaction', 'project', 'purpose'].every(key => typeof lead.scope?.[key] === 'string' && lead.scope[key]) ||
        !day(lead.assessedAt) || !Array.isArray(lead.matches) || !Array.isArray(lead.groups) ||
        !lead.matches.every(match => ['verify', 'excluded', 'research_only'].includes(match.status) &&
          [match.id, match.name, match.ruleId, match.reason, match.nextAction].every(value => typeof value === 'string' && value) &&
          ['signals', 'pending', 'commonPending', 'ruleIds', 'sourceIds', 'alternatives', 'handoffs', 'relations'].every(key => Array.isArray(match[key])))) {
        throw new Error('历史匹配数据无效');
      }
      ids.add(lead._id);
      const products = lead.matches.filter(match => match.status === 'verify');
      const projectGroups = lead.groups.flatMap(group => group.candidateIds);
      if (!products.length || new Set(projectGroups).size !== products.length ||
        projectGroups.length !== products.length || !products.every(match => projectGroups.includes(match.id))) {
        throw new Error('历史匹配分组无效');
      }
      return { ...copy(lead), title: lead.scope.transaction, subjectCompany: lead.scope.subject, description: intel.summary,
        intelTitle: intel.title, infoDate: intel.publishDate, sourceNames: intel.sources.map(row => row.name),
        products: products.map(match => match.name), knowledgeVersion: prepared.knowledge.knowledge_version, status: 'pending' };
    });
  } catch {
    return [];
  }
}

function today() {
  if (!historical) return dataset.date;
  const date = new Date();
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(value => String(value).padStart(2, '0')).join('-');
}

function start() {
  const baseIntel = copy(dataset.intel).filter(item =>
    (!historical || item.admission === 'APPROVED_PRIVATE') &&
    !item.rejected && !item.isHidden && !item.isReverseExample && item.reviewStatus !== 'rejected');
  const { intel, priority, themes } = applyEnrichment(dataset, baseIntel, storedEnrichment, browseIndustries);
  const directory = geography.coverage(intel);
  const cities = [...new Set([...config.cities, ...[...directory.keys()].sort()])];
  const briefs = historical ? copy(dataset.briefs) : { [dataset.date]: copy(dataset.brief) };
  const visible = new Map(intel.map(item => [item._id, item]));
  if (historical) {
    for (const brief of Object.values(briefs)) enforceBriefVisibility(brief, visible);
  } else {
    briefs[dataset.date].stats = syntheticStats(briefs[dataset.date], intel);
  }
  const official = historical ? readMarketing(visible) : [];
  const archived = historical ? readLegacyProjection(dataset, storedLegacyMarketing, visible, official) : [];
  const leads = historical ? [...official.map(lead => ({ ...lead, origin: 'simbank' })), ...archived].map(lead => {
    const source = visible.get(lead.sourceIntelId);
    return { ...lead, subjectCompany: lead.subjectCompany || source.subjectCompany || '', city: source.city,
      district: source.district || '', park: lead.park || source.park || '',
      chainHits: source.chainHits || [], sasacHits: source.sasacHits || [] };
  }) : copy(dataset.leads);
  state = {
    intel, priority, themes, directory, cities, latestIntelDate: latestIntelDate(intel), briefs, ...review.initReview(intel, ++reviewSession),
    leads, marketingReady: !historical || leads.length > 0, todos: historical ? [] : copy(dataset.todos),
    settings: { city: '全国', district: '', parks: [], role: config.roles[0], industries: [], nickname: '' },
    briefDate: dataset.date, operator: false, favorites: new Set(), read: new Set(), pendingIntel: null, nextTodo: 1
  };
}

function syntheticStats(brief, intel) {
  const byCategory = Object.fromEntries(config.categories.map(category => [category, brief.featured[category].length]));
  const byIndustry = {};
  for (const item of intel) {
    for (const name of item.industries) byIndustry[name] = (byIndustry[name] || 0) + 1;
  }
  return { total: intel.length, byCategory,
    hotTracks: Object.keys(byIndustry).sort((a, b) => byIndustry[b] - byIndustry[a] || a.localeCompare(b)).slice(0, 5)
      .map(name => ({ name, count: byIndustry[name] })) };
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

function availableLead(id) {
  const lead = row(state.leads, id);
  if (lead.sourceInvalidated || (historical && !state.intel.some(item => item._id === lead.sourceIntelId))) {
    refuse('此线索来源已剔除');
  }
  return lead;
}

function pendingLead(id) {
  const lead = availableLead(id);
  if (lead.status !== 'pending') refuse(historical ? '此历史线索已处理' : '此商机样例已处理');
  return lead;
}

function pendingOpportunity(lead) {
  const key = opportunityKey(lead);
  return state.leads.filter(item => item.status === 'pending' && !item.sourceInvalidated && opportunityKey(item) === key);
}

function matchesSearch(item, query) {
  return [item.title, item.summary, ...item.industries, item.subjectCompany, item.district, item.park,
    item.source, ...(item.sources || []).map(source => source.name)].join(' ').toLowerCase().includes(query);
}

function viewIntel(item) {
  return { ...copy(item), isRead: state.read.has(item._id), isFavorited: state.favorites.has(item._id) };
}

function viewTodo(todo) {
  return copy(todo.sourceInvalidated ? { ...todo, products: [], sourceTitle: '' } : todo);
}

const operations = Object.freeze({
  settings: () => copy(state.settings),
  saveSettings(patch) {
    const allowed = ['city', 'district', 'parks', 'role', 'industries', 'nickname'];
    if (Object.keys(patch).some(key => !allowed.includes(key))) refuse('此设置不可修改');
    const updated = copy(state.settings);
    if ('city' in patch && patch.city !== updated.city) {
      updated.city = choose(patch.city, state.cities);
      updated.district = '';
      updated.parks = [];
    }
    if ('district' in patch && patch.district !== updated.district) {
      updated.district = choose(patch.district, ['', ...geography.choices(state.directory, updated.city).districts]);
      updated.parks = [];
    }
    if ('parks' in patch) {
      const { parks } = geography.choices(state.directory, updated.city, updated.district);
      updated.parks = listChoices(patch.parks, parks, parks.length);
    }
    if ('role' in patch) updated.role = choose(patch.role, config.roles);
    if ('nickname' in patch) updated.nickname = clean(patch.nickname, 20);
    if ('industries' in patch) {
      updated.industries = listChoices(patch.industries, config.industries, config.industryPreferenceLimit);
    }
    state.settings = updated;
    return copy(updated);
  },
  regionChoices() {
    const { city, district } = state.settings;
    return { cities: state.cities.slice(), ...geography.choices(state.directory, city, district) };
  },
  industryThemes: () => copy(state.themes),
  priorityIndustries() {
    requireOperator();
    return Object.entries(state.priority).map(([industry, weight]) => ({ industry, weight }));
  },
  listIntel({ category = '全部', search = '', industry = '', theme = '' }) {
    choose(category, ['全部', '只看重要', ...config.categories]);
    if (industry) choose(industry, browseIndustries);
    const query = clean(search, 100).toLowerCase();
    if (theme) choose(theme, state.themes.map(entry => entry.industry));
    const matches = state.intel.filter(item =>
      (category === '全部' || (category === '只看重要' ? item.importance === 'important' : item.category === category)) &&
      (!industry || item.industries.includes(industry)) &&
      (!theme || (item.industries.includes(theme) && item.themeExcluded !== true)) &&
      geography.matchesRegion(item, state.settings) &&
      (!query || matchesSearch(item, query))
    );
    return rankIntel(matches, state.settings, state.latestIntelDate, state.priority).map(viewIntel);
  },
  intelDetail({ id }) {
    const item = row(state.intel, id);
    state.read.add(id);
    return viewIntel(item);
  },
  intelCopy({ id, kind }) {
    const item = row(state.intel, id);
    if (kind === 'source') {
      const link = sourceLink(item.originalUrl);
      if (!link) refuse('暂无原文链接');
      return link;
    }
    if (kind !== 'content') refuse('复制类型无效');
    return [item.title, [item.source, item.publishDate].filter(Boolean).join(' · '),
      item.detail || item.summary, item.analysis && '【AI 分析，仅供参考】\n' + item.analysis].filter(Boolean).join('\n\n');
  },
  intelAvailable: ({ id }) => state.intel.some(item => item._id === id),
  listFavorites({ search = '' }) {
    const query = clean(search, 100).toLowerCase();
    const visible = new Map(state.intel.map(item => [item._id, item]));
    return [...state.favorites].reverse().map(id => visible.get(id))
      .filter(item => item && (!query || (matchesSearch(item, query) || (item.detail || '').toLowerCase().includes(query))))
      .map(viewIntel);
  },
  isFavorite: ({ id }) => state.favorites.has(id),
  toggleFavorite({ id }) {
    row(state.intel, id);
    if (state.favorites.delete(id)) return false;
    state.favorites.add(id);
    return true;
  },
  operatorMode: () => state.operator,
  setOperatorMode({ enabled }) {
    if (typeof enabled !== 'boolean') refuse('运营模式设置无效');
    if (state.operator !== enabled) {
      state.operator = enabled;
      state.reviewSession = ++reviewSession;
    }
  },
  reviewList: filters => review.listReview(state, filters),
  reviewDetail: input => copy(review.reviewDetail(state, input)),
  submitReview(input) {
    state = review.applyReview(state, input, new Date().toISOString(), config.categories);
  },
  brief: ({ date = dataset.date }) => copy(state.briefs[choose(date, briefDates)]),
  briefDate: () => state.briefDate,
  selectBriefDate({ date }) { state.briefDate = choose(date, briefDates); },
  briefSources({ category, date = dataset.date }) {
    const brief = state.briefs[choose(date, briefDates)];
    return brief.featured[choose(category, config.categories)].map(id => viewIntel(row(state.intel, id)));
  },
  consumeIntelSelection() {
    const id = state.pendingIntel;
    state.pendingIntel = null;
    return id;
  },
  marketingReady: () => state.marketingReady,
  listLeads({ view = 'pending' }) {
    choose(view, historical ? ['pending', 'adopted', 'ignored'] : ['pending']);
    const leads = historical ? eventCards(state.leads, view)
      : state.leads.filter(item => item.status === 'pending' && !item.sourceInvalidated);
    return copy(leads);
  },
  leadMatch({ id, matchId }) {
    const lead = pendingLead(id);
    const match = lead.matches?.find(item => item.id === matchId);
    if (!match) refuse('此本地匹配不存在');
    return copy({ lead, match });
  },
  getLead: ({ id }) => copy(pendingLead(id)),
  editLead(input) {
    const { id, title, description, urgency, products, remark, actionPlan } = input;
    const item = pendingLead(id);
    if (historical) {
      if (Object.keys(input).some(key => key !== 'id' && !leadFields.includes(key))) refuse('只可修改人工跟进内容');
      item.followUp = { title: clean(title, 80), remark: clean(remark, 300), actionPlan: clean(actionPlan, 300),
        urgency: choose(urgency, ['', 'urgent', 'normal', 'watch']) };
    } else {
      const patch = { title: needTitle(title), description: clean(description, 500),
        urgency: choose(urgency, ['urgent', 'normal', 'watch']), products: listChoices(products, config.serviceOptions, 5) };
      Object.assign(item, patch);
    }
    return copy(item);
  },
  ignoreLead({ id }) {
    const lead = pendingLead(id);
    for (const item of pendingOpportunity(lead)) item.status = 'ignored';
  },
  adoptLead({ id }) {
    const lead = availableLead(id);
    if (lead.status === 'adopted') return { outcome: 'ALREADY_ADOPTED' };
    pendingLead(id);
    const group = pendingOpportunity(lead);
    const primary = group.find(item => item.origin === 'simbank') || lead;
    const followUp = lead.followUp || primary.followUp || group.find(item => item.followUp)?.followUp || {};
    const todo = historical ? {
      _id: 'follow-up-' + opportunityKey(lead), title: followUp.title || '核实跟进', targetOrg: primary.subjectCompany,
      deadline: '', location: '', remark: [followUp.remark, followUp.actionPlan].filter(Boolean).join(' · '),
      products: copy(primary.products), sourceIntelId: primary.sourceIntelId, sourceTitle: primary.intelTitle,
      infoDate: primary.infoDate, origin: primary.origin, createdAt: today(), completed: false,
      ...(primary.origin === 'simbank' ? { knowledgeVersion: primary.knowledgeVersion, matchStatus: 'verify',
        productIds: primary.matches.filter(match => match.status === 'verify').map(match => match.id) } : {})
    } : {
      _id: 'follow-up-' + id, title: '跟进：' + lead.title, targetOrg: lead.subjectCompany, deadline: lead.deadline,
      location: '', remark: lead.description, products: copy(lead.products), sourceIntelId: lead.sourceIntelId,
      sourceTitle: lead.intelTitle, createdAt: dataset.date, completed: false
    };
    state.todos.push(todo);
    for (const item of group) item.status = 'adopted';
    return { outcome: 'ADOPTED', todoId: todo._id };
  },
  listTodos: () => state.todos.map(viewTodo),
  getTodo: ({ id }) => viewTodo(row(state.todos, id)),
  saveTodo(input) {
    const { id } = input;
    if (Object.keys(input).some(key => key !== 'id' && !todoFields.includes(key))) refuse('只可修改待办表单内容');
    const existing = id ? row(state.todos, id) : null;
    const { title, targetOrg = '', deadline = '', location = '', remark = '' } = { ...existing, ...input };
    const patch = { title: needTitle(title, 100), targetOrg: clean(targetOrg, 80), deadline: day(deadline),
      location: clean(location, 80), remark: clean(remark, historical ? 603 : 300) };
    if (existing) return viewTodo(Object.assign(existing, patch));
    const item = { ...patch, _id: 'manual-' + state.nextTodo++, origin: 'manual',
      completed: false, products: [], sourceIntelId: '', sourceTitle: '', createdAt: today() };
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
  if (historical && (!historicalOperations.has(operation) || (!state.marketingReady && historicalLeadActions.has(operation)))) {
    refuse('历史营销数据尚未接入或未准备好');
  }
  if (!input || Object.getPrototypeOf(input) !== Object.prototype) refuse('操作参数有误');
  if (reviewOperations.has(operation)) requireOperator();
  return operations[operation](input);
}

function requireOperator() {
  if (!state.operator) refuse('请先在关于说明启用运营演示');
}

function navigate(page, selection, date) {
  if (typeof page === 'string' && selection === undefined && date === undefined &&
      Object.prototype.hasOwnProperty.call(pages, page)) return wx.navigateTo({ url: pages[page] });
  if (page === 'review' && date === undefined) {
    requireOperator();
    const query = selection === undefined ? '' : '?id=' + encodeURIComponent(row(state.intel, selection)._id);
    return wx.navigateTo({ url: '/pages/review/review' + query });
  }
  if (page === 'source') {
    const category = choose(selection, config.categories);
    let url = '/pages/source/source?cat=' + encodeURIComponent(category);
    const brief = state.briefs[choose(historical ? date : dataset.date, briefDates)];
    if (brief.reviewWithheld?.includes(category)) refuse('此分类因人工复核暂停展示');
    if (historical) {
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
  start, request, navigate, back, today, date: dataset.date, mode: dataset.mode, historical, briefDates,
  industryTags: Object.freeze(browseIndustries.slice())
});
