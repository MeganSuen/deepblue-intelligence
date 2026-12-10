'use strict';

const { createSyntheticDictionary } = require('../dictionary/interface.cjs');
const dictionaryFixture = require('../dictionary/synthetic-fixtures.cjs');
const { syntheticBrief } = require('./brief-fixture.cjs');

function fixturePorts(fixture) {
  if (fixture?.dataClass !== 'SYNTHETIC') throw Error('REAL_DATA_DENIED');
  function lookup(rows, key, code) {
    if (!rows || !Object.hasOwn(rows, key)) throw Error(code);
    return rows[key];
  }
  return {
    dataClass: 'SYNTHETIC',
    briefModel: syntheticBrief,
    briefOptions: fixture.briefOptions,
    dictionary: createSyntheticDictionary(dictionaryFixture),
    direct: {
      dataClass: 'SYNTHETIC',
      read: url => lookup(fixture.pages, url, 'SYNTHETIC_PAGE_MISSING')
    },
    search: {
      dataClass: 'SYNTHETIC',
      read({ query }) {
        const fixtureResponse = lookup(fixture.search, query, 'SYNTHETIC_QUERY_MISSING');
        if (fixtureResponse?.dataClass !== 'SYNTHETIC') throw Error('REAL_DATA_DENIED');
        if (fixtureResponse.status !== 200 || typeof fixtureResponse.body !== 'string' ||
            Buffer.byteLength(fixtureResponse.body) > 1024 * 1024) throw Error('SYNTHETIC_SEARCH_RESPONSE_INVALID');
        const body = JSON.parse(fixtureResponse.body);
        const rows = body?.data?.webPages?.value ?? body?.webPages?.value;
        if (!Array.isArray(rows) || rows.length > 10) throw Error('SYNTHETIC_SEARCH_RESPONSE_INVALID');
        return rows.map(row => ({ dataClass: 'SYNTHETIC', title: row.name, url: row.url,
          date: row.datePublished, content: row.summary ?? row.snippet, sourceName: row.siteName }));
      }
    },
    model: {
      dataClass: 'SYNTHETIC',
      read(method, payload) {
        if (method === 'batchQualityReview') return payload.entries.map(({ id }, index) => ({
          index, decision: lookup(fixture.quality, id, 'SYNTHETIC_QUALITY_MISSING'), reason: '合成质量回执'
        }));
        const row = lookup(fixture.responses, payload.id, 'SYNTHETIC_RESPONSE_MISSING');
        return lookup(row, method, 'SYNTHETIC_RESPONSE_MISSING');
      }
    }
  };
}

module.exports = { fixturePorts };
