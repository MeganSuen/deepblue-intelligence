"use strict";
const { validateContent } = require('./content-contract.cjs');
const PEER_CARD_CONTRACT = Object.freeze({ category: '同业',
  factDimensions: ['actor','action','mechanism','audience'], optionalFactDimensions: ['timing'],
  semanticChecks: ['observableFacts','transferableImplications','factAnalysisSeparated','supportedImplications','noInternalAdvice'],
  writingRequirements: ['State which bank took which product, mechanism, cooperation or service action, for whom.',
    'Describe the observable operating mechanism and evidence, rather than promotion or routine performance.',
    'Discuss transferable implications as conditional analysis; never prescribe an internal bank decision.'],
  structure: ['rewritten title','one 70-100 character summary paragraph','factual lead plus structured detail','separate labelled AI analysis','source evidence']
});
async function peerContent(context, call) {
  return validateContent(await call('generatePeerCard', { ...context, contract: PEER_CARD_CONTRACT }, [context.id]), context, PEER_CARD_CONTRACT);
}
module.exports = { PEER_CARD_CONTRACT, peerContent };
