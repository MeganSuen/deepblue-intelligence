'use strict';
const { check, categoryOf, timestamp, unique, eligible } = require('./contracts.cjs');
const PROVINCE = Object.freeze(Object.fromEntries([['江苏省',['苏州','南京','无锡','常州','南通','盐城','泰州']],['浙江省',['杭州','宁波','绍兴','温州']],['四川省',['成都']]].flatMap(([p,cs])=>cs.map(c=>[c,p]))));
const PROVINCES = ['江苏省','浙江省','四川省'];
const ROLE_BONUS = { 总行管理层: { 政策:20,同业:20,行业:-10 },研究员:{政策:5,同业:0,行业:20},营销团队:{政策:5,同业:5,行业:15},所有角色:{} };
const REGION = ['全国','上海','宁波','南京','杭州','天津','成都','深圳','北京','苏州','香港','无锡','绍兴','南通','常州','盐城','温州','前海','深汕特别合作区','泰州',...PROVINCES];
const { cityLabels } = require('../../../miniprogram/utils/intel-geography.js');
function score(row, now, { userCity='全国', businessRole='所有角色', userIndustries=[], priorityIndustries={}, themeMode=false } = {}) {
  now = timestamp(now); check(Object.hasOwn(ROLE_BONUS, businessRole), 'INVALID_ROLE');
  const cat = categoryOf(row), cities = cityLabels(row.city), inds = row.industries || [], important = row.importance === 'important';
  const days = (now - timestamp(row.publishTime || row.createdAt || now)) / 86400000;
  let value = (important ? 100 : 60) + (ROLE_BONUS[businessRole][cat] || 0);
  if (userCity && userCity !== '全国' && !PROVINCES.includes(userCity) && cities.includes(userCity)) value += ({总行管理层:8,研究员:12,营销团队:20,所有角色:10})[businessRole];
  if (cities.some(city => PROVINCES.includes(city))) value += ({总行管理层:15,研究员:10,营销团队:0,所有角色:5})[businessRole];
  if (cities.includes('全国')) value += 20;
  if (userCity === '全国' && cities.some(city => ['北京','上海','深圳'].includes(city))) value += 4;
  if (userCity !== '全国' && PROVINCE[userCity] && cities.includes(PROVINCE[userCity])) value += 5;
  value += inds.filter(x=>userIndustries.includes(x)).length * 5;
  const weights = inds.map(x=>priorityIndustries[x] || 0); check(weights.every(Number.isFinite), 'INVALID_WEIGHTS');
  value += Math.max(0, ...weights);
  value += days <= 1 ? 15 : days <= 3 ? 10 : days <= 7 ? 5 : 0;
  if (businessRole !== '所有角色') {
    const regions = businessRole === '总行管理层' ? ['全国','上海','北京','深圳',...PROVINCES] : REGION;
    if (cities.length && !cities.some(city => regions.includes(city) || regions.includes(PROVINCE[city])) && !important) value -= 30;
  }
  if (themeMode) { if (cat === '行业') value += 300; if (row.manualImport === true) value += 100; value -= inds.length >= 8 ? 250 : inds.length >= 5 ? 100 : 0; }
  return value;
}
function candidates(rows, category, now, {priorityIndustries={},themeIndustries=[]} = {}) {
  unique(rows.map(r=>r._id)); check(rows.every(r=>eligible(r) && categoryOf(r) === category), 'INELIGIBLE_CANDIDATE');
  const sorted = rows.filter(r=>category !== '行业' || (r.industries || []).length < 8).map(row=>({row, value:score(row,now,{priorityIndustries})})).sort((a,b)=>b.value-a.value || (a.row._id < b.row._id ? -1 : 1)).map(x=>x.row);
  if (category !== '行业') return sorted.slice(0,10);
  const representatives = sorted.filter(r=>(r.industries || []).some(i=>themeIndustries.includes(i))).slice(0,2);
  const ids = new Set(representatives.map(r=>r._id));
  // Legacy reserves two representatives, but fill can contain additional theme rows.
  return [...representatives,...sorted.filter(r=>!ids.has(r._id)).slice(0,10-representatives.length)];
}
function rankedPool(rows, indexes) {
  check(Array.isArray(indexes) && indexes.length > 0 && indexes.length <= Math.min(10,rows.length), 'MALFORMED_RANKING');
  check(indexes.every(i=>Number.isInteger(i) && i>=0 && i<rows.length) && new Set(indexes).size === indexes.length, 'MALFORMED_RANKING');
  return indexes.map(i=>rows[i]);
}
module.exports = { score, candidates, rankedPool };
