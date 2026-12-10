'use strict';

const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { openHistory } = require('../../scripts/agent/cvm-business.cjs');
const { readAccess, openKnowledge, port, dataPath } = require('../../scripts/agent/cvm-demo.cjs');
const { assess, historicalRequest } = require('../../scripts/simbank/adapter.cjs');

async function verify(phase) {
  assert(['write', 'restore'].includes(phase));
  assert(process.getuid() !== 0);
  const history = openHistory(dataPath + '/history', process.env.DEEPBLUE_HISTORY_SHA256);
  const { dataset, official, legacy } = history.data;
  const lead = official.leads[0];
  const ignoredLead = official.leads[1];
  const source = dataset.intel.find(item => item._id === lead.sourceIntelId);
  const brief = Object.values(dataset.briefs)[0];
  const [category, [featured]] = Object.entries(brief.featured).find(([, ids]) => ids.length);
  const favorite = dataset.intel.find(item => ![source._id, ignoredLead.sourceIntelId, featured].includes(item._id));

  const key = readAccess(true), owner = readAccess();
  const post = async (route, body = {}, token = key) => {
    const response = await fetch('http://127.0.0.1:' + port + route, { method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
      body: JSON.stringify(body), signal: AbortSignal.timeout(6000) });
    return { status: response.status, data: await response.json() };
  };
  const session = (await post('/session')).data.session;
  const ownerSession = (await post('/session', {}, owner)).data.session;
  const call = (operation, input = {}, tag) => post('/business', { session, operation, input,
    ...(tag ? { command: 'cvm02-verify-2026-' + tag } : {}) });
  const run = async (operation, input = {}, tag) => {
    const { status, data } = await call(operation, input, tag);
    assert.equal(status, 200, operation + ' ' + (data.error || data.result?.rejected || ''));
    return data.result;
  };
  assert.equal((await post('/business', { session, operation: 'listTodos' }, owner)).status, 401);
  assert.equal((await post('/health', {}, null)).status, 403);
  const health = await post('/health');
  assert.deepEqual(health.data, { modelReady: false, knowledgeReady: true });
  assert.equal((await post('/start', { session, kind: 'chat', question: '验收' })).data.error, 'MODEL_NOT_AUTHORIZED');
  assert.equal((await post('/start', { session, kind: 'lead', sourceId: source._id })).data.error, 'MODEL_NOT_AUTHORIZED');
  assert.equal((await call('storeAgentLead', {}, 'forbidden')).status, 400);
  assert.equal((await post('/probe', { session })).data.knowledgeMatches, 4);
  const ownerCatalog = await post('/business', { session: ownerSession, operation: 'listIntel' }, owner);
  assert.equal(ownerCatalog.status, 200);
  assert.equal(ownerCatalog.data.result.length, 738);
  for (const date of Object.keys(dataset.briefs)) assert.equal((await run('brief', { date })).date, date);
  const archivedCards = await run('listLeads', { view: 'adopted' });
  assert.equal(archivedCards.flatMap(card => [card, ...card.alternatives]).length, 6);
  assert.deepEqual((await post('/business', { session: ownerSession, operation: 'listTodos' }, owner)).data.result, []);

  const userTitle = '隔离验收跟进';
  if (phase === 'write') {
    assert.equal((await run('listIntel')).length, 738);
    assert((await run('listLeads')).some(item => item._id === lead._id));
    assert.deepEqual(await run('listTodos'), []);
    assert((await run('briefSources', { category, date: brief.date })).some(item => item._id === featured));
    const detail = await run('intelDetail', { id: favorite._id });
    assert.equal(detail.publishDate, favorite.publishDate);
    assert.deepEqual(detail.sources, favorite.sources);
    assert.equal(detail.isRead, true);
    assert.equal(await run('toggleFavorite', { id: favorite._id }, 'favorite'), true);
    assert.equal(await run('toggleFavorite', { id: favorite._id }, 'favorite'), true);
    await run('saveSettings', { city: '上海', nickname: '隔离验收' }, 'settings');

    const original = await run('getLead', { id: lead._id });
    await run('editLead', { id: lead._id, title: userTitle, remark: '保留备注', actionPlan: '核实业务条件', urgency: 'normal' }, 'edit-lead');
    const edited = await run('getLead', { id: lead._id });
    assert.deepEqual(edited.matches, original.matches);
    assert.equal(edited.followUp.title, userTitle);
    const accepted = await run('adoptLead', { id: lead._id }, 'adopt');
    assert.equal(accepted.outcome, 'ADOPTED');
    assert.equal((await run('adoptLead', { id: lead._id }, 'adopt')).todoId, accepted.todoId);
    assert.equal((await run('adoptLead', { id: lead._id }, 'adopt-again')).outcome, 'ALREADY_ADOPTED');
    await run('ignoreLead', { id: ignoredLead._id }, 'ignore');
    assert(!(await run('listLeads')).some(item => item._id === ignoredLead._id));
    const manual = await run('saveTodo', { title: '验收手工待办' }, 'manual');
    assert.equal((await run('saveTodo', { title: '验收手工待办' }, 'manual'))._id, manual._id);
    assert.equal((await call('saveTodo', { title: '冲突的同一命令标识' }, 'manual')).status, 400);
    await run('saveTodo', { id: manual._id, remark: '重启验证' }, 'edit-todo');
    await run('completeTodo', { id: manual._id, completed: true }, 'complete');
    await run('completeTodo', { id: manual._id, completed: false }, 'reopen');
    const deleted = await run('saveTodo', { title: '删除测试' }, 'create-delete');
    await run('deleteTodo', { id: deleted._id }, 'delete');
    // Retrospective matching of the existing admitted source and its original
    // asserted signal. This checks the real adapter and does not save a lead.
    const { scope } = lead;
    const signals = Object.fromEntries(lead.matches.flatMap(match => match.signals).map(item => [item.id, {
      state: 'asserted', value: true, observed_at: source.publishDate, scope, ref: item.ref
    }]));
    const request = historicalRequest({ intel_id: source._id, dataset_sha256: history.digest, event_date: null,
      payload: { scope, as_of: source.publishDate, financing_preference: 'unconfirmed', signals, evidence: {} },
      query: source.title.slice(0, 180) }, history.readSnapshot);
    const pack = openKnowledge();
    const { result } = assess(pack, request, { readSnapshot: history.readSnapshot, runRoot: dataPath + '/simbank-runs' });
    assert(result.matches.length > 0);
    assert.equal(result.source.kind, 'historical');
    assert.equal(result.source.intel_id, source._id);
    assert.throws(() => assess(pack, { ...request, source: { ...request.source, published_at: '2020-01-01' } },
      { readSnapshot: history.readSnapshot, runRoot: dataPath + '/simbank-runs' }), /HISTORICAL_SOURCE_CHANGED/);
    console.log(JSON.stringify({ historicalMatch: result.matches.length, opportunityUnits: result.opportunity_units.length,
      sourceId: source._id, sourceDate: source.publishDate, version: result.knowledge.knowledge_version,
      manifest: result.knowledge.manifest_sha256, sourceMode: result.source.kind }));
    for (const id of new Set([source._id, featured])) {
      const review = await run('reviewDetail', { id });
      await run('submitReview', { id, session: review.session, expectedState: review.review.reviewStatus,
        transition: 'rejected', rejectReasons: ['LOW_QUALITY'] }, 'review-' + id);
    }
  }

  const [fromLead, manual] = await run('listTodos');
  assert.equal((await run('listTodos')).length, 2);
  assert.equal(fromLead.title, userTitle);
  assert.equal(fromLead.sourceInvalidated, true);
  assert.equal(fromLead.sourceTitle, '');
  assert.equal(manual.remark, '重启验证');
  assert.equal(manual.completed, false);
  assert.equal((await run('settings')).nickname, '隔离验收');
  assert((await run('listFavorites')).some(item => item._id === favorite._id && item.isRead));
  assert.equal(await run('intelAvailable', { id: source._id }), false);
  assert.equal((await call('intelDetail', { id: source._id })).status, 400);
  assert.deepEqual(await run('briefSources', { category, date: brief.date }), []);
  assert((await run('brief', { date: brief.date })).reviewWithheld.includes(category));
  assert(!(await run('listLeads')).some(item => [lead._id, ignoredLead._id].includes(item._id)));
  const ownerDb = new DatabaseSync(dataPath + '/business/experience.sqlite', { readOnly: true });
  assert.equal(ownerDb.prepare('SELECT count(*) AS total FROM event').get().total, 0);
  ownerDb.close();
  console.log(JSON.stringify({ phase, uid: process.getuid(), history: history.digest, intel: dataset.intel.length,
    briefs: Object.keys(dataset.briefs).length, official: official.leads.length, legacy: legacy.leads.length,
    ownerEvents: 0, testTodos: 2, sourceInvalidated: true, modelReady: false }));
}

verify(process.argv[2]).catch(error => {
  console.error('CVM_HISTORY_VERIFY_FAILED', error.code || error.name,
    error.stack?.split('\n').find(line => /verify-history\.cjs:\d+/.test(line))?.trim() || '');
  if (typeof error.message === 'string' && /^[\w :+\-\n\r]+$/.test(error.message)) console.error(error.message);
  process.exitCode = 1;
});
