"use strict";
const { requireRule } = require('./failure-contract.cjs');
const { SUBJECTS, INDUSTRIES } = require('../dictionary/interface.cjs');
function overrideToFalse(extracted, article, dictionary) {
  requireRule(extracted && typeof extracted.relevant === 'boolean' && article && typeof article.title === 'string' && typeof article.content === 'string', 'OVERRIDE_INPUT_INVALID');
  if (!extracted.relevant) return { relevant: false, reason: 'UPSTREAM_REJECTED' };
  requireRule(typeof extracted.subject === 'string' && typeof extracted.categoryL2 === 'string' && Array.isArray(extracted.industries), 'OVERRIDE_FIELDS_MISSING');
  requireRule(SUBJECTS.includes(extracted.subject) && extracted.industries.every(x=>INDUSTRIES.includes(x)), 'OVERRIDE_FIELDS_UNKNOWN');
  const { subject, categoryL2, industries } = extracted;
  const { title, content } = article; const text = `${title} ${content.slice(0,500)}`;
  const hints = dictionary.overrideContext(article);
  // Ordered first-match rules; false can never become true.
  const rules = [
    ['SECONDARY_MARKET', subject === '企业' && (categoryL2.includes('二级市场') || /股价|涨停|跌停|主力资金|龙虎榜|目标价/.test(text))],
    ['BANK_ROUTINE', subject === '银行' && /信用卡|联名卡|积分|立减金|理财|党建|读书会|全民阅读|捐赠|反洗钱|员工活动|分行换届/.test(text)],
    ['OPINION_WITHOUT_FACTS', subject === '媒体观点' && (!/\d/.test(text) || content.length < 250)],
    ['ROUTINE_DISCLOSURE', subject === '企业' && industries.length === 0 && /独董述职|独立董事|述职报告|年报摘要|季报|股东大会决议|监事会|读书会|内部会议/.test(text)],
    ['RECRUITMENT', /招聘|应届生|笔试|面试通知/.test(title)],
    ['BROAD_BANK_REPORT', hints.broadBank && /一季报|年报|半年报|Q1|Q2|Q3|Q4|季度报告|年度报告/.test(title)],
    ['INTRAGROUP_CAPITAL', title.includes('增资') && /子公司|全资子公司/.test(title)],
    ['PERSONAL_SHARE_TRADE', /之子|之女|之妻|配偶|家族|自然人/.test(title) && /认购|增持|减持/.test(title)],
    ['ROUTINE_MEDICAL_APPROVAL', /药|医药|生物医药|疫苗|医疗器械|创新药|仿制药/.test(text) && /获批|批件|上市许可|受理|纳入优先审评/.test(text) && !/融资|轮|亿元|突破|全球首|首款|重大/.test(text)],
    ['PROCUREMENT', /招标|中标|采购|询价|比选|竞争性磋商/.test(title)],
    ['PAYMENT_COMPANY', hints.paymentCompany]
  ];
  const hit = rules.find(([, matches]) => matches);
  return { relevant: !hit, reason: hit ? hit[0] : null };
}
module.exports = { overrideToFalse };
