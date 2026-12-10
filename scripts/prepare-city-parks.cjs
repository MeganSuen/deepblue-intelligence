'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const assetPath = 'dictionaries/2026-08-14/city-parks-config.js';
const frozenSha256 = '273e1cd235168946387df9885d7983def06f66631fb6c62530fa17392cfbd33f';

function readRegular(file) {
  if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()) throw new Error('INVALID_ARCHIVED_ASSET_PATH');
  return fs.readFileSync(file);
}

function writeCityParks(repo, data) {
  const relative = 'local-city-parks.simulator.json';
  const file = path.join(repo, relative);
  const git = args => execFileSync('git', ['--no-optional-locks', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  if (git(['rev-parse', '--show-toplevel']) !== repo || git(['ls-files', '--', relative]) ||
      !git(['check-ignore', '-v', '--', relative]).endsWith(':/' + relative + '\t' + relative)) {
    throw new Error('CITY_PARKS_OUTPUT_MUST_BE_PRIVATE');
  }
  const body = JSON.stringify(data);
  if (fs.lstatSync(file, { throwIfNoEntry: false })) {
    if (readRegular(file).toString() !== body) throw new Error('CITY_PARKS_OUTPUT_ALREADY_EXISTS');
  } else {
    fs.writeFileSync(file, body, { mode: 0o600, flag: 'wx' });
  }
}

function prepareCityParks(archive) {
  const root = path.resolve(archive);
  if (path.basename(root) !== 'Recovered-Assets' || root.split(path.sep).includes('backup')) throw new Error('INDEPENDENT_ASSET_ARCHIVE_REQUIRED');
  const manifest = JSON.parse(readRegular(path.join(root, 'ASSET_MANIFEST.json')));
  const versions = manifest.archivedAssets.filter(asset => asset.name === 'city-parks-config' && asset.matchesFrozenSha256);
  const [asset] = versions;
  if (versions.length !== 1 || asset.archiveRelativePath !== assetPath || asset.sha256 !== frozenSha256) throw new Error('CITY_PARKS_MANIFEST_MISMATCH');
  const bytes = readRegular(path.join(root, assetPath));
  if (bytes.length !== asset.size || createHash('sha256').update(bytes).digest('hex') !== frozenSha256) throw new Error('CITY_PARKS_HASH_MISMATCH');

  // The verified snapshot uses JSON literals with trailing commas and one unquoted wrapper key.
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const literal = /^\s*(?:\/\/[^\n]*\n\s*)*module\.exports\s*=\s*\{\s*cityParks\s*:\s*(\{[\s\S]*\})\s*\};\s*$/.exec(source);
  if (!literal) throw new Error('INVALID_CITY_PARKS_LITERAL');
  const cityParks = JSON.parse(literal[1].replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, token => token === ',' ? '' : token));
  const districts = Object.values(cityParks).flatMap(city => Object.values(city));
  const parks = districts.flat();
  if (Object.keys(cityParks).length !== 16 || districts.length !== 128 || parks.length !== 198 ||
      Object.keys(cityParks['上海'] ?? {}).length !== 16 || Object.values(cityParks['上海']).flat().length !== 57 ||
      !districts.every(Array.isArray) || !parks.every(park => typeof park === 'string' && park.trim())) throw new Error('CITY_PARKS_COVERAGE_MISMATCH');
  return { cityParks };
}

if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw new Error('PROVIDE_RECOVERED_ASSETS_DIRECTORY');
    writeCityParks(path.resolve(__dirname, '..'), prepareCityParks(process.argv[2]));
    console.log('Local city and park projection verified (16 cities, 128 districts, 198 parks).');
  } catch (error) {
    console.error(error.code ?? (/^[A-Z0-9_]+$/.test(error.message) ? error.message : 'CITY_PARKS_PREPARATION_FAILED'));
    process.exitCode = 1;
  }
}

module.exports = { writeCityParks, prepareCityParks };
