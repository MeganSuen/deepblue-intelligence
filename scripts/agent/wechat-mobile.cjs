'use strict';

const { createHmac, randomBytes, timingSafeEqual } = require('node:crypto');
const https = require('node:https');
const { isIPv4 } = require('node:net');
const path = require('node:path');
const { hash, parse, readBounded, requireCondition: check } = require('../simbank/release.cjs');

const host = 'api.weixin.qq.com';
const idPattern = /^wx[a-f0-9]{16}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const codePattern = /^[A-Za-z0-9_-]{8,128}$/;
const accessTtl = 20 * 60 * 1000;
const sameDigest = (a, b) => timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));

function exchangeWeChat({ appId, appSecret, ip, code, observe }, request = https.request) {
  const query = new URLSearchParams({ appid: appId, secret: appSecret, js_code: code, grant_type: 'authorization_code' });
  return new Promise((resolve, reject) => {
    const unavailable = () => reject(new Error('MOBILE_LOGIN_UNAVAILABLE'));
    const call = request({ hostname: host, path: '/sns/jscode2session?' + query,
      method: 'GET', port: 443, family: 4, agent: false, servername: host, rejectUnauthorized: true,
      signal: AbortSignal.timeout(3800), lookup(_hostname, options, callback) {
        if (options.all) callback(null, [{ address: ip, family: 4 }]);
        else callback(null, ip, 4);
      } }, response => {
      if (response.statusCode !== 200 || !response.socket.authorized || response.socket.remoteAddress !== ip) {
        response.destroy();
        unavailable();
        return;
      }
      let length = 0;
      const chunks = [];
      response.on('error', unavailable);
      response.on('data', chunk => {
        length += chunk.length;
        if (length > 4096) { response.destroy(); unavailable(); }
        else chunks.push(chunk);
      });
      response.on('end', () => {
        try {
          const result = parse(Buffer.concat(chunks));
          if (result.errcode) {
            observe?.('exchange_rejected', Number.isSafeInteger(result.errcode) ? result.errcode : undefined);
            unavailable();
            return;
          }
          resolve(!result.errcode && /^[A-Za-z0-9_-]{8,128}$/.test(result.openid || '') ? result.openid : null);
        } catch { unavailable(); }
      });
    });
    call.on('error', unavailable);
    call.end();
  });
}

function createMobileAccess({ readPermit, appSecret, signingKey, persistent = false, exchange = exchangeWeChat, now = Date.now, observe }) {
  check(/^[a-f0-9]{32}$/i.test(appSecret || '') && digestPattern.test(signingKey || ''), 'INVALID_MOBILE_CREDENTIAL');
  const sign = (permit, token) => createHmac('sha256', Buffer.from(signingKey, 'hex')).update(permit + '.' + token).digest('hex');
  let windowStart = 0, attempts = 0, inFlight = 0;

  function current() {
    try {
      const bytes = readPermit();
      const { appId, ownerOpenIdSha256, issuedAt, expiresAt = persistent ? Number.MAX_SAFE_INTEGER : undefined, ip } = parse(bytes);
      const time = now();
      if (!idPattern.test(appId) || !digestPattern.test(ownerOpenIdSha256) || !isIPv4(ip) ||
          !Number.isSafeInteger(issuedAt) || !Number.isSafeInteger(expiresAt) || issuedAt > time || expiresAt <= time) return null;
      return { appId, ownerOpenIdSha256, expiresAt, ip, fingerprint: hash(bytes) };
    } catch { return null; }
  }

  async function login(input) {
    const active = current();
    if (!active || typeof input.code !== 'string' || !codePattern.test(input.code) || Object.keys(input).length !== 1) return null;
    const time = now();
    if (time >= windowStart + 60000) { windowStart = time; attempts = 0; }
    check(attempts < 30 && inFlight < 2, 'MOBILE_LOGIN_BUSY');
    attempts++;
    inFlight++;
    let openId;
    try { openId = await exchange({ appId: active.appId, appSecret, ip: active.ip, code: input.code, observe }); }
    finally { inFlight--; }
    if (!openId || !sameDigest(hash(openId), active.ownerOpenIdSha256) ||
        current()?.fingerprint !== active.fingerprint) {
      observe?.('identity_denied');
      return null;
    }
    observe?.('owner_verified');
    const expiresAt = Math.min(active.expiresAt, now() + accessTtl);
    const value = expiresAt + '.' + randomBytes(16).toString('hex');
    return { access: value + '.' + sign(active.fingerprint, value), expiresAt };
  }

  function authenticate(authorization) {
    const parts = /^Bearer (\d{10,15}\.[a-f0-9]{32})\.([a-f0-9]{64})$/.exec(authorization || '');
    if (!parts) return null;
    const active = current();
    const expiry = Number(parts[1].split('.', 1)[0]);
    return active && expiry > now() && expiry <= active.expiresAt &&
      sameDigest(parts[2], sign(active.fingerprint, parts[1])) ? active.fingerprint : null;
  }

  function modelSubject(proof) {
    const active = current();
    return active && active.fingerprint === proof ? hash(active.appId + ':' + active.ownerOpenIdSha256) : null;
  }

  function canOperate(proof) {
    // An authenticated token is minted only for the current server-side Owner permit.
    return Boolean(proof && current()?.fingerprint === proof);
  }

  return { login, authenticate, modelSubject, canOperate };
}

function openMobileAccess(config, env = process.env) {
  if (env.DEEPBLUE_CVM_MOBILE !== 'wechat-owner-v1') return null;
  check(env.CREDENTIALS_DIRECTORY, 'INVALID_MOBILE_CREDENTIAL');
  const { appSecret, signingKey } = parse(readBounded(path.join(env.CREDENTIALS_DIRECTORY, 'wechat-mobile'), 256));
  return createMobileAccess({ appSecret, signingKey, persistent: env.DEEPBLUE_CVM_EXPERIENCE === 'owner-normal-v1',
    readPermit: () => readBounded(path.join(config, 'mobile-access.json'), 768),
    observe: (outcome, code) => console.log(JSON.stringify({ event: 'mobile_login', outcome, code })) });
}

module.exports = { createMobileAccess, openMobileAccess, exchangeWeChat };
