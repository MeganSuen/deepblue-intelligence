"use strict";
// All named entities/domains here are made up. No historical dictionary payload.
module.exports = Object.freeze({
  dataClass: 'SYNTHETIC', keywords: ['合成','研发','集成电路'], trustedHosts: ['trusted.example.test'], blockedHosts: ['blocked.example.test'],
  blockedSourceNames: ['合成不可信来源'], blacklist: ['合成黑名单词'], smallPlaces: ['合成外地县'],
  cities: ['全国','上海','北京','深圳','苏州','杭州'], broadBanks: ['合成大型银行'], paymentCompanies: ['合成支付机构'],
  chain: [{ name: '合成芯源公司', aliases: ['合成芯源'] }], sasac: [{ name: '合成市属公司', aliases: ['合成市属'] }],
  parks: [{ name: '合成芯源公司', aliases: ['合成芯源'], city: '上海', district: '浦东新区', park: '合成科技园' }],
  clusters: [{ name: '合成科技园', aliases: [] }]
});
