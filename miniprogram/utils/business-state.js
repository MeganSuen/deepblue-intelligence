'use strict';

const config = require('./config');
const { latestIntelDate, rankIntel } = require('./intel-ranking');
const review = require('./intel-review');
const { displayIntel, applyEnrichment, sourceLink } = require('./intel-enrichment');
const geography = require('./intel-geography');
const { readLegacyProjection, opportunityKey, eventCards } = require('./legacy-marketing');
const copy = value => JSON.parse(JSON.stringify(value));
const intelPageSize = 30;
const todoPolicyVersion = 2;
function createBusiness({ dataset, agent, storedEnrichment, storedLegacyMarketing, loadMarketing,
  preparedEnrichment, cityParks, rankingEvidence, clock = () => new Date() }) {
  const historical = dataset.mode === 'HISTORICAL';
  const liveBriefDates = new Set(dataset.liveBriefDates || []);
  const generatedBriefs = dataset.mode === 'SYNTHETIC' && Boolean(dataset.briefs);
  const browseIndustries = historical ? [...new Set([...config.industries, ...dataset.industryTags])] : config.industries;
  const briefDates = Object.freeze(historical || generatedBriefs ? Object.keys(dataset.briefs) : [dataset.date]);
  const historicalOperations = new Set([
    'settings', 'saveSettings', 'welcomeCompleted', 'completeWelcome', 'listIntel', 'intelPage', 'intelDetail', 'brief', 'briefSources', 'consumeIntelSelection',
    'marketingReady', 'listLeads', 'leadMatch', 'getLead', 'editLead', 'listTodos', 'adoptLead', 'ignoreLead', 'getTodo', 'saveTodo', 'completeTodo', 'deleteTodo',
    'intelAvailable', 'listFavorites', 'listReading', 'browsingStats', 'isFavorite', 'toggleFavorite', 'getStats', 'excludeTheme',
    'intelCopy', 'regionChoices', 'industryThemes', 'priorityIndustries',
    'hasUnreadIntel', 'pendingLeadIntelIds', 'consumeLeadIntelSelection',
    'consumeAgentIntel', 'consumeAgentLead', 'agentIntelQuote', 'storeAgentLead',
    'briefDate', 'selectBriefDate', 'operatorMode', 'setOperatorMode', 'reviewList', 'reviewDetail', 'submitReview'
  ]);
  const historicalLeadActions = new Set(['adoptLead', 'ignoreLead', 'getLead', 'editLead']);
  const todoFields = ['title', 'targetOrg', 'targetContact', 'deadline', 'location', 'remark'];
  const leadFields = ['title', 'remark', 'actionPlan', 'urgency'];
  const reviewOperations = new Set(['reviewList', 'reviewDetail', 'submitReview', 'excludeTheme']);
  const tabs = Object.freeze({ intel: '/pages/intel/intel', marketing: '/pages/marketing/marketing', profile: '/pages/profile/profile' });
  const pages = Object.freeze({ brief: '/pages/brief/brief', favorites: '/pages/favorites/favorites', about: '/pages/about/about' });
  let state;
  let reviewSession = 0;

  function readMarketing(visible) {
    try {
      const prepared = loadMarketing();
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
          products: products.map(match => match.name), knowledgeVersion: prepared.knowledge.knowledge_version,
          knowledgeManifest: prepared.knowledge.manifest_sha256, status: 'pending' };
      });
    } catch {
      return [];
    }
  }

  function today() {
    if (!historical) return dataset.date;
    const date = clock();
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(value => String(value).padStart(2, '0')).join('-');
  }

  function start() {
    agent.reset();
    const baseIntel = copy(dataset.intel).filter(item =>
      (!historical || item.admission === 'APPROVED_PRIVATE') &&
      !item.rejected && !item.isHidden && !item.isReverseExample && item.reviewStatus !== 'rejected');
    const { intel, priority, themes } = preparedEnrichment ? { intel: baseIntel, ...preparedEnrichment }
      : applyEnrichment(dataset, baseIntel, storedEnrichment, browseIndustries);
    const observed = geography.coverage(intel);
    const directory = cityParks ? geography.fromCityParks(cityParks)
      : historical && !preparedEnrichment ? geography.simulatorDirectory() : observed;
    const cities = [...new Set(['全国', ...directory.keys(), ...config.cities, ...[...observed.keys()].sort()])];
    const briefs = historical || generatedBriefs ? copy(dataset.briefs) : { [dataset.date]: copy(dataset.brief) };
    const visible = new Map(intel.map(item => [item._id, item]));
    if (historical || generatedBriefs) {
      for (const brief of Object.values(briefs)) enforceBriefVisibility(brief, visible);
    } else {
      briefs[dataset.date].stats = syntheticStats(briefs[dataset.date], intel);
    }
    const official = historical ? readMarketing(visible) : [];
    const archived = historical ? readLegacyProjection(dataset, storedLegacyMarketing, visible, official) : [];
    const leads = historical ? [...official.map(lead => ({ ...lead, origin: 'simbank' })), ...archived].map(lead => {
      const source = visible.get(lead.sourceIntelId);
      return { ...lead, subjectCompany: lead.subjectCompany || source.subjectCompany || '', city: source.city,
        district: source.district || '', park: lead.park || source.park || '' };
    }) : copy(dataset.leads);
    state = {
      intel, priority, themes, directory, cities, latestIntelDate: latestIntelDate(intel, rankingEvidence), briefs, ...review.initReview(intel, ++reviewSession),
      leads, marketingReady: !historical || leads.length > 0, todos: historical ? [] : copy(dataset.todos),
      settings: { city: '全国', district: '', parks: [], role: config.roles[0], industries: [], nickname: '' },
      briefDate: dataset.date, operator: false, welcomeCompleted: false, favorites: new Set(), read: new Map(),
      pendingIntel: null, pendingLeadIntel: null, pendingAgentIntel: null, pendingAgentLead: null, nextTodo: 1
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

  function refreshLiveBriefStats(date) {
    if (!liveBriefDates.has(date)) return;
    const rows = state.intel.filter(item => item.ingestedDate === date);
    const byCategory = Object.fromEntries(config.categories.map(category => [category, 0]));
    const counts = new Map();
    for (const item of rows) {
      byCategory[item.category]++;
      if (item.industries.length < 8) for (const industry of item.industries) {
        counts.set(industry, (counts.get(industry) || 0) + 1);
      }
    }
    const hotTracks = [...counts].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0))
      .slice(0, 5).map(([name, count]) => ({ name, count }));
    state.briefs[date].stats = { total: rows.length, byCategory, byIndustry: Object.fromEntries(counts), hotTracks };
  }

  function applyBriefRevision({ date, document, demotedId, origin }) {
    const item = demotedId && state.intel.find(row => row._id === demotedId);
    if (item) item.briefDemoted = true;
    const current = state.briefs[date];
    if (!current || !liveBriefDates.has(date)) return;
    if (dataset.liveBriefVersions?.[date] !== origin) {
      if (item) enforceBriefVisibility(current, new Map(state.intel.map(row => [row._id, row])));
      return;
    }
    state.briefs[date] = copy(document);
    state.briefs[date].unavailable ??= [];
    enforceBriefVisibility(state.briefs[date], new Map(state.intel.map(item => [item._id, item])));
  }

  function enforceBriefVisibility(brief, visible) {
    const selectable = (id, category) => {
      const item = visible.get(id);
      return item && item.ingestedDate === brief.date && item.category === category && !item.briefDemoted;
    };
    for (const category of config.categories) {
      const featured = brief.featured[category];
      const pool = generatedBriefs ? brief.pool[category]?.filter(id => selectable(id, category)) : brief.pool[category];
      if (generatedBriefs) {
        brief.unavailable ??= [];
        brief.pool[category] = pool || [];
      }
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

  function adoptedDeadline(hint) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(hint)) return day(hint);
    if (!/^(?:本周内?|本月内?|三个月内)$/.test(hint)) return '';
    const beijing = new Date(clock().getTime() + 8 * 60 * 60 * 1000);
    if (hint.startsWith('本周')) beijing.setUTCDate(beijing.getUTCDate() + 7);
    else {
      const adoptedDay = beijing.getUTCDate();
      beijing.setUTCDate(1);
      beijing.setUTCMonth(beijing.getUTCMonth() + (hint === '三个月内' ? 3 : 1));
      const lastDay = new Date(Date.UTC(beijing.getUTCFullYear(), beijing.getUTCMonth() + 1, 0)).getUTCDate();
      beijing.setUTCDate(Math.min(adoptedDay, lastDay));
    }
    return beijing.toISOString().slice(0, 10);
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

  function pendingLeadIntelIds() {
    if (!historical) return [];
    const visibleIds = new Set(state.intel.map(item => item._id));
    return [...new Set(state.leads.filter(lead => lead.status === 'pending' &&
      !lead.sourceInvalidated && visibleIds.has(lead.sourceIntelId)).map(lead => lead.sourceIntelId))];
  }

  function matchesSearch(item, query) {
    return [item.title, item.summary, ...item.industries, item.subjectCompany, item.district, item.park,
      item.source, ...(item.sources || []).map(source => source.name)].join(' ').toLowerCase().includes(query);
  }

  function recentReads() {
    const now = clock().getTime();
    const weekAgo = now - 7 * 86400000;
    return [...state.read].filter(([, at]) => at >= weekAgo && at <= now);
  }

  function browsingRows(ids, search) {
    const visible = new Map(state.intel.map(item => [item._id, item]));
    const query = clean(search, 100).toLowerCase();
    return ids.map(id => visible.get(id)).filter(item => item &&
      (!query || matchesSearch(item, query) || (item.detail || '').toLowerCase().includes(query)));
  }

  function viewIntel(item) {
    return { ...copy(displayIntel(item)), isRead: state.read.has(item._id), isFavorited: state.favorites.has(item._id) };
  }

  function filterIntel({ category = '全部', search = '', industry = '', theme = '' } = {}) {
    choose(category, ['全部', '只看重要', ...config.categories]);
    if (industry) choose(industry, browseIndustries);
    const query = clean(search, 100).toLowerCase();
    if (theme) choose(theme, state.themes.map(entry => entry.industry));
    const matches = state.intel.filter(item =>
      (category === '全部' || (category === '只看重要' ? item.importance === 'important' : item.category === category)) &&
      (!industry || item.industries.includes(industry)) &&
      (!theme || (item.industries.includes(theme) && item.themeExcluded !== true)) &&
      (!query || matchesSearch(item, query))
    );
    return geography.regionScope(matches, state.settings);
  }

  function rankedIntel(filters) {
    const { rows, regionFallback } = filterIntel(filters);
    return { rows: rankIntel(rows, state.settings, state.latestIntelDate, state.priority, state.directory, rankingEvidence), regionFallback };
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
    welcomeCompleted: () => state.welcomeCompleted,
    completeWelcome(patch) {
      if (state.welcomeCompleted) return;
      if (Object.keys(patch).some(key => !['nickname', 'role'].includes(key)) ||
          !clean(patch.nickname ?? state.settings.nickname, 20)) refuse('请填写昵称');
      operations.saveSettings(patch);
      state.welcomeCompleted = true;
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
    listIntel: filters => rankedIntel(filters).rows.map(viewIntel),
    intelPage({ page, ...filters }) {
      if (!Number.isSafeInteger(page) || page < 1) refuse('情报页码无效');
      const { rows, regionFallback } = rankedIntel(filters);
      const totalPages = Math.max(1, Math.ceil(rows.length / intelPageSize));
      const currentPage = Math.min(page, totalPages);
      const pageRows = rows.slice((currentPage - 1) * intelPageSize, currentPage * intelPageSize)
        .map(({ _id, category, city, importance, title, summary, source, publishDate }) => ({
          _id, category, city, importance, title, summary, source, publishDate,
          isRead: state.read.has(_id), isFavorited: state.favorites.has(_id)
        }));
      return { rows: pageRows, total: rows.length, totalPages, currentPage, pageSize: intelPageSize, regionFallback,
        hasUnreadIntel: rows.some(item => !state.read.has(item._id)) };
    },
    intelDetail({ id }) {
      const item = row(state.intel, id);
      if (!state.read.has(id)) state.read.set(id, clock().getTime());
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
      return browsingRows([...state.favorites].reverse(), search).map(viewIntel);
    },
    listReading({ search = '' }) {
      const newest = recentReads().sort(([, a], [, b]) => b - a);
      return browsingRows(newest.map(([id]) => id), search)
        .map(({ _id, category, city, importance, title, summary, source, publishDate }) => ({
          _id, category, city, importance, title, summary, source, publishDate,
          isRead: true, isFavorited: state.favorites.has(_id)
        }));
    },
    browsingStats() {
      return {
        readCount: browsingRows(recentReads().map(([id]) => id), '').length,
        favCount: browsingRows([...state.favorites], '').length
      };
    },
    isFavorite: ({ id }) => state.favorites.has(id),
    getStats() {
      return { readCount: recentReads().length, favCount: state.favorites.size };
    },
    toggleFavorite({ id }) {
      row(state.intel, id);
      if (state.favorites.delete(id)) return false;
      state.favorites.add(id);
      return true;
    },
    excludeTheme(input) {
      const { id, theme } = input;
      if (Object.keys(input).length !== 2 || !state.themes.some(item => item.industry === theme)) {
        refuse('产业热点参数有误');
      }
      const item = row(state.intel, id);
      if (!item.industries.includes(theme)) refuse('此情报不属于选中的产业热点');
      item.themeExcluded = true;
      return { excluded: true };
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
    reviewDetail(input) {
      const detail = review.reviewDetail(state, input);
      return copy({ ...detail, record: displayIntel(detail.record) });
    },
    submitReview(input) {
      const { ingestedDate } = state.reviewRecords.get(input.id) || {};
      state = review.applyReview(state, input, clock().toISOString(), config.categories);
      if (input.transition === 'rejected') {
        refreshLiveBriefStats(ingestedDate);
        agent.setReview([...state.reviews].filter(([, value]) => value.rejected).map(([id]) => id));
      }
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
    hasUnreadIntel: filters => filterIntel(filters).rows.some(item => !state.read.has(item._id)),
    pendingLeadIntelIds,
    consumeLeadIntelSelection() {
      const id = state.pendingLeadIntel;
      state.pendingLeadIntel = null;
      return pendingLeadIntelIds().includes(id) ? id : null;
    },
    consumeAgentIntel() {
      const id = state.pendingAgentIntel;
      state.pendingAgentIntel = null;
      return id ? state.intel.find(item => item._id === id)?._id ?? null : null;
    },
    agentIntelQuote({ id }) {
      const item = row(state.intel, id);
      return { _id: item._id, title: item.title, label: '情报' };
    },
    consumeAgentLead() {
      const id = state.pendingAgentLead;
      state.pendingAgentLead = null;
      const lead = state.leads.find(item => item._id === id && item.status === 'pending' && !item.sourceInvalidated);
      return lead ? { leadId: id, _id: lead.sourceIntelId, title: lead.title, label: '营销线索' } : null;
    },
    storeAgentLead(lead) {
      if (!historical || !agent.takeConfirmation(lead) || !/^live-[a-f0-9]{64}$/.test(lead._id) ||
          lead.knowledge?.package_id !== 'shanghai-tech-bank') refuse('此线索未通过本地确认');
      row(state.intel, lead.sourceIntelId);
      const same = state.leads.some(item => item._id === lead._id || item.sourceIntelId === lead.sourceIntelId);
      if (same) return;
      state.leads.push({ ...copy(lead), createdAt: clock().toISOString(), origin: 'agent', status: 'pending',
        knowledgeVersion: lead.knowledge.knowledge_version,
        knowledgeManifest: lead.knowledge.manifest_sha256 });
      state.marketingReady = true;
    },
    marketingReady: () => state.marketingReady,
    listLeads({ view = 'pending' }) {
      choose(view, historical ? ['pending', 'adopted', 'ignored'] : ['pending']);
      const leads = historical ? eventCards(state.leads, view)
        : state.leads.filter(item => item.status === 'pending' && !item.sourceInvalidated);
      const created = card => Math.max(...[card, ...(card.alternatives || [])]
        .map(lead => typeof lead.createdAt === 'string' ? Date.parse(lead.createdAt) || 0 : 0));
      return copy(leads.sort((a, b) => created(b) - created(a)));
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
    adoptLead({ id, legacyTodo = false }) {
      const lead = availableLead(id);
      if (lead.status === 'adopted') return { outcome: 'ALREADY_ADOPTED' };
      pendingLead(id);
      const group = pendingOpportunity(lead);
      const primary = group.find(item => item.origin === 'simbank') || lead;
      const followUp = lead.followUp || primary.followUp || group.find(item => item.followUp)?.followUp || {};
      const generated = lead.workflowVersion === 'two-stage-v2';
      const draftAction = generated || lead.workflowVersion === 'two-stage-v1' ? lead.actionSuggestion : '';
      // Previously persisted adoption events retain the title, remark and deadline they originally produced.
      const deadline = legacyTodo
        ? (lead.workflowVersion === 'two-stage-v1' && /^\d{4}-\d{2}-\d{2}$/.test(lead.deadlineHint) ? day(lead.deadlineHint) : '')
        : (generated ? adoptedDeadline(lead.deadlineHint) : '');
      const actionPlan = legacyTodo ? followUp.actionPlan || draftAction
        : followUp.actionPlan ?? (lead.actionSuggestion || primary.actionSuggestion || '');
      const title = followUp.title || (legacyTodo ? '核实跟进'
        : [lead.todoTitle, lead.title, primary.title].find(value => typeof value === 'string' && value.trim() && value.trim().length <= 100)?.trim() ||
          '跟进营销线索');
      const todo = historical ? {
        _id: 'follow-up-' + opportunityKey(lead), title, targetOrg: primary.subjectCompany,
        deadline, location: '', remark: [followUp.remark, actionPlan].filter(Boolean).join(' · '),
        products: copy(primary.products), sourceIntelId: primary.sourceIntelId, sourceTitle: primary.intelTitle,
        infoDate: primary.infoDate, origin: primary.origin, createdAt: today(), completed: false,
        ...(['simbank', 'agent'].includes(primary.origin) ? { knowledgeVersion: primary.knowledgeVersion,
          ...(primary.products.length ? { matchStatus: 'verify' } : {}),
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
      const { title, targetOrg = '', targetContact, deadline = '', location = '', remark = '' } = { ...existing, ...input };
      const patch = { title: needTitle(title, 100), targetOrg: clean(targetOrg, 80), deadline: day(deadline),
        location: clean(location, 80), remark: clean(remark, historical ? 603 : 300),
        ...(targetContact !== undefined && { targetContact: clean(targetContact, 80) }) };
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
    if (!state.operator) refuse('请先长按「我的设置」并启用运营管理');
  }

  function navigate(page, selection, date) {
    if ((page === 'agent' || page === 'agentLead') && date === undefined) {
      if (selection !== undefined && !historical) refuse('当前情报不可引用');
      const lead = page === 'agentLead' ? pendingLead(selection) : null;
      state.pendingAgentLead = lead?._id || null;
      state.pendingAgentIntel = lead || selection === undefined ? null : row(state.intel, selection)._id;
      return wx.navigateTo({ url: '/pages/agent/agent' });
    }
    if (typeof page === 'string' && selection === undefined && date === undefined &&
        Object.prototype.hasOwnProperty.call(pages, page)) return wx.navigateTo({ url: pages[page] });
    if (page === 'favorites' && selection === 'reading' && date === undefined) {
      return wx.navigateTo({ url: pages.favorites + '?mode=reading' });
    }
    if (page === 'review' && date === undefined) {
      requireOperator();
      const query = selection === undefined ? '' : '?id=' + encodeURIComponent(row(state.intel, selection)._id);
      return wx.navigateTo({ url: '/pages/review/review' + query });
    }
    if (page === 'source') {
      const category = choose(selection, config.categories);
      let url = '/pages/source/source?cat=' + encodeURIComponent(category);
      const datedBriefs = historical || generatedBriefs;
      const brief = state.briefs[choose(datedBriefs ? date : dataset.date, briefDates)];
      if (brief.reviewWithheld?.includes(category)) refuse('此分类因人工复核暂停展示');
      if (datedBriefs) {
        if (!brief.featured[category].length) refuse('此分类历史来源暂不可展示');
        url += '&date=' + encodeURIComponent(date);
      } else if (date !== undefined) {
        refuse('此选项不在本地演示范围内');
      }
      return wx.navigateTo({ url });
    }
    if (date !== undefined || typeof page !== 'string' || !Object.prototype.hasOwnProperty.call(tabs, page) ||
        (page !== 'intel' && page !== 'marketing' && selection !== undefined)) {
      refuse('此页面不在本地演示范围内');
    }
    if (page === 'intel') state.pendingIntel = selection === undefined ? null : row(state.intel, selection)._id;
    if (page === 'marketing') {
      if (selection !== undefined && !pendingLeadIntelIds().includes(selection)) refuse('暂无可查看的关联营销线索');
      state.pendingLeadIntel = selection ?? null;
    }
    return wx.switchTab({ url: tabs[page] });
  }

  function back() {
    if (getCurrentPages().length > 1) return wx.navigateBack({ delta: 1 });
    return navigate('intel');
  }

  start();
  return Object.freeze({
    start, request, navigate, back, today, date: dataset.date, mode: dataset.mode, historical, briefDates, applyBriefRevision,
    industryTags: Object.freeze(browseIndustries.slice()),
    rejected: () => [...state.reviews].filter(([, value]) => value.rejected).map(([id]) => id)
  });
}

function replayBusiness({ dataset, operations, official, legacy, cityParks, rankingEvidence }, entries, clock = () => new Date()) {
  let time, confirmed;
  const core = createBusiness({ dataset, preparedEnrichment: operations, loadMarketing: () => official,
    storedLegacyMarketing: legacy, cityParks, rankingEvidence, clock: () => time ? new Date(time) : clock(), agent: {
      reset() {}, setReview() {}, takeConfirmation: lead => lead === confirmed
    } });
  core.request('setOperatorMode', { enabled: true });
  function apply(operation, input, at) {
    time = at;
    try {
      if (operation === 'applyBriefRevision') return core.applyBriefRevision(input);
      if (operation === 'storeAgentLead') confirmed = input;
      if (operation === 'adoptLead') input = { id: input.id, legacyTodo: input.todoPolicy !== todoPolicyVersion };
      if (operation === 'submitReview') {
        const { session } = core.request('reviewDetail', { id: input.id, status: input.expectedState });
        input = { ...input, session };
      }
      return core.request(operation, input);
    } finally {
      confirmed = undefined;
      time = undefined;
    }
  }
  for (const entry of entries) apply(entry.operation, entry.input, entry.at);
  return { core, apply };
}

module.exports = { createBusiness, replayBusiness, todoPolicyVersion };
