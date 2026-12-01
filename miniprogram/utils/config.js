'use strict';

const categories = Object.freeze(['政策', '同业', '行业']);
const roles = Object.freeze(['总行管理层', '研究员', '营销团队']);
const cities = Object.freeze(['全国', '上海', '北京', '深圳', '苏州', '成都']);
const industryGroups = Object.freeze([
  { name: '三大先导产业', values: ['集成电路', '生物医药', '人工智能'] },
  { name: '重点产业赛道', values: ['低空经济', '新型储能', '智能机器人', '航空航天', '新能源汽车', '新材料', '高端装备制造', '医疗器械'] },
  { name: '前沿及未来赛道', values: ['大模型', '量子科技', '生物制造', '绿色氢能与核聚变能', '脑机接口', '具身智能', '6G', '深海空天'] }
]);
const industries = Object.freeze(industryGroups.reduce((list, group) => list.concat(group.values), []));
const industryPreferenceLimit = 5;
const serviceOptions = Object.freeze(['融资需求梳理', '结算服务咨询', '产业生态对接', '投融资协调', '政策服务对接']);

module.exports = Object.freeze({
  RUN_MODE: 'SYNTHETIC',
  title: '科技金融情报智能体',
  categories, roles, cities, industryGroups, industries, industryPreferenceLimit, serviceOptions,
  categoryStyle: Object.freeze({ 政策: 'tag-policy', 同业: 'tag-peer', 行业: 'tag-industry' }),
  categoryTone: Object.freeze({ 政策: 'policy', 同业: 'peer', 行业: 'ind' })
});
