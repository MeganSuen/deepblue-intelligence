"use strict";
const { requireRule } = require('../workflow/failure-contract.cjs');
const { frozenCopy } = require('../workflow/model-port.cjs');
const INDUSTRIES = Object.freeze(['集成电路','生物医药','人工智能','低空经济','新型储能','智能机器人','航空航天','大模型','量子科技','生物制造','绿色氢能与核聚变能','脑机接口','具身智能','6G','深海空天','新能源汽车','新材料','高端装备制造','医疗器械']);
const SUBJECTS = Object.freeze(['企业','银行','政府','机构','高校','协会','媒体观点','其他']);
const deny = () => { throw Error('DICTIONARY_PORT_DENIED'); };
const DENY_DICTIONARY = Object.freeze({ prefilter: deny, trusted: deny, context: deny, blacklist: deny, entities: deny, displaySources: deny, overrideContext: deny, knownCity: deny });
function createSyntheticDictionary(fixture) {
  requireRule(fixture?.dataClass === 'SYNTHETIC', 'DICTIONARY_PROVENANCE_REQUIRED');
  const data = frozenCopy(fixture);
  const includes = (values, value) => (values || []).some(x => value.includes(x));
  const matching = (rows, value, reverse = false) => (rows || []).filter(row => [row.name, ...(row.aliases || [])].some(alias => value && alias && (value === alias || value.includes(alias) || (reverse && alias.includes(value) && value.length >= 2))));
  return Object.freeze({
    provenance: { name: 'R1 synthetic dictionary', knownSourceStatus: 'SYNTHETIC', safeToUseStatus: 'OFFLINE_ONLY' },
    prefilter(article) {
      const host = new URL(article.url).hostname.replace(/^www\./, '');
      return !(data.blockedHosts || []).some(h => host === h || host.endsWith(`.${h}`)) && !includes(data.blockedSourceNames, article.sourceName);
    },
    trusted(url) { const host = new URL(url).hostname.replace(/^www\./, ''); return (data.trustedHosts || []).some(h => host === h || host.endsWith(`.${h}`)); },
    knownCity(city) { return city === '' || (data.cities || []).includes(city); },
    blacklist(article) { return (data.blacklist || []).find(word => `${article.title} ${article.content.slice(0,500)}`.includes(word)) || null; },
    context(article) {
      const input = `${article.title} ${article.content}`;
      return { keywordHits: (data.keywords || []).filter(word=>input.includes(word)), chainHits: matching(data.chain, input), sasacHits: matching(data.sasac, input), parksHits: matching(data.parks, input), clusterParksHits: matching(data.clusters, input) };
    },
    entities(subjectCompany) { if (['企业','公司','银行','集团','机构'].includes(subjectCompany)) return { chain: [], sasac: [], parks: [] }; return { chain: matching(data.chain, subjectCompany, true), sasac: matching(data.sasac, subjectCompany, true), parks: matching(data.parks, subjectCompany) }; },
    overrideContext(article) { return { broadBank: includes(data.broadBanks, article.title), paymentCompany: includes(data.paymentCompanies, `${article.title} ${article.content.slice(0,500)}`) }; },
    displaySources(sources) { return sources.filter(s => /[\u4e00-\u9fff]/.test(s.name) && !includes(data.smallPlaces, s.name)); }
  });
}
module.exports = { INDUSTRIES, SUBJECTS, DENY_DICTIONARY, createSyntheticDictionary };
