'use strict';

const { placeLabels } = require('./intel-geography');

const dayMs = 86400000;
const roleWeights = {
  总行管理层: { 政策: 20, 同业: 20, 行业: -10 },
  研究员: { 政策: 5, 同业: 0, 行业: 20 },
  营销团队: { 政策: 5, 同业: 5, 行业: 15 }
};
const provinces = {
  苏州: '江苏省', 南京: '江苏省', 无锡: '江苏省', 常州: '江苏省', 南通: '江苏省', 盐城: '江苏省', 泰州: '江苏省',
  杭州: '浙江省', 宁波: '浙江省', 绍兴: '浙江省', 温州: '浙江省', 成都: '四川省'
};
const headquarters = new Set(['全国', '上海', '北京', '深圳', '江苏省', '浙江省', '四川省']);
const researchAndMarketing = new Set([...headquarters, ...Object.keys(provinces), '天津', '香港', '前海', '深汕特别合作区']);
const roleRegions = { 总行管理层: headquarters, 研究员: researchAndMarketing, 营销团队: researchAndMarketing };
const dalinghaowan = new Set(['交大医疗机器人产业园', '上海交通大学国家大学科技园', '紫竹国家高新技术产业开发区']);

function dateNumber(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const parsed = new Date(date + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date
    ? parsed.getTime() : null;
}

function effectiveDate(item, evidence) {
  if (evidence) return evidence.ingestedAt;
  const enteredAt = typeof item.createdAt === 'string' ? Date.parse(item.createdAt) : NaN;
  return Number.isFinite(enteredAt) ? enteredAt : dateNumber(item.ingestedDate) ?? dateNumber(item.publishDate);
}

function latestIntelDate(items, evidence) {
  let latest = null;
  for (const item of items) {
    const date = effectiveDate(item, evidence?.get(item._id));
    if (date !== null && (latest === null || date > latest)) latest = date;
  }
  return latest;
}

function geographyScore(item, { city, district, parks = [] }, directory, evidence) {
  if (item.city === '全国') return 6;
  if (city === '全国' || item.city !== city) return 0;
  const districts = placeLabels(item.district || evidence?.district);
  const tags = placeLabels(item.park || evidence?.park);
  const inDistrict = Boolean(district && districts.includes(district));
  const matchingParks = parks.filter(park => {
    if (districts.length && !inDistrict) return false;
    const byDistrict = directory?.get(city);
    const locations = [...(byDistrict || [])].filter(([, names]) => [...names].includes(park));
    if (inDistrict && districts.length === 1) {
      return !locations.length || locations.some(([name]) => name === district);
    }
    return locations.length === 1 && locations[0][0] === district;
  });
  if (tags.some(tag => matchingParks.includes(tag))) return 25;
  if (!tags.length && matchingParks.length) {
    const text = [item.title, item.summary, item.detail].join('\n');
    if (matchingParks.some(park => text.includes(park) ||
      (city === '上海' && dalinghaowan.has(park) && text.includes('大零号湾')))) return 15;
  }
  return inDistrict ? 18 : 6;
}

function rankIntel(items, settings, latestDate, priority = {}, directory, evidence) {
  const interests = new Set(settings.industries);
  const regions = roleRegions[settings.role];
  return items.map(item => {
    const archived = evidence?.get(item._id);
    const date = effectiveDate(item, archived);
    const labels = [...new Set(item.industries)];
    const industryScore = 20 * Math.min(3, labels.filter(label => interests.has(label)).length);
    const priorityScore = Math.max(0, ...labels.map(label => priority[label] ?? 0));
    const important = item.importance === 'important';
    const age = date === null || latestDate === null ? Infinity : Math.max(0, (latestDate - date) / dayMs);
    const freshness = Math.max(-20, 28 - 1.8 * age * (important ? 0.6 : 1));
    const outside = regions && !regions.has(item.city) && !regions.has(provinces[item.city]);
    const score = 100 + (roleWeights[settings.role]?.[item.category] ?? 0) + industryScore + priorityScore +
      geographyScore(item, settings, directory, archived) + (important ? 10 : 0) + freshness +
      (item.sasacHits?.length || archived?.sasac ? 12 : 0) + (item.chainHits?.length || archived?.chain ? 10 : 0) +
      (!important && outside ? -40 : 0);
    return { item, date: date ?? -Infinity, score };
  }).sort((a, b) => b.score - a.score || b.date - a.date ||
    (a.item._id < b.item._id ? -1 : a.item._id > b.item._id ? 1 : 0)
  ).map(({ item }) => item);
}

module.exports = { latestIntelDate, rankIntel };
