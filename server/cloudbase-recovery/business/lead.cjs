'use strict';
const c = require('./contracts.cjs');
const { deadlineHint } = require('./deadline.cjs');
const SERVICES = Object.freeze(['financing', 'settlement', 'ecosystem_connection', 'investment_financing_coordination', 'policy_service_connection']);
const LIFECYCLES = Object.freeze(['UNKNOWN']);
const URGENCY = Object.freeze({ high: 'urgent', medium: 'normal', low: 'watch' });
function subject(value, evidence) {
  c.fields(value, ['entityType', 'entityName', 'evidenceMarkers', 'confidence']);
  c.schema.oneOf(value.entityType, ['enterprise', 'park', 'chain', 'sasac', 'investor', 'none']);
  c.check(value.entityName === null || /^SYNTHETIC_[A-Z0-9_]{1,64}$/.test(value.entityName), 'SUBJECT_OPAQUE_REQUIRED');
  c.check(value.entityType === 'none' ? value.entityName === null : value.entityName !== null, 'SUBJECT_INVALID');
  c.check(Number.isFinite(value.confidence) && value.confidence >= 0 && value.confidence <= 1, 'CONFIDENCE_INVALID');
  markers(value.evidenceMarkers, evidence, value.entityType !== 'none'); return c.freeze(structuredClone(value));
}
function markers(values, evidence, required = true) { c.check(Array.isArray(values) && values.length <= 8 && (!required || values.length > 0), 'EVIDENCE_REQUIRED'); c.check(new Set(values).size === values.length && values.every(v => evidence.includes(v)), 'EVIDENCE_INVALID'); }
async function dictionaries(ports, recognized, evidence) {
  const matches = {};
  for (const name of ['park', 'chain', 'sasac', 'investor']) {
    const port = ports[name]; if (!port) { matches[name] = { state: 'UNAVAILABLE', hits: [] }; continue; }
    c.synthetic(port); const hits = await port.lookup({ subject: recognized.entityName, evidenceMarkers: evidence, maxHits: 5 });
    c.check(Array.isArray(hits) && hits.length <= 5, 'DICTIONARY_ERROR');
    for (const hit of hits) { c.fields(hit, ['id', 'label', 'evidenceMarkers', 'dataClass']); c.id(hit.id); c.check(hit.dataClass === 'SYNTHETIC' && /^SYNTHETIC_[A-Z0-9_]{1,64}$/.test(hit.label), 'REAL_DATA_DENIED'); markers(hit.evidenceMarkers, evidence); }
    matches[name] = { state: hits.length ? 'MATCHED' : 'NO_MATCH', hits: structuredClone(hits) };
  }
  return c.freeze(matches);
}
function worthiness(value, recognized, evidence) {
  c.fields(value, ['meaningfulEvent', 'actionableRelevance', 'evidenceSufficient', 'evidenceMarkers']);
  for (const key of ['meaningfulEvent', 'actionableRelevance', 'evidenceSufficient']) c.check(typeof value[key] === 'boolean', 'WORTHINESS_INVALID');
  markers(value.evidenceMarkers, evidence, false);
  if (recognized.entityType === 'none' || !value.meaningfulEvent || !value.actionableRelevance) return 'NOT_WORTH_DOING';
  if (!value.evidenceSufficient || value.evidenceMarkers.length < 2 || recognized.confidence < 0.75) return 'NEEDS_REVIEW';
  return 'WORTH_DOING';
}
function services(values, evidence) {
  c.check(Array.isArray(values) && values.length <= 5, 'SERVICE_MATCH_INVALID');
  const out = []; for (const value of values) { c.fields(value, ['category', 'evidenceMarkers']); if (!SERVICES.includes(value.category)) return { state: 'NEEDS_REVIEW', matches: [] }; markers(value.evidenceMarkers, evidence); c.check(!out.includes(value.category), 'SERVICE_MATCH_INVALID'); out.push(value.category); }
  return { state: out.length ? 'MATCHED' : 'NEEDS_REVIEW', matches: out };
}
function advice(value, evidence) {
  // Closed public templates make unverifiable contacts or credit decisions unrepresentable.
  c.fields(value, ['action', 'evidenceMarkers']); c.schema.oneOf(value.action, ['verify_public_event', 'assess_service_needs', 'review_public_policy', 'explore_ecosystem_connection']); markers(value.evidenceMarkers, evidence);
  const labels = { verify_public_event: '核实公开事件及主体信息', assess_service_needs: '在取得同意后了解相关服务需求', review_public_policy: '核对公开政策及服务适用信息', explore_ecosystem_connection: '评估公开生态协作机会' };
  return labels[value.action];
}
function leadDocument(output, recognized, dicts, source, evidence, now) {
  c.fields(output, ['title', 'description', 'urgency', 'services', 'actionSuggestion', 'deadlineHint', 'lifecycle']);
  c.text(output.title, 100); c.text(output.description, 1000); c.schema.oneOf(output.urgency, Object.keys(URGENCY));
  c.check((output.lifecycle ?? 'UNKNOWN') === 'UNKNOWN', 'LIFECYCLE_REVIEW_REQUIRED');
  const matched = services(output.services, evidence); if (matched.state !== 'MATCHED') return { review: true };
  const suggestion = advice(output.actionSuggestion, evidence), deadline = deadlineHint(output.deadlineHint, now);
  // Lifecycle/deadline/service taxonomy are contract metadata, not invented historical columns.
  return { review: false, lifecycle: 'UNKNOWN', deadline, serviceMatches: matched.matches, document: {
    title: output.title, description: output.description, urgency: URGENCY[output.urgency], products: matched.matches,
    targetType: recognized.entityType === 'park' ? '园区' : recognized.entityType === 'enterprise' || recognized.entityType === 'sasac' ? '企业' : '渠道',
    actionSuggestion: suggestion, action_suggestion: suggestion, deadlineHint: output.deadlineHint ?? '',
    park: dicts.park.hits[0]?.label || '', subjectCompany: recognized.entityName,
    intelTitle: source.type === 'intel' ? source.title : '', sourceSite: '', infoDate: source.infoDate || '',
    hasChain: dicts.chain.hits.length > 0, hasSasac: dicts.sasac.hits.length > 0,
    sourceIntelId: source.type === 'intel' ? source.id : '', source: source.type === 'intel' ? '情报页' : '智能体对话',
    status: 'pending', createdAt: 'TRUSTED_SERVER_DATE_FUTURE'
  } };
}
module.exports = { SERVICES, LIFECYCLES, URGENCY, subject, dictionaries, worthiness, services, advice, leadDocument, markers };
