'use strict';

const api = require('../../utils/api');
const util = require('../../utils/util');
const transport = require('../../utils/agent-transport');
const leads = require('../../utils/agent-leads');

const guideQuestion = '请告诉我如何使用深蓝智研？';
const guideText = `你好，我是深蓝 👋 一分钟带你上手——

深蓝智研为科创金融团队提供三个板块：

| 板块 | 能帮你做什么 |
|---|---|
| 📋 情报 | 在「我的」设置角色、城市、区域、园区和行业偏好，再到「情报」查看相关资讯。 |
| ⚡ 营销 | 点击情报旁的 ⚡ 查看已有商机，也可在「营销」中查看和修改。即时发现新商机需要授权。 |
| 💬 智能体 | 在「问深蓝」随时查看离线指南。业务问答获授权后，可引用情报讨论行业动态、政策和营销商机。 |

先设置你的关注范围，再从一条感兴趣的情报开始吧。`;

function replyParts(markdown, guide = false) {
  return util.detailMarkdown(markdown).map(part => {
    if (part.type !== 'table') return part;
    const cells = values => part.columnIndexes.map(column => ({
      column, inlines: util.inlineParts(values[column] || '')
    }));
    return {
      ...part,
      columnTracks: guide ? 'minmax(0, 28fr) minmax(0, 72fr)' : part.columnTracks,
      tableMinWidth: part.columnIndexes.length <= 2 ? 0 : part.tableMinWidth,
      headers: cells(part.headers),
      rows: part.rows.map(row => ({ ...row, cells: cells(row.cells) }))
    };
  });
}

function readableStream(markdown) {
  const lines = markdown.split('\n');
  const tail = lines.pop();
  const isTableLine = line => /^\s*\|/.test(line);
  // Commit a table as a block so incoming rows cannot shift its column widths.
  if (!tail.trim() || isTableLine(tail)) {
    while (lines.length && isTableLine(lines.at(-1))) lines.pop();
  }
  if (!isTableLine(tail) && !/^\s*(?:#{1,3}(?:\s|$)|[-•]+\s*$|\d+[.、]\s*$)/.test(tail)) {
    lines.push(tail.replace(/(\*\*[^*]+\*\*)|\*\*.*$|\*$/g, '$1'));
  }
  return lines.join('\n');
}

function knowledgeReference(source) {
  const formalTitle = source.product?.name;
  let title = formalTitle || source.title;
  if (!formalTitle) {
    const filename = title.match(/(?:^|[\\/])([^\\/]+)\.(?:pdf|docx?|xlsx?|pptx?|md|txt)$/i);
    if (filename) title = filename[1].trim();
    const moduleNumber = /^FK-K-MOD-(\d{2})$/.exec(source.id)?.[1];
    if (moduleNumber && title.startsWith(moduleNumber + ' ')) title = title.slice(moduleNumber.length).trimStart();
  }
  const datedTitle = !formalTitle && /[,，]\s*(\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))$/.exec(title);
  if (datedTitle && (!source.date || source.date === datedTitle[1])) title = title.slice(0, datedTitle.index).trimEnd();
  return { ...source, displayTitle: title, displayDate: source.date || datedTitle?.[1] || '' };
}

let history = [];
let turnSequence = 0;

function visible(message) {
  return (message.profile ?? 'local') === transport.profile() && (!message.sourceId || api.intelAvailable(message.sourceId)) &&
    message.sources.every(source => source.type !== 'intel' || api.intelAvailable(source.id));
}

function reusable(message) {
  return message && !message.historicalReplay && message.contextVersion === transport.contextVersion() && visible(message);
}

function intelQuote(id) {
  if (api.cloudConnected()) return api.intelAvailable(id) ? api.agentIntelQuote(id) : null;
  const item = api.intelAvailable(id) && api.intelDetail(id);
  return item ? { _id: id, title: item.title, label: '情报' } : null;
}

Page({
  data: {
    capsuleBottom: 64, brandLogo: util.legacyImage(api.historical, 'dolphin-smile.png'),
    welcomeImage: util.legacyImage(api.historical, 'dolphin-hello.png'), thinkingImage: util.legacyImage(api.historical, 'dolphin-think.png'),
    draft: '', messages: [], guideQuestion, guide: null, quote: null, available: false, busy: false, error: '', canRetry: false,
    pendingTurn: null, failedTurn: null, replayMode: false, contextVersion: transport.contextVersion(),
    showModePicker: false, deepSelected: false, deepReady: false, standardReady: false, leadReady: false, dailyQuota: null, scrollTop: 0,
    previewParts: [], scrollTarget: '', latestAnchor: '', readingHeight: 0,
    notice: '正在检查本地服务…'
  },
  onLoad() {
    history = history.filter(visible);
    this.setData({ capsuleBottom: util.metrics().capsuleBottom, messages: history });
    if (history.length) this.scrollToBottom();
    this.unsubscribe = transport.onReview(() => {
      this.cancel();
      history = history.filter(visible);
      const quote = this.data.quote;
      this.setData({ messages: this.data.messages.filter(visible), pendingTurn: null, failedTurn: null, previewParts: [],
        quote: quote && !quote.priorId && api.intelAvailable(quote._id) ? quote : null,
        error: '情报复核状态已更新。', canRetry: false });
      this.refreshAvailability();
    });
  },
  onShow() {
    this.visible = true;
    const id = api.consumeAgentIntel();
    const lead = api.consumeAgentLead();
    if (lead || id) this.setData({ quote: lead || intelQuote(id) });
    this.refreshAvailability();
  },
  async refreshAvailability({ afterAttempt = false } = {}) {
    if (!this.visible || this.work) return;
    this.setData({ available: false, standardReady: false, deepReady: false, leadReady: false, canRetry: false, notice: '正在检查服务…' });
    const request = transport.status();
    this.statusRequest = request;
    try {
      const status = await request;
      if (this.statusRequest !== request) return;
      const available = api.historical && status.modelReady === true;
      const dailyQuota = status.quota || null;
      const standardReady = available && (status.standardReady ?? true);
      const deepReady = available && status.deepReady === true;
      const leadReady = available && (status.leadReady ?? true);
      const replayMode = status.historicalReplay === true;
      const notice = available && replayMode ? '本地历史回放 · 不调用模型。'
        : available ? '请勿输入客户敏感信息。回答与匹配建议仅供参考。'
        : dailyQuota ? '模型暂不可用，已保存的情报和业务记录仍可查看。'
        : afterAttempt && status.state === 'CONNECTED' ? '本次问答授权已关闭或额度已用完。'
        : status.state === 'CONNECTED' ? '本地会话已授权 · 已检索 ' + status.knowledgeMatches + ' 条知识依据 · 模型未开放。'
        : status.state === 'SERVICE_UNAVAILABLE' ? '本地服务暂不可达。' : '';
      const failed = this.data.failedTurn;
      const quote = this.data.quote;
      this.setData({ available, notice, replayMode, standardReady, deepReady, leadReady, dailyQuota, contextVersion: transport.contextVersion(),
        canRetry: Boolean(available && !replayMode && failed &&
        (!failed.sourceId || api.intelAvailable(failed.sourceId))),
        ...(quote?.priorId && (replayMode || !reusable(this.data.messages.find(message => message.id === quote.priorId)))
          ? { quote: null } : {}) });
      if (this.quotaRefresh !== undefined) clearTimeout(this.quotaRefresh);
      if (dailyQuota?.resetAt > Date.now()) this.quotaRefresh = setTimeout(() => this.refreshAvailability(), dailyQuota.resetAt - Date.now() + 100);
    } catch {
      if (this.statusRequest === request) this.setData({ notice: '本地服务暂不可达。' });
    }
  },
  onHide() {
    this.visible = false;
    this.statusRequest = null;
    if (this.quotaRefresh !== undefined) clearTimeout(this.quotaRefresh);
    this.finishGuide();
  },
  onUnload() {
    this.visible = false;
    this.statusRequest = null;
    if (this.quotaRefresh !== undefined) clearTimeout(this.quotaRefresh);
    this.unsubscribe?.();
    this.stopGuide();
    this.cancel();
    this.work = null;
  },
  onBack() { this.onHide(); this.cancel(); api.back(); },
  onInput(event) { this.setData({ draft: event.detail.value.slice(0, 550) }); },
  clearQuote() {
    this.skipContext = true;
    this.setData({ quote: null });
  },
  scrollToBottom() { this.setData({ scrollTop: this.data.scrollTop + 10000 }); },
  focusQuestion(work, anchor) {
    const query = wx.createSelectorQuery().in(this);
    query.select('.chat-scroll').boundingClientRect();
    query.exec(([rect]) => {
      if (this.work !== work || work.cancelled || !this.visible) return;
      this.setData({ readingHeight: Math.ceil(rect?.height || 0), scrollTarget: anchor });
    });
  },
  toggleModePicker() { if (!this.work) this.setData({ showModePicker: !this.data.showModePicker }); },
  selectStandard() { if (!this.work) this.setData({ showModePicker: false, deepSelected: false }); },
  selectDeep() { if (!this.work) this.setData({ showModePicker: false, deepSelected: true }); },
  clearChat() {
    if (this.work) return;
    wx.showModal({ title: '清空对话', content: '确定清空当前对话吗？', success: ({ confirm }) => {
      if (!confirm || this.work || !this.visible) return;
      this.stopGuide();
      transport.clearContext();
      history = [];
      this.skipContext = false;
      this.setData({ messages: [], guide: null, quote: null, draft: '', error: '', canRetry: false, failedTurn: null,
        previewParts: [], scrollTarget: '', latestAnchor: '' });
    } });
  },
  onPresetGuide() {
    if (this.data.guide || this.data.messages.length || this.work || this.data.failedTurn) return;
    const letters = Array.from(guideText);
    let offset = 0;
    this.setData({ guide: { parts: [], typing: true } });
    this.guideTimer = setInterval(() => {
      offset += 5;
      if (offset >= letters.length) return this.finishGuide();
      this.setData({ guide: { parts: replyParts(readableStream(letters.slice(0, offset).join('')), true), typing: true } });
    }, 35);
  },
  stopGuide() {
    clearInterval(this.guideTimer);
    this.guideTimer = undefined;
  },
  finishGuide() {
    if (this.guideTimer === undefined) return;
    this.stopGuide();
    this.setData({ guide: { parts: replyParts(guideText, true), typing: false } });
    this.scrollToBottom();
  },
  cancel() {
    const work = this.work;
    if (!work || work.cancelled) return;
    work.cancelled = true;
    this.skipContext = true;
    work.cancel();
    this.setData({ busy: false, available: false, canRetry: false, pendingTurn: null, previewParts: [],
      failedTurn: this.data.pendingTurn, error: this.data.pendingTurn ? '已取消回答。' : '' });
  },
  sendMessage() {
    const question = this.data.draft.trim();
    const quote = this.data.quote;
    if (!question || (this.data.dailyQuota && !(this.data.deepSelected ? this.data.deepReady : this.data.standardReady))) return;
    const last = this.data.messages.at(-1);
    const mode = this.data.deepSelected ? 'deep' : 'standard';
    const previous = !quote && !this.skipContext && !this.data.replayMode && reusable(last) &&
      (last.mode || 'standard') === mode ? last : null;
    this.ask({ question, sourceId: quote?.priorId ? '' : quote?._id || '', priorId: quote?.priorId || previous?.id,
      ...(quote?.priorId ? { replyToPrior: true } : {}),
      ...(quote?.leadId ? { leadId: quote.leadId } : {}), ...(this.data.deepSelected ? { mode: 'deep' } : {}) }, quote);
  },
  retry() {
    const failed = this.data.failedTurn;
    if (!this.data.canRetry || (this.data.deepSelected && !this.data.deepReady) || !failed || this.work) return;
    if (failed.sourceId && !api.intelAvailable(failed.sourceId)) return util.toast('该情报已不可查看');
    this.skipContext = !failed.priorId;
    this.setData({ draft: failed.question, quote: failed.quote, error: '', canRetry: false, failedTurn: null });
  },
  onFollowUp(event) {
    const id = event.currentTarget.dataset.id;
    const message = this.data.messages.find(row => row.id === id);
    if (!this.canUseReply(message)) return;
    const preview = message.answer.split('\n', 1)[0];
    this.setData({ quote: { _id: message.sourceId, priorId: id, label: '上轮回答',
      title: preview.length > 30 ? preview.slice(0, 30) + '…' : preview } });
  },
  ask(input, quote = null) {
    if (!this.data.available || (this.data.deepSelected && !this.data.deepReady) || this.work) return;
    if (input.sourceId && !api.intelAvailable(input.sourceId)) return util.toast('该情报已不可查看');
    this.finishGuide();
    this.setData({ busy: true, error: '', canRetry: false, previewParts: [] });
    const turn = { question: input.question, sourceId: input.sourceId, priorId: input.priorId, quote,
      mode: input.mode || 'standard', anchor: 'ask-' + ++turnSequence };
    let preview = '', renderedPreview = '';
    const work = transport.run('chat', { ...input, settings: api.settings() }, chunk => {
      if (this.work !== work || work.cancelled || !this.data.pendingTurn) return;
      preview += chunk;
      const readable = readableStream(preview);
      if (readable === renderedPreview) return;
      renderedPreview = readable;
      this.setData({ previewParts: replyParts(readable) });
    }, ({ historicalReplay }) => {
      if (this.work !== work || work.cancelled) return;
      turn.historicalReplay = historicalReplay;
      this.skipContext = false;
      this.setData({ draft: '', quote: null, pendingTurn: turn, failedTurn: null, scrollTarget: '',
        latestAnchor: turn.anchor, messages: this.data.messages.slice(-24) }, () => this.focusQuestion(work, turn.anchor));
    });
    this.work = work;
    work.promise.then(result => {
      if (this.work !== work || work.cancelled) return;
      if (!visible({ profile: transport.profile(), sourceId: input.sourceId, sources: result.sources })) {
        throw new Error('关联情报已不可查看');
      }
      if (typeof result.answer !== 'string' || !result.answer.trim() || !Array.isArray(result.sections) ||
          !result.sections.length || result.sections.map(section => section.markdown).join('\n\n') !== result.answer) {
        throw new Error('未收到通过校验的完整回答。');
      }
      const citations = [...new Map(result.sections.flatMap(section => section.sources)
        .map(source => [source.type + ':' + source.id, source])).values()];
      const intelSources = citations.filter(source => source.type === 'intel');
      const bankSources = citations.filter(source => source.type === 'knowledge' && source.product?.status !== 'partner_reference');
      const partnerSources = citations.filter(source => source.type === 'knowledge' && source.product?.status === 'partner_reference');
      const sourceId = input.sourceId || citations.find(source => source.type === 'intel')?.id || '';
      const message = { ...turn, id: result.id, profile: transport.profile(), contextVersion: result.contextVersion,
        answer: result.answer, sources: result.sources, citations, intelSources, bankSources, partnerSources,
        hasFormalProduct: bankSources.some(source => source.product) || partnerSources.length > 0,
        sourceId, parts: replyParts(result.answer) };
      if (!message.historicalReplay) history = [...history, message].slice(-25);
      this.setData({ messages: [...this.data.messages, message].slice(-25), draft: '', quote: null,
        pendingTurn: null, failedTurn: null, previewParts: [] });
    }).catch(error => {
      if (this.work !== work || work.cancelled) return;
      if (input.priorId && ['CONTEXT_EXPIRED', 'SESSION_EXPIRED'].includes(error.code)) this.clearQuote();
      this.setData({ error: error.message, failedTurn: this.data.pendingTurn, pendingTurn: null, previewParts: [] });
    }).finally(() => {
      if (this.work !== work) return;
      this.work = null;
      this.setData({ busy: false, available: false, canRetry: false });
      this.refreshAvailability({ afterAttempt: true });
    });
  },
  copyReply(event) {
    const message = this.data.messages.find(row => row.id === event.currentTarget.dataset.id);
    if (message && visible(message)) wx.setClipboardData({ data: message.answer });
  },
  toggleReferences(event) {
    const id = event.currentTarget.dataset.id;
    this.setData({ messages: this.data.messages.map(message => {
      if (message.id !== id || !visible(message)) return message;
      if (message.referencesOpen) return { ...message, referencesOpen: false };
      return { ...message, referencesOpen: true,
        bankSources: message.bankSources.map(knowledgeReference), partnerSources: message.partnerSources.map(knowledgeReference) };
    }) });
  },
  openSource(event) { util.action(() => api.navigate('intel', event.currentTarget.dataset.id)); },
  openKnowledge(event) {
    const { message, id } = event.currentTarget.dataset;
    const reply = this.data.messages.find(row => row.id === message);
    if (!reply || !visible(reply)) return;
    const source = reply.citations
      .find(item => item.type === 'knowledge' && item.id === id);
    if (source?.excerpt) wx.showModal({ title: source.product?.status === 'partner_reference'
      ? '合作方资料 · ' + source.title : source.title, content: source.excerpt, showCancel: false });
  },
  canUseReply(message) {
    return this.data.available && !this.data.replayMode && (!this.data.deepSelected || this.data.deepReady) && !this.work && reusable(message);
  },
  onLeadFromReply(event) {
    const message = this.data.messages.find(row => row.id === event.currentTarget.dataset.id);
    if (message?.sourceId && !this.data.replayMode && !this.work && reusable(message) &&
        (this.data.dailyQuota ? this.data.leadReady : this.canUseReply(message))) {
      leads.fromIntel(message.sourceId, message.id, message.mode === 'deep' ? 'deep' : undefined).catch(error => util.toast(error.message));
    }
  }
});
