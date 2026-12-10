'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { chatRules, deepMode, fallbackAnswer, chatPreview, renderAnswer } = require('../../scripts/agent/answer.cjs');

const formal = { id: 'fixture-cash', name: '示例现金管理服务', status: 'simulation_discussion' };
const partner = { id: 'fixture-partner', name: '示例合作咨询产品', status: 'partner_reference' };
const notScoped = { id: 'fixture-other', name: '示例专项信贷', status: 'simulation_discussion' };
const refs = [{ id: 'k1', product: formal, title: '资金管理', text: '先核对是否确有预算或权限管理需求。' },
  { id: 'k2', product: partner, title: '外部咨询', text: '仅在客户有意愿时考虑。' }];
const context = { intel: [], knowledge: refs, catalog: [formal, partner, notScoped] };

test('plain Markdown retains quotes, paragraphs, tables, emphasis and ordered or unordered lists', () => {
  const markdown = [
    '**先确认是否到账。** 报道说"拟建设"，未披露到账安排。',
    '',
    '## 资金用途与待核项',
    '',
    '| 方向 | 先问什么 |',
    '| --- | --- |',
    '| 研发 | 已有预算吗？ |',
    '',
    '1. 与财务负责人核实需要。',
    '- 区分咨询与正式尽调。'
  ].join('\n');
  assert.equal(renderAnswer(markdown, context).answer, markdown);
  assert.equal(renderAnswer(markdown.replaceAll('\n', '\r\n'), context).answer, markdown);
  assert.equal(renderAnswer(markdown, context).sections[0].markdown, markdown);
});

test('only program-mapped products are labeled in the reference list, with partner status distinct', () => {
  const consulted = renderAnswer('先询问企业需要，再考虑财资服务。', context);
  assert.deepEqual(consulted.sections[0].sources, [
    { id:'k1', type:'knowledge', title:formal.name, excerpt:refs[0].text, product:formal },
    { id:'k2', type:'knowledge', title:partner.name, excerpt:refs[1].text, product:partner }
  ]);
  assert.doesNotMatch(consulted.answer, /示例|已确认/);
  assert.equal(consulted.lead, undefined);
  assert.throws(() => renderAnswer('可办理示例**专项信贷**。', context), { rule:'PRODUCT_NAME_UNVERIFIED' });
  assert.throws(() => renderAnswer('推荐产品：不存在的专项贷。', context), { rule:'PRODUCT_NAME_UNVERIFIED' });
  assert.throws(() => renderAnswer('**本行正式产品是**不存在的专项贷。', context), { rule:'PRODUCT_NAME_UNVERIFIED' });
  assert.throws(() => renderAnswer('建议办理“虚构快贷”。', context), { rule:'PRODUCT_NAME_UNVERIFIED' });
  assert.doesNotThrow(() => renderAnswer('推荐产品：“示例现金管理服务”', context));
});

test('retired chat envelopes, HTML, external links, controls and internal IDs cannot appear as answers', () => {
  assert.throws(() => renderAnswer('{"facts":[],"analysis":[', context), { rule:'LEGACY_CHAT_ENVELOPE' });
  assert.throws(() => renderAnswer('{"facts":[],"analysis":[],"actions":[],"products":[]}', context), { rule:'LEGACY_CHAT_ENVELOPE' });
  for (const body of ['<img src=x>', '[进入](/other)', 'https://example.invalid', '非法\0控制', 'FK-K-fake']) {
    assert.throws(() => renderAnswer(body, context), { rule:'UNSAFE_MARKDOWN' });
  }
  assert.throws(() => renderAnswer('  \n', context), /EMPTY_MODEL_RESPONSE/);
});

test('standard and unpublished deep formats retain the original business distinctions', () => {
  assert.match(fallbackAnswer(true).answer, /^你好/);
  assert.match(chatRules, /标准快答约600字/);
  assert.match(chatRules, /融资公告不等于到账/);
  assert.match(chatRules, /先了解经营需求、资金计划和服务意愿，再核正式材料/);
  assert.match(deepMode, /深度分析约1500字/);
  assert.ok(!chatRules.includes(deepMode));
});

test('preview holds unfinished Markdown and unsafe blocks, while the final renderer retains normal text', () => {
  const first='**先核事实。**';
  const partial=first+'\n\n| 情况 | 下一步 |\n| --- | --- |\n';
  assert.equal(chatPreview(partial,context),first);
  const table=partial+'| 未知 | 核对范围 |\n\n';
  assert.equal(chatPreview(table,context),table.trim());
  assert.equal(chatPreview(first+'\n\n已知 https://example.invalid\n\n',context),'');
  assert.equal(chatPreview(first+'\n\n推荐产品：虚构快贷。\n\n',context),'');
});
