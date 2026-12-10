'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { parseArgs } = require('node:util');
const { createAgentServer } = require('./server.cjs');
const { openIsolatedStore } = require('../../server/crawl-recovery/operations/isolated-store.cjs');
const { openBriefPreview } = require('../../server/crawl-recovery/operations/brief-preview.cjs');
const { syntheticBrief } = require('../../server/crawl-recovery/operations/brief-fixture.cjs');

function main() {
  const { values } = parseArgs({ options: { 'state-dir': { type: 'string' } } });
  if (!values['state-dir']) throw Error('ISOLATED_STATE_DIRECTORY_REQUIRED');
  const directory = path.resolve(values['state-dir']);
  if (!fs.existsSync(path.join(directory, 'manual-trigger.sqlite'))) throw Error('ISOLATED_STATE_FILE_REQUIRED');
  const store = openIsolatedStore(directory);
  const preview = openBriefPreview({ store, clock: Date.now, briefModel: syntheticBrief });
  const access = randomBytes(32).toString('hex');
  const ttl = 30 * 60 * 1000;
  const server = createAgentServer({ access, testAccess: randomBytes(32).toString('hex'), business: { owner: preview }, budget: 0 });
  let pairingFile;
  server.once('close', () => {
    store.close();
    if (pairingFile) fs.rmSync(pairingFile, { force: true });
  });
  server.on('error', () => {
    process.stderr.write('LOOPBACK_LISTENER_FAILED\n');
    process.exitCode = 1;
    server.close();
  });
  const stop = () => {
    server.close();
    server.closeAllConnections();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  server.listen(17843, '127.0.0.1', () => {
    try {
      const expiresAt = Date.now() + ttl;
      const name = path.join(directory, 'operator-pairing-' + randomBytes(8).toString('hex') + '.json');
      fs.writeFileSync(name, JSON.stringify({ access, expiresAt }), { flag: 'wx', mode: 0o600 });
      pairingFile = name;
      setTimeout(stop, ttl).unref();
      process.stdout.write(JSON.stringify({ port: 17843, pairingFile, expiresAt, synthetic: true }) + '\n');
    } catch {
      process.stderr.write('OPERATOR_PAIRING_FAILED\n');
      process.exitCode = 1;
      stop();
    }
  });
}

try { main(); } catch (error) {
  process.stderr.write((/^[A-Z_]{3,48}$/.test(error.message) ? error.message : 'OPERATOR_PREVIEW_FAILED') + '\n');
  process.exitCode = 1;
}
