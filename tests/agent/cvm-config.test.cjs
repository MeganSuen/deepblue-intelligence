'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const test = require('node:test');
const { deploymentConfig } = require('../../scripts/agent/cvm-config.cjs');
const { acceptanceConfig, modelConnection, openLive, readPlan } = require('../../scripts/agent/cvm-live.cjs');
const { hash } = require('../../scripts/simbank/release.cjs');
const { execFileSync } = require('node:child_process');
const vm = require('node:vm');
const { isMobileOrigin } = require('../../miniprogram/utils/mobile-transport.js');

test('deployment examples align with the generic loopback runtime and retain its security settings', () => {
  const defaults = deploymentConfig({});
  const unit = fs.readFileSync(path.join(__dirname, '../../ops/cvm-demo/deepblue-demo.service'), 'utf8');
  const nginx = fs.readFileSync(path.join(__dirname, '../../ops/cvm-demo/mobile-nginx.conf'), 'utf8');
  assert(unit.includes('EnvironmentFile=' + path.join(defaults.config, 'history.env')));
  assert(unit.includes('IPAddressDeny=any'));
  assert(unit.includes('IPAddressAllow=127.0.0.1/32'));
  assert(unit.includes('ProtectSystem=strict'));
  assert(nginx.includes('proxy_pass http://127.0.0.1:' + defaults.port + ';'));
  assert(nginx.includes('limit_except POST { deny all; }'));
  assert(nginx.includes('ssl_protocols TLSv1.2 TLSv1.3;'));
  assert.deepEqual(deploymentConfig({ DEEPBLUE_CVM_ROOT: '/opt/example', DEEPBLUE_CVM_PORT: '19020',
    DEEPBLUE_SIMBANK_FINAL: '/mnt/knowledge/FINAL' }), {
    config: '/opt/example/config', dataPath: '/opt/example/data', kbFinal: '/mnt/knowledge/FINAL', port: 19020
  });
  assert.throws(() => deploymentConfig({ DEEPBLUE_CVM_ROOT: 'relative' }), /CVM_CONFIGURATION_INVALID/);
  assert.throws(() => deploymentConfig({ DEEPBLUE_CVM_PORT: '70000' }), /CVM_CONFIGURATION_INVALID/);
});

test('an external acceptance plan requires explicit activation and a matching protected digest', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'deepblue-config-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const content = Buffer.from('{"synthetic":true}');
  const env = { DEEPBLUE_CVM_ROOT: root, DEEPBLUE_ACCEPTANCE_BATCH_ID: 'example-batch',
    DEEPBLUE_ACCEPTANCE_PLAN_SHA256: hash(content), DEEPBLUE_ACCEPTANCE_HISTORY_SHA256: 'a'.repeat(64),
    DEEPBLUE_ACCEPTANCE_SIMBANK_SHA256: 'b'.repeat(64) };
  const settings = acceptanceConfig(env);
  fs.mkdirSync(settings.config);
  fs.writeFileSync(path.join(settings.config, 'example-batch-scope.json'), content, { mode: 0o600 });
  assert.equal(settings.home, path.join(root, 'data', 'verification', 'example-batch'));
  assert.deepEqual(readPlan(settings), { synthetic: true });
  assert.equal(openLive(null, null, env), null);
  assert.equal(openLive(null, null, { ...env, DEEPBLUE_CVM_LIVE: 'different-batch' }), null);
  assert.throws(() => acceptanceConfig({ ...env, DEEPBLUE_ACCEPTANCE_BATCH_ID: '../escape' }), /MODEL_SCOPE_DENIED/);
  assert.throws(() => readPlan({ ...settings, candidateDigest: 'c'.repeat(64) }), /MODEL_SCOPE_DENIED/);
  assert.throws(() => openLive({ digest: 'different' }, { identity: {} },
    { ...env, DEEPBLUE_CVM_LIVE: 'example-batch' }), /MODEL_SCOPE_DENIED/);
});

test('configured model transport pins TLS and IPv4 and rejects redirects without a network call', async t => {
  const host = 'llm-fixture.cn-beijing.maas.aliyuncs.com';
  const ip = '8.8.4.4';
  const env = { DEEPBLUE_MODEL_HOST: host, DEEPBLUE_MODEL_IPV4: ip };
  const endpoint = 'https://' + host + '/compatible-mode/v1/chat/completions';
  let status = 200;
  let remote = ip;
  let authorized = true;
  const spy = t.mock.method(https, 'request', (url, options, receive) => {
    assert.equal(url.origin, 'https://' + host);
    assert.equal(options.servername, host);
    assert.equal(options.rejectUnauthorized, true);
    assert.equal(options.family, 4);
    options.lookup(host, { all: true }, (error, addresses) => {
      assert.equal(error, null);
      assert.deepEqual(addresses, [{ address: ip, family: 4 }]);
    });
    const request = new EventEmitter();
    request.destroy = error => request.emit('error', error);
    request.end = () => {
      const response = new PassThrough();
      response.statusCode = status;
      response.socket = { authorized, remoteAddress: remote };
      receive(response);
      response.end('fixture');
    };
    return request;
  });
  assert.throws(() => modelConnection({}), /MODEL_SCOPE_DENIED/);
  assert.throws(() => modelConnection({ ...env, DEEPBLUE_MODEL_IPV4: '127.0.0.1' }), /MODEL_SCOPE_DENIED/);
  assert.throws(() => modelConnection({ ...env, DEEPBLUE_MODEL_HOST: host + '.example.org' }), /MODEL_SCOPE_DENIED/);
  const model = modelConnection(env);
  assert.throws(() => model.request(endpoint + '?other=1', { method: 'POST' }), /MODEL_SCOPE_DENIED/);
  assert.throws(() => model.request(endpoint, { method: 'GET' }), /MODEL_SCOPE_DENIED/);
  assert.equal(spy.mock.callCount(), 0);
  assert.equal(await (await model.request(endpoint, { method: 'POST' })).text(), 'fixture');
  status = 302;
  await assert.rejects(model.request(endpoint, { method: 'POST' }), /MODEL_REDIRECT_DENIED/);
  remote = '192.0.2.8';
  await assert.rejects(model.request(endpoint, { method: 'POST' }), /MODEL_TLS_UNVERIFIED/);
  remote = ip;
  authorized = false;
  await assert.rejects(model.request(endpoint, { method: 'POST' }), /MODEL_TLS_UNVERIFIED/);
  assert.equal(spy.mock.callCount(), 4);
});

test('the mobile build guard accepts a bare HTTPS origin and an unstamped checkout fails closed', async () => {
  assert.equal(isMobileOrigin('https://mobile.example.org'), true);
  for (const value of ['', 'http://mobile.example.org', 'https://example.org/path', 'https://example.org:443',
    'https://mobile.example.org?other=1', 'https://mobile.example.org\n', 'https://user@example.org', 'https://127.0.0.1']) {
    assert.equal(isMobileOrigin(value), false, value);
  }
  const module = { exports: {} };
  const endpointSource = execFileSync('git', ['show', 'HEAD:miniprogram/utils/mobile-endpoint.js'],
    { cwd: path.join(__dirname, '../..'), encoding: 'utf8' });
  vm.runInNewContext(endpointSource, { module });
  const transportModule = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('../../miniprogram/utils/mobile-transport.js'), 'utf8'),
    { module: transportModule, require: () => module.exports });
  assert.equal(transportModule.exports.enabled, false);
  await assert.rejects(transportModule.exports.call('/session', {}), { code: 'MOBILE_LOGIN_UNAVAILABLE' });
});
