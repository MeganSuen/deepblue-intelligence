'use strict';

const { nameKey, declaration, actorClause, withoutDeclaration } = require('../../server/crawl-recovery/dedupe/index.cjs');
const { cityLabels, placeLabels } = require('../../miniprogram/utils/intel-geography');

// Only admitted reporting can establish a local alias. Never use the analysis
// section, a shared substring, or an unrelated article as an identity source.
const factText = item => [item.title, item.summary, item.detail?.split('【AI 分析')[0]]
  .filter(Boolean).join('\n').normalize('NFKC');
const clause = /[,。;:!?\n]/u;

// A name may follow a role or an organization description inside a clause.
// Require a boundary on the left; a suffix of another legal name is not an alias.
function actorBoundary(prefix) {
  return !actorClause(prefix) || /(?:企业|厂商|主体为|子公司|旗下|与|联合|携手|同意|[“「"\s])$/u.test(prefix);
}
function sourceIdentity(item, left, right, dictionaries) {
  const a = nameKey(left), b = nameKey(right);
  if (!a || !b) return undefined;
  const owners = new Set();
  for (const match of factText(item).toLowerCase().matchAll(declaration)) {
    const alias = nameKey(match[1]);
    if (alias !== a && alias !== b) continue;
    const full = alias === a ? b : a;
    const before = match.input.slice(0, match.index).split(clause).at(-1).trim();
    owners.add(before.endsWith(full) && actorBoundary(before.slice(0, -full.length)) ? full : before);
  }
  if (owners.size > 1) return undefined;
  if (a === b) return true;
  if (owners.has(a) || owners.has(b)) return true;
  if (owners.size) {
    const owner = [...owners][0];
    const legal = /(?:有限公司|有限责任公司|股份公司)$/;
    return legal.test(owner) && (legal.test(a) || legal.test(b)) &&
      !owner.endsWith(a) && !owner.endsWith(b) ? false : undefined;
  }
  return dictionaries.sameEntity?.(left, right);
}

// A different actor is legitimate only when the cited clause connects both
// named parties. Co-occurrence elsewhere in the article is insufficient.
function transactionParty(quote, actor, principal) {
  const text = withoutDeclaration(quote.normalize('NFKC')).toLowerCase();
  const from = nameKey(actor), to = nameKey(principal);
  if (!from || !to) return false;
  const sentence = actorClause(text);
  if (!sentence.startsWith(from)) return false;
  const rest = sentence.slice(from.length);
  // Bind the object to the transaction verb, not a mention in another clause.
  const link = /^(?:(?:公告|披露)(?:称)?,?)?(?:已|拟|宣布|计划|完成|正式|将|共同|联合|支付完毕|以[\d.]+[万亿]?元)*(收购|出售|受让|转让|投资|领投|跟投|增资|与|向|对)(?:了|对|向)?\s*/u.exec(rest);
  if (!link) return false;
  const object = rest.slice(link[0].length);
  if (!object.startsWith(to)) return false;
  const tail = object.slice(to.length);
  if (!/^(?:$|[,。;:\s\d]|的|股权|股份比例|已签|签|达成|开展|完成|合作|增资|投资|收购)/u.test(tail)) return false;
  return !['与','向','对'].includes(link[1]) || /签|合作|增资|投资|收购|转让/.test(tail.split(clause)[0]);
}

function supportsActor(item, actor, quote, dictionaries) {
  const principal = item.subjectCompany;
  if (sourceIdentity(item, actor, actor, dictionaries) !== true) return false;
  return !principal || sourceIdentity(item, principal, actor, dictionaries) === true ||
    transactionParty(quote, actor, principal);
}

function verifiedPrincipal(item) {
  const name = item.subjectCompany?.trim();
  const key = nameKey(name);
  if (!key || key.length < 2) return '';
  const lead = factText({ ...item, detail: item.detail?.split(/\n\s*\n/)[0] }).toLowerCase();
  let anchored = false;
  for (const part of lead.split(clause)) {
    for (let i = part.indexOf(key); i >= 0; i = part.indexOf(key, i + key.length)) {
      const prefix = part.slice(0, i), tail = part.slice(i + key.length);
      if (/^[a-z0-9]/.test(key) && /[a-z0-9]$/.test(prefix) ||
          /[a-z0-9]$/.test(key) && /^[a-z0-9]/.test(tail)) continue;
      // A target becoming the buyer's subsidiary does not disqualify the buyer.
      if (/^(?:的)?(?:全资|控股|旗下|下属)?(?:子公司|子企业|分公司|股东.{0,18}(?:转让|减持|增持))/.test(tail)) {
        if (!/成为$/.test(prefix)) return '';
        continue;
      }
      // A longer named organization acting here is not the shorter candidate.
      if (/^(?:科技|实业|控股|集团|股份|有限|投资|发展|产业)*(?:有限公司|有限责任公司|集团公司|股份公司)/.test(tail) ||
          /^(?:科技|集团|控股|股份|银行)(?=宣布|完成|发布|签署|拟|已|获)/.test(tail)) continue;
      if (!actorBoundary(prefix)) continue;
      if (!actorClause(prefix) || /^(?:完成|宣布|发布|签署|成立|于|获|启动|达成|[“”"():])/.test(actorClause(tail))) anchored = true;
    }
  }
  return anchored ? name : '';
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

module.exports = { supportsActor, sourceIdentity, relationFields, effectiveFields, verifiedPrincipal, dictionaryContext, withDictionaryReference };
