'use strict';

const path = require('node:path');
const { parseArgs } = require('node:util');
const { discover, paths, parse, requireCondition: check } = require('./release.cjs');
const { writeProductDetails } = require('../history/marketing-module.cjs');

function selectProductDetails(pack, matches) {
  const data = parse(pack.asset(paths.knowledge).bytes);
  const entities = new Map([...data.products, ...data.services].map(item => [item.id, item]));
  const serviceIds = new Set(data.services.map(item => item.id));
  const selected = Object.create(null);
  for (const match of matches) {
    const item = entities.get(match.id);
    check(item?.name === match.name, 'PRODUCT_NAME_MISMATCH');
    selected[item.id] = serviceIds.has(item.id)
      ? { kind: 'service', name: item.name, description: item.deliverable, conditions: item.prerequisites, risks: [item.boundary] }
      : { name: item.name, description: item.mechanism, conditions: item.conditions.map(condition => condition.test), risks: item.risks };
  }
  pack.verify();
  return selected;
}

function prepare({ kb, 'marketing-sha256': fingerprint }) {
  const { verifiedInput } = require('../prepare-history-preview.cjs');
  const repo = path.resolve(__dirname, '../..');
  const bytes = verifiedInput(path.join(repo, 'miniprogram/demo-data/active-marketing.js'), fingerprint);
  const match = String(bytes).match(/^'use strict';\n\/\/ Local marketing projection, excluded from Git\.\nmodule.exports = (\{.*\});\n$/s);
  check(match, 'INVALID_MARKETING_MODULE');
  const marketing = JSON.parse(match[1]);
  const pack = discover(kb);
  check(marketing.mode === 'HISTORICAL' && marketing.knowledge?.manifest_sha256 === pack.identity.manifest_sha256,
    'PRODUCT_RELEASE_MISMATCH');
  const entries = selectProductDetails(pack, marketing.leads.flatMap(lead => lead.matches).filter(row => row.status === 'verify'));
  writeProductDetails(repo, { manifest: pack.identity.manifest_sha256, entries });
  return Object.keys(entries).length;
}

if (require.main === module) {
  try {
    const { values } = parseArgs({ options: { kb: { type: 'string' }, 'marketing-sha256': { type: 'string' } } });
    console.log(JSON.stringify({ products: prepare(values) }));
  } catch {
    console.error('PRODUCT_DETAILS_PREPARATION_FAILED');
    process.exitCode = 1;
  }
}

module.exports = { selectProductDetails };
