'use strict';

const endpoint = require('./mobile-endpoint');
const enabled = isMobileOrigin(endpoint);
let access, opening;
const loginUnavailable = () => Object.assign(new Error('微信身份验证暂不可用'), { code: 'MOBILE_LOGIN_UNAVAILABLE' });

function isMobileOrigin(value) {
  return typeof value === 'string' && value.length <= 261 && value === value.trim() &&
    /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(value);
}

function request(route, input, credential) {
  return new Promise((resolve, reject) => {
    wx.request({ url: endpoint + '/mobile' + route, method: 'POST', data: input,
      timeout: route === '/business' && ['briefDemote', 'briefRecompute', 'submitReview'].includes(input.operation) ? 55000
        : route === '/business' && ['bootstrap', 'bootstrapPaged'].includes(input.operation) ? 18000 : 6000,
      header: { 'content-type': 'application/json', ...(credential ? { Authorization: 'Bearer ' + credential } : {}) },
      success: resolve, fail: () => reject(Object.assign(new Error('无法连接体验服务'), { code: 'SERVICE_UNAVAILABLE' })) });
  });
}

async function authorization() {
  if (access && access.expiresAt - Date.now() > 15000) return access;
  if (!opening) {
    const operation = new Promise((resolve, reject) => wx.login({
      success: ({ code }) => code ? resolve(code) : reject(loginUnavailable()),
      fail: () => reject(loginUnavailable())
    })).then(code => request('/login', { code })).then(({ statusCode, data }) => {
      if (statusCode !== 200 || !/^\d{10,15}\.[a-f0-9]{32}\.[a-f0-9]{64}$/.test(data?.access || '') ||
          !Number.isSafeInteger(data.expiresAt) || data.expiresAt <= Date.now()) {
        if (statusCode === 403) throw Object.assign(new Error('当前微信身份未获得体验授权'), { code: 'MOBILE_AUTH_REQUIRED' });
        throw loginUnavailable();
      }
      access = data;
      return access;
    }).finally(() => { if (opening === operation) opening = null; });
    opening = operation;
  }
  return opening;
}

async function call(route, input) {
  if (!enabled) throw loginUnavailable();
  const credential = await authorization();
  const result = await request(route, input, credential.access);
  if (result.statusCode === 401 && result.data?.error === 'MOBILE_AUTH_REQUIRED' && access === credential) access = null;
  return result;
}

module.exports = { enabled, call, isMobileOrigin };
