"use strict";
const { requireRule } = require('../workflow/failure-contract.cjs');
const { frozenCopy } = require('../workflow/model-port.cjs');
const { industryGroups } = require('../../../miniprogram/utils/config.js');
// Preserve the archive's tag order independently of the preference picker layout.
const [leading, key, emerging] = industryGroups.map(group => group.values);
const INDUSTRIES = Object.freeze([...leading, ...key.slice(0, 4), ...emerging, ...key.slice(4),
  '养老科技', '碳中和与绿色金融']);
const aliases = new Map(Object.entries({
  量子计算: '量子科技', 第六代移动通信: '6G', 银发经济: '养老科技',
  高端装备: '高端装备制造', 机器人: '智能机器人'
}));
function industryName(value) {
  const name = typeof value === 'string' ? value.trim() : value;
  return aliases.get(name) || name;
}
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
module.exports = { INDUSTRIES, industryName, SUBJECTS, DENY_DICTIONARY, createSyntheticDictionary };
