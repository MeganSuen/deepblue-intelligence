'use strict';

const { nameKey } = require('./archive.cjs');
const { cityLabels, placeLabels } = require('../../miniprogram/utils/intel-geography');

// An archived tag identifies a candidate. Require an independent anchor in
// the headline/lead and do not transfer the parent's identity to its subsidiary.
function verifiedPrincipal(item) {
  const name = item.subjectCompany?.trim();
  const key = nameKey(name);
  if (!key || key.length < 2) return '';
  const lead = [item.title, item.summary, item.detail?.split(/\n\s*\n/)[0]]
    .map(value => String(value || '').normalize('NFKC').toLowerCase());
  const anchored = lead.some(text => text.startsWith(key) ||
    text.split(/[，,。；：\n]/).some(clause => clause.trim().startsWith(key)));
  if (!anchored || lead.some(text => {
    return text.split(key).slice(1).some(tail =>
      /^(?:的)?(?:全资|控股|旗下|下属)?(?:子公司|子企业|分公司|股东.{0,18}(?:转让|减持|增持))/.test(tail));
  })) return '';
  return name;
}

const relationFields = { chainHits: 'enterprise-chain', sasacHits: 'enterprise-sasac' };

function effectiveFields(item, dictionaries) {
  const subjectCompany = verifiedPrincipal(item);
  const fields = { subjectCompany };
  for (const [field, kind] of Object.entries(relationFields)) {
    const result = subjectCompany && dictionaries?.subject(kind, subjectCompany);
    fields[field] = result?.status === 'MATCH' ? [result.candidates[0].name] : [];
  }
  return fields;
}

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
    for (const row of rows) {
      const { text, city, principal, district } = row;
      const cities = cityLabels(city).filter(name => name !== '全国');
      if (kind === 'enterprise-parks' && cities.length && !cities.includes('上海')) continue;
      const corporate = ['enterprise-chain', 'enterprise-sasac', 'enterprise-parks'].includes(kind);
      if (corporate && row.bound && !principal) continue;
      const result = corporate && principal && archive.subject
        ? archive.subject(kind, principal) : archive.mentions(kind, text, limit);
      if (strict && ['MISSING', 'INVALID_ASSET'].includes(result.status)) throw Error('OPERATIONS_DICTIONARY_INVALID');
      if (result.status && result.status !== 'MATCH') continue;
      const candidates = result.candidates || [];
      if (corporate && candidates.length !== 1) continue;
      for (const candidate of candidates) {
        const [{ values }] = candidate.variants;
        if (corporate && !principal && !verifiedPrincipal({ title: text, subjectCompany: candidate.name })) continue;
        if (kind === 'enterprise-parks' && (values.city !== '上海' || !values.park || !text.includes(values.park))) continue;
        if (kind === 'cluster-parks' && cities.length && !cities.includes(values.city)) continue;
        const districts = placeLabels(district);
        if (values.district && districts.length && !districts.includes(values.district)) continue;
        if (row.advice) {
          const anchor = kind === 'enterprise-parks' ? values.park : candidate.name;
          if (!row.advice.includes(anchor)) continue;
          if (kind === 'invest-institutions' && !values.fields?.length) continue;
        }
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

module.exports = { relationFields, effectiveFields, verifiedPrincipal, dictionaryContext, withDictionaryReference };
