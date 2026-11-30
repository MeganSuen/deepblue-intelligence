"use strict";
const { text } = require('./contracts.cjs');
const { requireRule } = require('./failure-contract.cjs');
const chars = value => [...value];
function titleGuard(card, originalTitle) {
  const title = text(card.title, 'TITLE_EMPTY');
  text(originalTitle, 'ORIGINAL_TITLE_EMPTY');
  const copied = (value) => chars(value).length >= 15 && chars(originalTitle).length >= 15 &&
    chars(value).slice(0, 15).join('') === chars(originalTitle).slice(0, 15).join('');
  let finalTitle = title;
  let action = 'UNCHANGED';
  if (chars(title).length > 25 || copied(title)) {
    finalTitle = chars(text(card.summary, 'TITLE_REWRITE_UNAVAILABLE')).slice(0, 25).join('');
    action = chars(title).length > 25 ? 'SUMMARY_TRUNCATED' : 'COPY_REPLACED';
  }
  // Safe addition: historical summary fallback could still reproduce the original.
  requireRule(finalTitle.trim() && !copied(finalTitle), 'TITLE_REWRITE_NEEDS_REVIEW');
  return { ...card, title: finalTitle, titleGuardAction: action };
}
module.exports = { titleGuard };
