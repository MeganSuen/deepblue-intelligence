'use strict';

const local = require('./restore-demo-adapter');
const transport = require('./agent-transport');
const { replayBusiness } = require('./business-state');
const remoteWrites = new Set(['intelDetail', 'saveSettings', 'completeWelcome', 'toggleFavorite', 'selectBriefDate', 'submitReview',
  'editLead', 'adoptLead', 'ignoreLead', 'saveTodo', 'completeTodo', 'deleteTodo', 'briefDemote', 'briefRecompute', 'excludeTheme']);
let replica, connectingMobile, applied = 0, profileEpoch = 0, pending = Promise.resolve(), sequence = 0;
let mobileMessage = '正在验证微信身份并加载云端资料…';
const commands = new Map();
const current = () => replica?.core || local;
const mobileDataMessage = () => transport.mobileEnabled ? mobileMessage : '';
const canOperate = () => replica || transport.mobileEnabled
  ? replica?.canOperate === true && !mobileDataMessage() : true;
const operatorMode = () => canOperate() && (replica ? replica.operator : local.request('operatorMode'));
const monitorAvailable = () => operatorMode() && replica?.monitorAvailable === true;
const isOperationalBrief = date => replica?.liveBriefDates?.includes(date) === true;

function requireOperator() {
  if (!operatorMode()) throw new Error('请先长按「我的设置」并启用运营管理');
}

function setOperatorMode(enabled) {
  if (!canOperate()) return false;
  if (!replica) return local.request('setOperatorMode', { enabled });
  replica.operator = enabled === true;
}

async function connectDevtoolsPreview() {
  if (replica) return true;
  if (!transport.openDevtoolsPreview()) return false;
  return bootstrap();
}

async function bootstrap() {
  const snapshot = await transport.business(transport.mobileEnabled ? 'bootstrapPaged' : 'previewBootstrap');
  const isolatedBrief = !transport.mobileEnabled && snapshot?.isolatedBrief === true && snapshot?.dataset?.mode === 'SYNTHETIC';
  if ((!isolatedBrief && snapshot?.dataset?.mode !== 'HISTORICAL') || !Array.isArray(snapshot.events) ||
      (transport.mobileEnabled && !snapshot.cityParks)) throw new Error('云端情报暂不可用');
  if (!replica) profileEpoch++;
  replica = { ...replayBusiness(snapshot, snapshot.events), canOperate: snapshot.canOperate === true, operator: false, isolatedBrief,
    monitorAvailable: (isolatedBrief || transport.mobileEnabled) && snapshot.monitorAvailable === true,
    operationalRevision: snapshot.operationalRevision, briefManagement: snapshot.briefManagement === true,
    liveBriefDates: snapshot.dataset.liveBriefDates };
  applied = snapshot.events.length;
  if (replica.core.rejected().length) transport.setReview(replica.core.rejected());
  return true;
}

function connectMobile() {
  if (!connectingMobile) {
    if (!replica) mobileMessage = '正在验证微信身份并加载云端资料…';
    const operation = (replica ? pending.then(refreshEvents).then(() => false) : bootstrap()).then(connected => {
      mobileMessage = '';
      return connected;
    }).catch(error => {
      if (replica) replica.operator = false;
      mobileMessage = {
        MOBILE_LOGIN_UNAVAILABLE: '微信身份验证暂不可用，请稍后重试。',
        MOBILE_AUTH_REQUIRED: '当前微信身份未获得有效体验授权。',
        SERVICE_UNAVAILABLE: '无法连接云端服务，请检查网络后重试。'
      }[error.code] || '云端资料加载失败，请稍后重试。';
      throw error;
    })
      .finally(() => { if (connectingMobile === operation) connectingMobile = null; });
    connectingMobile = operation;
  }
  return connectingMobile;
}

function disconnectMobile() {
  if (!replica) return false;
  replica = null;
  applied = 0;
  commands.clear();
  transport.reset();
  return true;
}

async function refreshEvents() {
  const active = replica;
  if (active.isolatedBrief) {
    const snapshot = await transport.business('previewBootstrap');
    if (active !== replica || snapshot?.isolatedBrief !== true || snapshot.dataset?.mode !== 'SYNTHETIC') {
      throw new Error('简报预览会话已变更');
    }
    const date = active.core.request('briefDate');
    const role = active.core.request('settings').role;
    Object.assign(active, replayBusiness(snapshot, []), { canOperate: snapshot.canOperate === true,
      monitorAvailable: snapshot.monitorAvailable === true });
    if (active.core.briefDates.includes(date)) active.core.request('selectBriefDate', { date });
    active.core.request('saveSettings', { role });
    return;
  }
  if (transport.mobileEnabled && Number.isSafeInteger(active.operationalRevision)) {
    const version = await transport.business('operationalRevision');
    if (active !== replica) throw new Error('体验会话已变更，请重新操作');
    if (version !== active.operationalRevision) {
      await bootstrap();
      replica.operator = active.operator && replica.canOperate;
      return;
    }
  }
  const before = active.core.rejected().join(',');
  const events = await transport.business('previewEvents');
  if (active !== replica || !Array.isArray(events) || events.length < applied) throw new Error('业务数据已变更，请重新打开体验');
  for (const event of events.slice(applied)) {
    replica.apply(event.operation, event.input, event.at);
    applied++;
  }
  const rejected = replica.core.rejected();
  if (before !== rejected.join(',')) transport.setReview(rejected);
}

function request(operation, input) {
  if (mobileDataMessage() && (remoteWrites.has(operation) || operation === 'storeAgentLead')) {
    return Promise.reject(new Error(mobileMessage));
  }
  if (!replica) return local.request(operation, input);
  if (replica.isolatedBrief) {
    if (['reviewList', 'reviewDetail'].includes(operation)) return transport.business(operation, input);
    if (['selectBriefDate', 'saveSettings', 'intelDetail'].includes(operation)) return replica.core.request(operation, input);
  }
  if (operation === 'reviewDetail') {
    return { ...replica.core.request(operation, input), session: transport.sessionId() };
  }
  if (!remoteWrites.has(operation) && operation !== 'storeAgentLead') return replica.core.request(operation, input);
  const active = replica;
  const work = pending.then(async () => {
    if (active !== replica) throw new Error('体验会话已变更，请重新操作');
    if (operation === 'storeAgentLead') {
      if (!transport.takeConfirmation(input)) throw new Error('此商机未通过确认');
      return refreshEvents();
    }
    const intent = JSON.stringify([operation, input]);
    const command = commands.get(intent) || [Date.now(), ++sequence, Math.random().toString(36).slice(2)].join('-');
    commands.set(intent, command);
    try {
      const result = await transport.business(operation, input, command);
      await refreshEvents();
      commands.delete(intent);
      if (['briefDemote', 'briefRecompute'].includes(operation) && result?.status !== 'SAVED') {
        throw new Error(result?.status === 'PENDING' ? '简报重算尚未获准或仍在处理' : '简报降级或重算失败');
      }
      return result;
    } catch (error) {
      if (error.code !== 'SERVICE_UNAVAILABLE') commands.delete(intent);
      throw error;
    }
  });
  pending = work.catch(() => {});
  return work;
}

function readMobile(operation, input) {
  if (!transport.mobileEnabled) return request(operation, input);
  const active = replica;
  return pending.then(() => {
    if (!active || active !== replica || mobileDataMessage()) throw new Error(mobileMessage || '体验会话已变更，请重新打开');
    return transport.business(operation, input);
  });
}

module.exports = Object.freeze({
  startDemo: local.start, connectDevtoolsPreview, cloudConnected: () => Boolean(replica),
  mobileEnabled: transport.mobileEnabled, connectMobile, disconnectMobile, mobileDataMessage,
  navigate: (page, ...args) => {
    if (page === 'review') requireOperator();
    if (page === 'monitor') {
      if (!monitorAvailable() || args.length) throw new Error('当前运营监控不可用');
      return wx.navigateTo({ url: '/pages/monitor/monitor' });
    }
    return current().navigate(page, ...args);
  }, back: () => current().back(),
  get date() { return current().date; }, today: () => current().today(),
  get mode() { return current().mode; }, get historical() { return transport.mobileEnabled || current().historical; },
  get industryTags() { return current().industryTags; }, get briefDates() { return current().briefDates; },
  settings: () => request('settings'),
  saveSettings: patch => request('saveSettings', patch),
  welcomeCompleted: () => request('welcomeCompleted'),
  completeWelcome: patch => request('completeWelcome', patch),
  regionChoices: () => request('regionChoices'),
  industryThemes: () => request('industryThemes'),
  priorityIndustries: () => { requireOperator(); return request('priorityIndustries'); },
  intelCopy: (id, kind) => readMobile('intelCopy', { id, kind }),
  listIntel: filters => request('listIntel', filters),
  intelPage: filters => readMobile('intelPage', filters),
  intelDetail: id => request('intelDetail', { id }),
  intelAvailable: id => request('intelAvailable', { id }),
  listFavorites: search => readMobile('listFavorites', { search }),
  listReading: search => readMobile('listReading', { search }),
  browsingStats: () => readMobile('browsingStats'),
  getStats: () => readMobile('getStats'),
  profileScope: () => transport.mobileEnabled ? (replica ? profileEpoch : null) : 'local',
  refreshLeadList: () => replica ? pending.then(refreshEvents) : Promise.resolve(),
  monitorAvailable,
  getMonitorData: () => {
    if (!monitorAvailable()) throw new Error('当前运营监控不可用');
    return transport.business('getMonitorData');
  },
  getQuota: async () => {
    const { quota } = await transport.status();
    if (!Number.isSafeInteger(quota?.standard) || quota.standard < 0 ||
        !Number.isSafeInteger(quota?.deep) || quota.deep < 0 || !Number.isSafeInteger(quota.resetAt)) return null;
    return { standard: quota.standard, deep: quota.deep, resetAt: quota.resetAt };
  },
  isFavorite: id => request('isFavorite', { id }),
  toggleFavorite: id => request('toggleFavorite', { id }),
  consumeIntelSelection: () => request('consumeIntelSelection'),
  hasUnreadIntel: () => request('hasUnreadIntel'),
  pendingLeadIntelIds: () => request('pendingLeadIntelIds'),
  consumeLeadIntelSelection: () => request('consumeLeadIntelSelection'),
  consumeAgentIntel: () => request('consumeAgentIntel'),
  consumeAgentLead: () => request('consumeAgentLead'),
  agentIntelQuote: id => request('agentIntelQuote', { id }),
  storeAgentLead: lead => request('storeAgentLead', lead),
  canOperate, operatorMode, setOperatorMode,
  reviewList: filters => { requireOperator(); return readMobile('reviewList', filters); },
  reviewDetail: (id, status) => { requireOperator(); return readMobile('reviewDetail', { id, status }); },
  submitReview: input => { requireOperator(); return request('submitReview', input); },
  excludeTheme: input => { requireOperator(); return request('excludeTheme', input); },
  isolatedBrief: () => replica?.isolatedBrief === true,
  isOperationalBrief,
  canManageBrief: date => replica?.isolatedBrief === true || (replica?.briefManagement === true && isOperationalBrief(date)),
  briefDemote: input => {
    requireOperator();
    if (replica?.isolatedBrief !== true &&
        !(replica?.briefManagement === true && isOperationalBrief(input.date))) throw new Error('当前简报不可降级');
    return request('briefDemote', input);
  },
  briefRecompute: input => {
    requireOperator();
    if (replica?.briefManagement !== true || !isOperationalBrief(input.date)) throw new Error('当前简报不可重算');
    return request('briefRecompute', input);
  },
  brief: date => request('brief', { date }),
  briefDate: () => request('briefDate'),
  selectBriefDate: date => request('selectBriefDate', { date }),
  briefSources: (category, date) => request('briefSources', { category, date }),
  marketingReady: () => request('marketingReady'),
  listLeads: view => request('listLeads', { view }),
  leadMatch: (id, matchId) => request('leadMatch', { id, matchId }),
  getLead: id => request('getLead', { id }),
  editLead: input => request('editLead', input),
  adoptLead: id => request('adoptLead', { id }),
  ignoreLead: id => request('ignoreLead', { id }),
  listTodos: () => request('listTodos'),
  getTodo: id => request('getTodo', { id }),
  saveTodo: input => request('saveTodo', input),
  completeTodo: (id, completed) => request('completeTodo', { id, completed }),
  deleteTodo: id => request('deleteTodo', { id })
});
