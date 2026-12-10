'use strict';

const { openDictionaries } = require('../../../scripts/dictionaries/archive.cjs');
const { cities } = require('../../../miniprogram/utils/config');

function openOperationsDictionary(directory, approvedHost) {
  const archive = openDictionaries(directory);
  function find(kind, value) {
    if (!value) return [];
    const result = archive.lookup(kind,value);
    if (['MISSING','INVALID_ASSET'].includes(result.status)) throw Error('OPERATIONS_DICTIONARY_INVALID');
    if (result.status !== 'MATCH') return [];
    return result.candidates.flatMap(item=>item.variants.map(({ values })=>({ name:item.name,...values })));
  }
  const entities = name => ({
    chain:find('enterprise-chain',name), sasac:find('enterprise-sasac',name), parks:find('enterprise-parks',name)
  });
  const host = value => new URL(value).hostname;
  return {
    prefilter: article=>host(article.url) === approvedHost,
    trusted: url=>find('trusted-domains',url).length>0,
    knownCity: city=>city===''||city==='全国'||cities.includes(city),
    blacklist: ()=>null,
    entities,
    context(article) {
      const name=article.title.split(/[：:，,｜|]/,1)[0];
      const found=entities(name);
      return { chainHits:found.chain,sasacHits:found.sasac,parksHits:found.parks,
        clusterParksHits:find('cluster-parks',name),investHits:find('invest-institutions',name),keywordHits:[] };
    },
    overrideContext: ()=>({broadBank:false,paymentCompany:false}),
    displaySources: sources=>sources
  };
}
module.exports = { openOperationsDictionary };
