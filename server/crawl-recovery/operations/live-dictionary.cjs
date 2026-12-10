'use strict';

const { openDictionaries } = require('../../../scripts/dictionaries/archive.cjs');
const { dictionaryContext, verifiedPrincipal, effectiveFields } = require('../../../scripts/dictionaries/context.cjs');
const { cities } = require('../../../miniprogram/utils/config');
const { fromCityParks, normalizeGeography } = require('../../../miniprogram/utils/intel-geography');

function openOperationsDictionary(directory, approvedHost, cityParks = {}, archive = openDictionaries(directory)) {
  function accepted(result) {
    if (['MISSING', 'INVALID_ASSET'].includes(result.status)) throw Error('OPERATIONS_DICTIONARY_INVALID');
    return result.status === 'MATCH';
  }

  function subject(kind, value) {
    if (!value) return [];
    const result = archive.subject(kind, value);
    return accepted(result) ? result.candidates.map(({ name, variants: [{ values }] }) => ({ name, ...values })) : [];
  }

  const directoryMap = fromCityParks(cityParks);
  return {
    edition: archive.edition,
    effectiveFields: item => effectiveFields(item, archive),
    sameEntity: archive.sameEntity,
    principal: verifiedPrincipal,
    prefilter: article => Boolean(approvedHost) && new URL(article.url).hostname === approvedHost,
    trusted: url => new URL(url).hostname === approvedHost && accepted(archive.trusted(url)),
    knownCity: city => city === '' || city === '全国' || Object.hasOwn(cityParks, city) || cities.includes(city),
    normalizeGeography: (city, district, park) => normalizeGeography(city, district, park, directoryMap),
    blacklist: () => null,
    entities: name => ({
      chain: subject('enterprise-chain', name), sasac: subject('enterprise-sasac', name),
      parks: subject('enterprise-parks', name)
    }),
    context(article) {
      const text = [article.title, article.content || article.detail || article.summary].join('\n');
      return dictionaryContext(archive, [{ text, city: article.city }], { strict: true });
    },
    briefContext(items) {
      return dictionaryContext(archive, items.slice(0, 5).map(item =>
        ({ city: item.city, district: item.district, principal: item.subjectCompany, bound: true, text: [item.title, item.summary, item.detail?.split('【AI 分析')[0]].join('\n') })));
    },
    overrideContext: () => ({ broadBank: false, paymentCompany: false }),
    displaySources: sources => sources
  };
}

module.exports = { openOperationsDictionary };
