'use strict';

const local = require('./restore-demo-adapter');

module.exports = Object.freeze({
  startDemo: local.start, navigate: local.navigate, back: local.back, date: local.date, today: local.today,
  mode: local.mode, historical: local.historical, industryTags: local.industryTags, briefDates: local.briefDates,
  settings: () => local.request('settings'),
  saveSettings: patch => local.request('saveSettings', patch),
  listIntel: filters => local.request('listIntel', filters),
  intelDetail: id => local.request('intelDetail', { id }),
  intelAvailable: id => local.request('intelAvailable', { id }),
  listFavorites: search => local.request('listFavorites', { search }),
  isFavorite: id => local.request('isFavorite', { id }),
  toggleFavorite: id => local.request('toggleFavorite', { id }),
  consumeIntelSelection: () => local.request('consumeIntelSelection'),
  operatorMode: () => local.request('operatorMode'),
  setOperatorMode: enabled => local.request('setOperatorMode', { enabled }),
  reviewList: filters => local.request('reviewList', filters),
  reviewDetail: (id, status) => local.request('reviewDetail', { id, status }),
  submitReview: input => local.request('submitReview', input),
  brief: date => local.request('brief', { date }),
  briefDate: () => local.request('briefDate'),
  selectBriefDate: date => local.request('selectBriefDate', { date }),
  briefSources: (category, date) => local.request('briefSources', { category, date }),
  marketingReady: () => local.request('marketingReady'),
  listLeads: () => local.request('listLeads'),
  leadMatch: (id, matchId) => local.request('leadMatch', { id, matchId }),
  getLead: id => local.request('getLead', { id }),
  editLead: input => local.request('editLead', input),
  adoptLead: id => local.request('adoptLead', { id }),
  ignoreLead: id => local.request('ignoreLead', { id }),
  listTodos: () => local.request('listTodos'),
  getTodo: id => local.request('getTodo', { id }),
  saveTodo: input => local.request('saveTodo', input),
  completeTodo: (id, completed) => local.request('completeTodo', { id, completed }),
  deleteTodo: id => local.request('deleteTodo', { id })
});
