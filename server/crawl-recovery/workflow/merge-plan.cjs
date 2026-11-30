"use strict";
const { requireRule } = require('./failure-contract.cjs');
function sourceShape(sources, dictionary) {
  requireRule(Array.isArray(sources), 'SOURCES_INVALID');
  const unique = new Map();
  for (const source of sources) {
    requireRule(source && typeof source.name === 'string' && source.name.trim() && typeof source.id === 'string', 'SOURCE_INVALID');
    // Historical identity is the display name, not URL or ID.
    if (!unique.has(source.name)) unique.set(source.name, { name: source.name, id: source.id });
  }
  const cleaned = dictionary.displaySources([...unique.values()]);
  const names = cleaned.map(source => source.name);
  return { sources: cleaned, sourceCount: names.length, sourcesDisplay: names.slice(0,3).join('、') + (names.length > 3 ? '等' : '') };
}
function mergePlan(existing, incoming, level, dictionary) {
  requireRule(typeof existing._id === 'string' && existing._id, 'MERGE_TARGET_MISSING');
  const before = sourceShape(existing.sources || [], dictionary);
  const after = sourceShape([...before.sources, ...incoming], dictionary);
  const additions = after.sources.filter(source => !before.sources.some(old => old.name === source.name));
  return { kind: 'MergePlan', operation: additions.length ? 'MERGE_SOURCES' : 'NOOP', targetId: existing._id,
    level, addedSourceCount: additions.length, patch: after,
    precondition: { sources: structuredClone(existing.sources || []), sourceCount: existing.sourceCount },
    preservedFields: ['published','rejected','reviewStatus','eventChainId'], writesPermitted: false };
}
module.exports = { sourceShape, mergePlan };
