'use strict';

const { createBusiness } = require('./business-state');
const dataset = require('../demo-data/dataset');
const agent = require('./agent-transport');
const storedEnrichment = (() => {
  try { return require('../demo-data/active-enrichment'); } catch { return null; }
})();
const storedLegacyMarketing = (() => {
  try { return require('../demo-data/active-legacy-marketing'); } catch { return null; }
})();

module.exports = createBusiness({ dataset, agent, storedEnrichment, storedLegacyMarketing,
  loadMarketing: () => require('../demo-data/active-marketing') });
