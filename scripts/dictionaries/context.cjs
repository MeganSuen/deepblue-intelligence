'use strict';

const contextKinds = [
  ['chainHits', 'enterprise-chain', 5, ['industry', 'subField']],
  ['sasacHits', 'enterprise-sasac', 3, ['industry', 'parentGroup']],
  ['parksHits', 'enterprise-parks', 2, ['city', 'district', 'park']],
  ['clusterParksHits', 'cluster-parks', 3, ['city', 'district']],
  ['investHits', 'invest-institutions', 4, ['lists', 'fields']]
];

function dictionaryContext(archive, rows, { strict = false } = {}) {
  return Object.fromEntries(contextKinds.map(([field, kind, limit, fields]) => {
    const chosen = new Map();
    for (const { text, city } of rows) {
      if (kind === 'enterprise-parks' && city && city !== '上海') continue;
      const result = archive.mentions(kind, text, limit);
      if (strict && ['MISSING', 'INVALID_ASSET'].includes(result.status)) throw Error('OPERATIONS_DICTIONARY_INVALID');
      for (const candidate of result.candidates ?? []) {
        const [{ values }] = candidate.variants;
        if (kind === 'enterprise-parks' && values.city !== '上海' ||
          kind === 'cluster-parks' && city && city !== '全国' && values.city !== city) continue;
        if (chosen.size < limit && !chosen.has(candidate.name)) {
          const selected = Object.fromEntries(fields.filter(key => values[key] !== undefined).map(key => {
            const value = values[key];
            return [key, Array.isArray(value) ? value.slice(0, 3).map(entry => String(entry).slice(0, 60))
              : String(value).slice(0, 100)];
          }));
          chosen.set(candidate.name, { name: candidate.name, ...selected });
        }
      }
      if (chosen.size >= limit) break;
    }
    return [field, [...chosen.values()]];
  }));
}

module.exports = { dictionaryContext };
