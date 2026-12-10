'use strict';

const { openDictionaries } = require('../../../scripts/dictionaries/archive.cjs');
const { dictionaryContext } = require('../../../scripts/dictionaries/context.cjs');
const { cities } = require('../../../miniprogram/utils/config');
const { placeLabels } = require('../../../miniprogram/utils/intel-geography');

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

  // Only a single, explicit city label can be normalized. Composite labels remain distinct.
  function normalizeCity(value) {
    const base = value.endsWith('市') ? value.slice(0, -1) : value;
    return Object.hasOwn(cityParks, base) ? base : value;
  }

  function normalizeGeography(city, district, park) {
    const directory = Object.hasOwn(cityParks, city) ? cityParks[city] : {};
    const districts = placeLabels(district).map(label => {
      const local = label.startsWith(city + '市') ? label.slice(city.length + 1)
        : city && label.startsWith(city) ? label.slice(city.length) : label;
      return Object.keys(directory).find(name => name === local || name === local + '区') || local;
    });
    const parks = placeLabels(park).map(label => {
      const allParks = [...new Set(Object.values(directory).flat())];
      const local = label.startsWith(city + '市') ? label.slice(city.length + 1) : label;
      return allParks.includes(local) ? local : label;
    });
    return { districts: [...new Set(districts)], parks: [...new Set(parks)] };
  }

  return {
    prefilter: article => Boolean(approvedHost) && new URL(article.url).hostname === approvedHost,
    trusted: url => new URL(url).hostname === approvedHost && accepted(archive.trusted(url)),
    knownCity: city => city === '' || city === '全国' || Object.hasOwn(cityParks, city) || cities.includes(city),
    normalizeCity,
    normalizeGeography,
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
        ({ city: item.city, text: [item.title, item.summary, item.detail?.split('【AI 分析')[0]].join('\n') })));
    },
    overrideContext: () => ({ broadBank: false, paymentCompany: false }),
    displaySources: sources => sources
  };
}

module.exports = { openOperationsDictionary };
