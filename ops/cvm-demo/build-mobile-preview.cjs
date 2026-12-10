'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { isMobileOrigin } = require('../../miniprogram/utils/mobile-transport.js');

const root = path.resolve(__dirname, '../..');
const [outputArg, brandFingerprints] = process.argv.slice(2);
assert(outputArg && brandFingerprints, 'Usage: build-mobile-preview.cjs output-directory existing-brand-fingerprints.json');
const mobileOrigin = process.env.DEEPBLUE_MOBILE_ORIGIN;
assert(isMobileOrigin(mobileOrigin), 'Set DEEPBLUE_MOBILE_ORIGIN to the registered HTTPS origin');
const output = path.resolve(outputArg);
const tmp = path.join(root, 'tmp') + path.sep;
assert(output.startsWith(tmp), 'Preview staging belongs in the ignored project tmp directory');
const digest = value => createHash('sha256').update(value).digest('hex');
const read = name => fs.readFileSync(path.join(root, name));
const appid = JSON.parse(read('project.private.config.json')).appid;
assert(/^wx[a-f0-9]{16}$/.test(appid), 'A non-tourist AppID is required');
const brand = Object.entries(JSON.parse(fs.readFileSync(brandFingerprints))).filter(([file]) => file.startsWith('miniprogram/images/legacy-local/'));
assert.equal(brand.length, 15);
for (const [file, sha256] of brand) {
  assert(/^miniprogram\/images\/legacy-local\/[a-z0-9-]+\.(?:png|jpg|svg)$/.test(file));
  assert.equal(digest(read(file)), sha256, file);
}

const neutralDataset = `'use strict';
const { categories } = require('../utils/config');
const date = '2026-12-07';
const map = value => Object.fromEntries(categories.map(category => [category, value]));
module.exports = { mode: 'SYNTHETIC', date, intel: [], leads: [], todos: [],
  brief: { date, featured: map([]), briefBullets: map(''), synthCards: map(null) } };
`;
function replace(source, pattern, replacement, file) {
  assert(pattern.test(source), 'Unexpected source in ' + file);
  return source.replace(pattern, replacement);
}

const files = execFileSync('git', ['ls-files', '-z', '--', 'miniprogram'], { cwd: root, encoding: 'utf8' })
  .split('\0').filter(Boolean).filter(file => file !== 'miniprogram/demo-data/fixtures.js');
files.push(...brand.map(([file]) => file));
const entries = new Map();
for (const file of files) {
  assert(/^miniprogram\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.(?:js|json|wxml|wxss|png|svg|jpg)$/.test(file), file);
  assert(!/\b(?:active-|private|knowledge-base|dictionary)/i.test(file), file);
  assert(fs.lstatSync(path.join(root, file)).isFile(), file);
  let data = read(file);
  if (file === 'miniprogram/demo-data/dataset.js') data = Buffer.from(neutralDataset);
  if (file === 'miniprogram/utils/mobile-endpoint.js') {
    data = Buffer.from("'use strict';\nmodule.exports = " + JSON.stringify(mobileOrigin) + ";\n");
  }
  if (file === 'miniprogram/utils/agent-transport.js') data = Buffer.from(replace(data.toString(),
    /let pairing;\ntry \{ pairing = require\([^\n]+\n/, 'const pairing = null;\n', file));
  if (file === 'miniprogram/utils/restore-demo-adapter.js') data = Buffer.from(replace(data.toString(),
    /const storedEnrichment = [\s\S]+$/, 'module.exports = createBusiness({ dataset, agent, loadMarketing: () => null });\n', file));
  if (file === 'miniprogram/pages/marketing/marketing.js') data = Buffer.from(replace(data.toString(),
    /let productDetails;\ntry \{ productDetails = require\([^\n]+\n/, 'const productDetails = null;\n', file));
  assert(!/BEGIN [ A-Z]*PRIVATE KEY|\bsk-[a-z0-9_-]{15,}|\b(?:appSecret|apiKey|access)\s*[:=]\s*['"][a-f0-9]{32,}|require\(['"][^'"\n]*active-/.test(data.toString()), file);
  entries.set(file, data);
}
entries.set('project.config.json', Buffer.from(JSON.stringify({ description: '深蓝智研私人预览', appid,
  projectname: 'deepblue-private-mobile-preview', miniprogramRoot: 'miniprogram/', compileType: 'miniprogram',
  setting: { es6: true, urlCheck: true } }, null, 2) + '\n'));

fs.mkdirSync(output, { mode: 0o700 });
const manifest = [];
for (const [file, data] of entries) {
  const target = path.join(output, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, data, { flag: 'wx' });
  manifest.push({ path: file, bytes: data.length, sha256: digest(fs.readFileSync(target)),
    ...(file.includes('/legacy-local/') ? { allowance: 'original-brand-private-preview' } : {}) });
}
console.log(JSON.stringify({ stage: output, appIdMasked: appid.slice(0, 4) + '…' + appid.slice(-4),
  uploaded: false, wechatPackageProduced: false, entries: manifest }, null, 2));
