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

const historicalUse = '仅作历史字典背景参考。客户需求、当前股权关系、授信条件及正式产品匹配必须分别依据现有证据与规则核实。';
const privateText = /[\p{Cc}\p{Cf}@]|https?:|www\.|(?:^|\D)\d{7,}(?!\d)|(?:客户|个人)(?:名单|身份证|账户号)|联系方式|联系电话|私钥|不得外传|仅限内部|\bsk-[a-z0-9_-]{12,}/iu;
const clean = value => typeof value === 'string' && value.trim() && !privateText.test(value) ? value.trim() : '';

function references(context, scope) {
  const parks = [...(context.clusterParksHits || []).map(row => ({ ...row, park: row.name })), ...(context.parksHits || [])]
    .flatMap(row => {
      const park = clean(row.park), city = clean(row.city), district = clean(row.district);
      return park ? [{ park, ...(city && { city }), ...(district && { district }) }] : [];
    });
  const industries = (context.chainHits || []).flatMap(row => {
    const industry = clean(row.industry), subField = clean(row.subField);
    return industry || subField ? [{ ...(industry && { industry }), ...(subField && { subField }) }] : [];
  });
  const investors = (context.investHits || []).flatMap(row => {
    const institution = clean(row.name);
    const directions = (Array.isArray(row.fields) ? row.fields : [row.fields]).map(clean).filter(Boolean).join('、');
    return institution ? [{ institution, ...(directions && { directions }) }] : [];
  });
  const eligible = rows => [...new Map(rows.map(row => [JSON.stringify(row), row]))]
    .filter(([json]) => json.length <= 100).map(([, row]) => row);
  if (scope === 'operations') return [...eligible(parks).slice(0, 2), ...eligible(industries).slice(0, 2)];
  if (scope === 'advice') return eligible([...investors, ...parks]).slice(0, 2);
  return eligible([...parks, ...industries]).slice(0, 2);
}

// The existing request has priority. Add optional references only while the
// actual serialized envelope still fits its existing byte and input limits.
function withDictionaryReference(context, scope, build, fits) {
  let request = build();
  if (!context || !scope || !fits(request)) return request;
  const entries = [];
  for (const entry of references(context, scope)) {
    const next = build({ use: historicalUse, entries: [...entries, entry] });
    if (!fits(next)) continue;
    entries.push(entry);
    request = next;
  }
  return request;
}

module.exports = { dictionaryContext, withDictionaryReference };
