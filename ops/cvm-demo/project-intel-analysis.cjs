'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { hash } = require('../../scripts/simbank/release.cjs');
const { read } = require('./project-history.cjs');

// Standalone passages can be shown beside the report. Institutional claims,
// actual products and confidential content require their own approval.
const sensitive = /仅限内部|不得外传|客户名单|身份证号|微信号|联系电话|联系方式|\b1[3-9]\d{9}\b|[\w.+%-]+@[\w.-]+\.[a-zA-Z]{2,}|BEGIN [A-Z ]*PRIVATE KEY/i;
const institution = /我行|本行|我部|本部|本集团|上银|上海银行/;
const currentPolicy = /授信政策|授信指引|准入名单|白名单|绿色通道|内部(?:机制|政策|口径|审批|要求|规则|标准)|四维赋能|早小硬|12345|智融路演厅/;
const specificProduct = /孵化贷|安企贷|科创(?:[eE]|投联)?贷|银税贷|专精特新贷|研发(?:资金|专项)?贷|认股权(?:贷|融资)|远期共赢|员工持股计划(?:贷|融)|厂房贷|算力贷/;
const mixedPerspective = /(?:我行|本行|我部|本部)(?:已|曾|有|获|现|首|正|也|既|将|与|跟|所|的)/;
const perspectiveAdvice = /(?:我行|本行|我部|本部|上海银行)(?=(?:可(?:以)?|宜|需(?:要)?|应(?:当)?|建议|值得|须|不妨)(?:关注|跟踪|评估|考虑|借鉴|探索|梳理|对接|研究|排查|核实|审慎|结合|优先|提前|主动|持续|进一步|开展|挖掘|观察|了解|识别|研判))/g;
const normalize = text => text.replace(/[\s\p{P}\p{S}]/gu, '');
const sentences = text => text.match(/[^。！？]+[。！？]?/g) || [];

function adapt(row) {
  if (!row.analysis?.trim()) return { segments: [], held: [], reasons: ['no_original_analysis'] };
  const facts = normalize([row.title, row.summary, row.detail].join('\n'));
  const segments = [], held = [];
  for (const [index, text] of row.analysis.trim().split('\n').entries()) {
    if (!text.trim()) { segments.push(text); continue; }
    let disposition = '';
    if (sensitive.test(text)) disposition = 'sensitive_material';
    else if (currentPolicy.test(text)) disposition = 'institutional_policy_unverified';
    else if (mixedPerspective.test(text)) disposition = 'institutional_practice_unverified';
    const adapted = text.replace(perspectiveAdvice, '上海科技银行（模拟）');
    const publicPeer = text.includes('上海银行') && !/我行|本行|我部|本部|本集团/.test(text) &&
      sentences(text).filter(sentence => /上海银行|上银/.test(sentence)).every(sentence => {
        const value = normalize(sentence);
        return value.length >= 10 && facts.includes(value);
      });
    const remaining = adapted.replaceAll('上海科技银行（模拟）', '');
    if (!disposition && institution.test(remaining) && !publicPeer) disposition = 'legacy_identity_or_attribution_unverified';
    if (!disposition && specificProduct.test(text) && !publicPeer &&
        !sentences(text).filter(sentence => specificProduct.test(sentence)).every(sentence => {
          const value = normalize(sentence);
          return value.length >= 10 && facts.includes(value);
        })) disposition = 'product_mapping_unverified';
    if (disposition) held.push({ line: index + 1, reason: disposition });
    else segments.push(adapted);
  }
  return { segments, held, reasons: [] };
}

function project(directory, historyFile) {
  const historical = read('dataset');
  const baselineBytes = fs.readFileSync(historyFile);
  const baselineSha256 = hash(baselineBytes);
  assert.equal(path.basename(historyFile), 'history-' + baselineSha256 + '.json');
  const baseline = JSON.parse(baselineBytes);
  assert.equal(baseline.dataset.mode, 'HISTORICAL');
  const byId = new Map(baseline.dataset.intel.map(row => [row._id, row]));
  assert.equal(byId.size, historical.intel.length);
  const entries = [], decisions = [];
  for (const row of historical.intel) {
    const original = byId.get(row._id);
    assert(original && original.admission === 'APPROVED_PRIVATE' && original.title === row.title &&
      original.publishDate === row.publishDate && original.analysis === '', 'Historical admission mismatch');
    const { segments, held, reasons } = adapt(row);
    const analysis = segments.join('\n').trim();
    const decision = analysis ? held.length ? 'partial' : analysis === row.analysis.trim() ? 'original' : 'adapted' : 'held';
    decisions.push({ id: row._id, importance: row.importance, decision, withheldLines: held, reasons,
      ...(analysis ? { sha256: hash(Buffer.from(analysis)) } : {}) });
    if (analysis) entries.push({ id: row._id, analysis });
  }
  const bytes = Buffer.from(JSON.stringify({ schema: 1, baselineSha256, entries }));
  const sha256 = hash(bytes);
  const counts = { restored: entries.length, importantRestored: decisions.filter(row => row.importance === 'important' && row.decision !== 'held').length,
    decisions: decisions.reduce((totals, row) => ({ ...totals, [row.decision]: (totals[row.decision] || 0) + 1 }), {}) };
  fs.writeFileSync(path.join(directory, 'intel-analysis-' + sha256 + '.json'), bytes, { mode: 0o600, flag: 'wx' });
  fs.writeFileSync(path.join(directory, 'ANALYSIS-MIGRATION.json'), JSON.stringify({ sha256, baselineSha256, counts, decisions }, null, 2) + '\n',
    { mode: 0o600, flag: 'wx' });
  return { sha256, ...counts };
}

if (require.main === module) console.log(JSON.stringify(project(...process.argv.slice(2))));
module.exports = { adapt };
