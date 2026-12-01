'use strict';

const { prepare } = require('../../scripts/history/transform.cjs');
const { multiDateFixture } = require('../history-preview/fixtures.cjs');

const digest = 'a'.repeat(64);
function marketingFixture() {
  const fixture = multiDateFixture();
  const { dataset } = prepare(fixture.intel, fixture.briefs, fixture.sources);
  const knowledge = { package_id: 'shanghai-tech-bank', knowledge_version: '2.4.1',
    schema_version: '3.1.0', manifest_sha256: 'b'.repeat(64) };
  const runs = ['policy-one', 'policy-two', 'unreviewed'].map((id, index) => {
    const intel = dataset.intel.find(item => item._id === id);
    const scope = { subject: '合成主体 ' + index, project: '合成项目', transaction: '合成交易 ' + index, purpose: '核实合成用途' };
    const as_of = '2026-11-07';
    const input = { scope, as_of, financing_preference: 'unconfirmed', signals: {
      demo: { state: 'asserted', value: true, ref: 'intel:' + id + '#detail:p1', scope, observed_at: intel.publishDate }
    } };
    const statuses = index === 0 ? ['verify', 'verify', 'research_only', 'excluded'] : ['verify'];
    const sourceId = 'FK-S-MARKETING-TEST';
    const lane = index === 1 ? 'independent_service_or_transfer' : 'cash_debt_candidates';
    const rawMatches = statuses.map((status, position) => {
      const candidate = 'FK-P-MARKETING-' + index + '-' + position;
      const rule_id = 'FK-R-MARKETING-' + index + '-' + position;
      return { candidate, name: '合成方案 ' + index + '-' + position, status, scope, financing_preference: 'unconfirmed',
        channel: index === 1 ? 'partner_consultation' : 'operating_conversation',
        rule_id, triggered_rule_ids: [rule_id], path_diagnostics: [{ rule_id, source_ids: [sourceId] }], source_ids: [sourceId],
        signals: ['demo'], need: '合成规则依据', next_action: '合成规则下的待核行动',
        pending_evidence: ['borrower', 'goods_order'], common_evidence: { pending_evidence: ['borrower'] },
        alternatives_to_verify: index === 0 && position === 0 ? ['FK-P-MARKETING-0-1'] : [],
        handoff: index === 0 && position === 0 ? ['FK-P-MARKETING-0-2'] : [],
        recommendation_position: { key: index === 1 ? candidate : lane, lane,
          relations: index === 0 && position === 1 ? [{ kind: 'specializes_same_gap', target: 'FK-P-MARKETING-0-0' }] : [] }
      };
    });
    const rawUnits = [{ scope, entry: rawMatches[0].recommendation_position.key, lane, net_gap_count: index === 1 ? 0 : 1,
      offers: rawMatches.filter(row => row.status === 'verify').map(row =>
        ({ candidate: row.candidate, status: row.status, relations: row.recommendation_position.relations })) }];
    const result = { knowledge, as_of, source: { kind: 'historical', intel_id: id, published_at: intel.publishDate,
      source_names: intel.sources.map(row => row.name), event_date: null, dataset_version: dataset.version, dataset_sha256: digest },
      retrieval: { products: [{ id: 'KEYWORD-HIT-ONLY', title: '仅关键词命中' }] },
      citations: { entities: rawMatches.map(row =>
        ({ id: row.candidate, name: row.name, status: row.status === 'research_only' ? 'research_only' : 'simulation_discussion' })),
      rules: rawMatches.map(row => ({ id: row.rule_id, candidate: row.candidate, source_ids: [sourceId] })),
      sources: [{ id: sourceId, title: '合成引用' }] },
      matches: structuredClone(rawMatches), opportunity_units: structuredClone(rawUnits)
    };
    return { result, input, rawMatches, rawUnits };
  });
  return { dataset, digest, runs };
}

module.exports = { marketingFixture };
