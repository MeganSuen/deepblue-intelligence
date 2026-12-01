'use strict';

const local = require('./restore-demo-adapter');

module.exports = Object.freeze({
  startDemo: local.start, navigate: local.navigate, back: local.back, date: local.date,
  mode: local.mode, historical: local.historical, industryTags: local.industryTags,
  settings: () => local.request('settings'),
  saveSettings: patch => local.request('saveSettings', patch),
  listIntel: filters => local.request('listIntel', filters),
  intelDetail: id => local.request('intelDetail', { id }),
  consumeIntelSelection: () => local.request('consumeIntelSelection'),
  brief: () => local.request('brief'),
  briefSources: category => local.request('briefSources', { category }),
  listLeads: () => local.request('listLeads'),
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
