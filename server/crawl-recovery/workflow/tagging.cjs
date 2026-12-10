"use strict";
const { parse, text } = require('./contracts.cjs');
const { requireRule } = require('./failure-contract.cjs');
const { normalizeFingerprint } = require('./dedupe.cjs');
function split(value) { return [...new Set(value.replace(/[,，]/g,'、').split('、').map(x=>x.trim()).filter(Boolean))]; }
async function tagging(context, call, dictionary) {
  const result = parse(await call('generateTags', { id: context.id, finalTitle: context.card.title,
    contentData: context.card, city: context.extracted.city, dictionaryContext: context.dictionaryContext }, [context.id]));
  for (const key of ['subjectCompany','district','park','eventFingerprint']) text(result[key], `TAG_${key.toUpperCase()}_INVALID`, { empty: true, max: 1000 });
  const subject = result.subjectCompany.trim();
  const article = context.article;
  const mentioned = !article || [article.title, article.content].some(value => value?.includes(subject));
  const entity = dictionary.entities(mentioned ? subject : '');
  const city = context.extracted.city;
  let districts = split(result.district).map(x => x.replace(/^(上海市?|北京市?|深圳市?|江苏省|浙江省)/u,''));
  districts = [...new Set(districts)].filter(Boolean);
  let parks = split(result.park);
  if (dictionary.normalizeGeography) {
    ({ districts, parks } = dictionary.normalizeGeography(city, result.district, result.park));
  }
  if (districts.length > 5) districts = [];
  if (parks.length > 3) parks = [];
  if (city === '上海') {
    const local = entity.parks.filter(row => row.city === city);
    if (!districts.length) districts = [...new Set(local.map(row=>row.district).filter(Boolean))];
    if (!parks.length) parks = [...new Set(local.filter(row=>!row.district || districts.includes(row.district)).map(row=>row.park).filter(Boolean))];
  }
  // Repeat caps after dictionary backfill; the legacy code did not consistently do this.
  requireRule(districts.length <= 5 && parks.length <= 3, 'TAG_GEOGRAPHY_OVERFLOW');
  // A nonlocal entity mapping must never populate a different city's location.
  if (city !== '上海' && entity.parks.some(row=>row.city === '上海')) {
    districts = districts.filter(x=>!entity.parks.some(row=>row.city === '上海' && row.district === x));
    parks = parks.filter(x=>!entity.parks.some(row=>row.city === '上海' && row.park === x));
  }
  return { subjectCompany: subject, district: districts.join('、'), park: parks.join('、'),
    eventFingerprint: normalizeFingerprint(result.eventFingerprint), chainHits: [...new Set(entity.chain.map(x=>x.name))], sasacHits: [...new Set(entity.sasac.map(x=>x.name))] };
}
module.exports = { tagging };
