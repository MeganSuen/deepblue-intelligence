'use strict';

const categories = Object.freeze(['政策', '同业', '行业']);
const roles = Object.freeze(['总行管理层', '研究员', '营销团队']);
const cities = Object.freeze(['全国', '上海', '北京', '深圳', '苏州', '成都']);
const industryGroups = Object.freeze([
  { name: '数字科技', values: ['人工智能', '集成电路', '工业软件'] },
  { name: '先进产业', values: ['生物医药', '先进制造', '新能源'] }
]);
const serviceOptions = Object.freeze(['融资需求梳理', '结算服务咨询', '产业生态对接', '投融资协调', '政策服务对接']);

module.exports = Object.freeze({
  RUN_MODE: 'SYNTHETIC',
  title: '科技金融情报智能体',
  categories, roles, cities, industryGroups, serviceOptions,
  categoryStyle: Object.freeze({ 政策: 'tag-policy', 同业: 'tag-peer', 行业: 'tag-industry' }),
  categoryTone: Object.freeze({ 政策: 'policy', 同业: 'peer', 行业: 'ind' })
});
