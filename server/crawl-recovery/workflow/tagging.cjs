"use strict";
const { parse, text } = require('./contracts.cjs');
const { requireRule } = require('./failure-contract.cjs');
const { normalizeFingerprint } = require('./dedupe.cjs');
const { normalizeGeography } = require('../../../miniprogram/utils/intel-geography.js');
async function tagging(context, call, dictionary) {
  const result = parse(await call('generateTags', { id: context.id, finalTitle: context.card.title,
    contentData: context.card, city: context.extracted.city, dictionaryContext: context.dictionaryContext }, [context.id]));
  for (const key of ['subjectCompany','district','park','eventFingerprint']) text(result[key], `TAG_${key.toUpperCase()}_INVALID`, { empty: true, max: 1000 });
  const name = result.subjectCompany.trim();
  const article = context.article;
  const facts = article ? [article.title, article.content].join('\n') : context.card.detail;
  const supported = name && facts?.includes(name) ? name : '';
  const subject = dictionary.principal ? dictionary.principal({ ...context.card, subjectCompany: supported }) : supported;
  const entity = dictionary.entities(subject);
  const normalize = dictionary.normalizeGeography || normalizeGeography;
  let { districts, parks } = normalize(context.extracted.city, result.district, result.park);
  if (districts.length > 5) districts = [];
  if (parks.length > 3) parks = [];
  // A registered address alone is not evidence of the event's location.
  for (const location of entity.parks) {
    if (!facts?.includes(location.district)) districts = districts.filter(x => x !== location.district);
    if (!facts?.includes(location.park)) parks = parks.filter(x => x !== location.park);
  }
  return { subjectCompany: subject, district: districts.join('、'), park: parks.join('、'),
    eventFingerprint: normalizeFingerprint(result.eventFingerprint), chainHits: [...new Set(entity.chain.map(x=>x.name))], sasacHits: [...new Set(entity.sasac.map(x=>x.name))] };
}
module.exports = { tagging };
