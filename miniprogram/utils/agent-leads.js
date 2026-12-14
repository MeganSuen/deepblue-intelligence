'use strict';

const api = require('./api');
const transport = require('./agent-transport');

let generating = false;

async function fromIntel(sourceId, priorId, conversationMode) {
  if (!api.intelAvailable(sourceId)) throw new Error('该情报已不可查看');
  if (api.pendingLeadIntelIds().includes(sourceId)) return api.navigate('marketing', sourceId);
  if (generating) throw new Error('正在处理商机，请稍候。');
  generating = true;
  try {
    const status = await transport.status();
    if (!(status.leadReady ?? status.modelReady)) throw new Error('即时发现新商机暂未开放');
    if (!api.intelAvailable(sourceId)) throw new Error('该情报已不可查看');
    const work = transport.run('lead', { sourceId, priorId, ...(conversationMode ? { conversationMode } : {}), settings: api.settings() });
    let result;
    try { result = await work.promise; }
    catch (error) {
      if (error.code !== 'DUPLICATE_OPPORTUNITY') throw error;
      await api.refreshLeadList();
      if (!api.pendingLeadIntelIds().includes(sourceId)) throw error;
      return api.navigate('marketing', sourceId);
    }
    if (!result.lead && !result.leadSaved) {
      wx.showModal({ title: '本条暂不形成商机', showCancel: false,
        content: result.leadReview?.tracking || '本次分析未给出可核对的服务方向。可继续跟踪报道中相关对象的后续进展。' });
      return;
    }
    if (result.leadSaved && api.cloudConnected()) {
      try { await api.refreshLeadList(); }
      catch { wx.showToast({ title: '商机已保存，列表暂未刷新', icon: 'none' }); }
    } else {
      if (!api.intelAvailable(sourceId)) throw new Error('该情报已不可查看');
      const lead = result.leadSaved ? result.lead : await result.confirm();
      await api.storeAgentLead(lead);
    }
    return api.navigate('marketing');
  } finally {
    generating = false;
  }
}

module.exports = { fromIntel };
