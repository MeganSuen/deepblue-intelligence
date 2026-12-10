'use strict';

const { applyIntelReview, updateBrief } = require('./brief.cjs');
const { replayBusiness } = require('../../../miniprogram/utils/business-state');

function openBriefPreview(ports) {
  const { store } = ports;
  if (store?.dataClass !== 'SYNTHETIC' || ports.briefModel?.dataClass !== 'SYNTHETIC') throw Error('REAL_DATA_DENIED');
  return {
    isolatedBrief: true,
    async dispatch({ operation, input = {} }, session) {
      if (operation === 'previewBootstrap') {
        const snapshot = store.projection();
        if (snapshot.dataset.briefs) {
          const { core } = replayBusiness(snapshot, []);
          snapshot.dataset.briefs = Object.fromEntries(core.briefDates.map(date => [date, core.request('brief', { date })]));
        }
        return { ...snapshot, events: [], isolatedBrief: true, monitorAvailable: true };
      }
      if (operation === 'getMonitorData') {
        if (Object.keys(input).length) throw Error('INVALID_BUSINESS_INPUT');
        return store.monitorSnapshot(ports.clock());
      }
      if (['intelPage', 'intelDetail', 'brief', 'briefSources'].includes(operation)) return store.feed(operation, input);
      if (operation === 'reviewList') return store.listReview(input);
      if (operation === 'reviewDetail') return { ...store.reviewDetail(input), session };
      if (operation === 'submitReview') {
        if (!session || input.session !== session) throw Error('REVIEW_OUT_OF_SYNC');
        const detail = store.reviewDetail({ id: input.id, status: input.expectedState });
        return applyIntelReview({ ...input, session: detail.session }, ports);
      }
      if (operation === 'briefDemote') {
        if (Object.keys(input).some(key => !['date', 'category', 'id'].includes(key))) throw Error('INVALID_BUSINESS_INPUT');
        return updateBrief({ ...input, action: 'demote' }, ports);
      }
      throw Error('INVALID_BUSINESS_OPERATION');
    }
  };
}

module.exports = { openBriefPreview };
