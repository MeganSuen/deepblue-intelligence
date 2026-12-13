'use strict';

const mobile = require('./mobile-transport');
let pairing;
try { pairing = require('../demo-data/active-agent'); } catch { pairing = null; }

const loopback = 'http://127.0.0.1:17841';
const cloudLoopback = 'http://127.0.0.1:17843';
const hasPairing = /^[a-f0-9]{64}$/.test(pairing?.access || '');
const configured = hasPairing && pairing.native === true;
let preview = null;

function openDevtoolsPreview() {
  try {
    if (wx.getDeviceInfo?.().platform !== 'devtools') return false;
    const value = wx.getStorageSync('deepblue:cvm-preview');
    if (!/^[a-f0-9]{64}$/.test(value?.access || '') || !Number.isSafeInteger(value.expiresAt) ||
        value.expiresAt <= Date.now() || value.expiresAt - Date.now() > 30 * 60 * 1000) return false;
    preview = { access: value.access, expiresAt: value.expiresAt };
    reset();
    return true;
  } catch { return false; }
}
const labels = Object.freeze({
  MODEL_SCOPE_DENIED: '本次验收仅允许已确认的情报与问题。',
  MODEL_NOT_AUTHORIZED: '模型尚未获准，咨询和即时商机生成暂未开放。',
  MODEL_BUDGET_EXHAUSTED: '模型调用额度已用完。',
  QUOTA_EXCEEDED: '今日所选档位的次数已用完。',
  LEAD_RESULT_UNCONFIRMED: '暂未核到该请求的保存结果，请稍后查看营销列表。',
  REPLAY_REJECTED: '该请求已经处理，请勿重复提交。',
  MOBILE_AUTH_REQUIRED: '当前微信体验授权已失效。',
  OPERATOR_ACCESS_REQUIRED: '当前身份没有运营管理权限。',
  LOCAL_AUTH_REQUIRED: '本地服务授权未就绪。',
  SERVICE_UNAVAILABLE: '无法连接本地服务，请稍后重试。',
  REVIEW_OUT_OF_SYNC: '情报复核状态已变更，请重新选择情报。',
  SESSION_EXPIRED: '本地会话已失效，请重新提问。',
  CONTEXT_EXPIRED: '上轮回答的会话已失效，请重新提问。',
  SOURCE_UNAVAILABLE: '该情报已不可查看。',
  DUPLICATE_OPPORTUNITY: '同一情报已有营销商机。',
  OUTPUT_TRUNCATED: '回答达到长度上限，未完成，无法用于追问或生成商机。',
  STREAM_INCOMPLETE: '回答未正常结束，无法用于追问或生成商机。',
  ANSWER_EVIDENCE_INVALID: '回答未通过产品或证据校验，未显示。',
  INVALID_LEAD_EVIDENCE: '提取结果与情报原文不一致，未生成商机。',
  EMPTY_MODEL_RESPONSE: '商机分析未返回有效内容，请稍后重试。',
  EVIDENCE_UNAVAILABLE: '当前资料不足，无法给出有依据的建议。',
  REQUEST_BUDGET_EXHAUSTED: '本次体验已达到请求上限。',
  REQUEST_IN_PROGRESS: '已有请求正在处理。',
  CANCELLED: '已取消。',
  DEADLINE_EXCEEDED: '本次请求超时。'
});
let session = '', opening = null, review = { revision: 0, rejected: [] }, generation = 0;
let deepSession = '', openingDeep = null;
let contextVersion = 0;
let requestSequence = 0;
const listeners = new Set();
const confirmations = new WeakSet();
const errorFor = code => Object.assign(new Error(labels[code] || '本次处理未完成，请核对资料后重试。'), { code });

async function call(route, input) {
  const receive = ({ statusCode, data }) => {
    if (statusCode === 401 && data?.error === 'SESSION_EXPIRED' && input.session === session) {
      session = '';
      contextVersion++;
    }
    if (statusCode === 401 && data?.error === 'SESSION_EXPIRED' && input.session === deepSession) deepSession = '';
    if (statusCode === 200 && data && typeof data === 'object' && !data.error) return data;
    if ((preview || mobile.enabled) && typeof data?.result?.rejected === 'string') throw new Error(data.result.rejected);
    throw errorFor(data?.error);
  };
  if (mobile.enabled) return receive(await mobile.call(route, input));
  if ((!configured && !preview) || (preview && preview.expiresAt <= Date.now())) {
    return Promise.reject(errorFor(preview ? 'SESSION_EXPIRED' : 'MODEL_NOT_AUTHORIZED'));
  }
  return receive(await new Promise((resolve, reject) => {
    wx.request({ url: (preview ? cloudLoopback : loopback) + route, method: 'POST', data: input, timeout: 4500,
      header: { 'content-type': 'application/json', Authorization: 'Bearer ' + (preview ? preview.access : pairing.access) },
      success: resolve,
      fail: () => reject(errorFor('SERVICE_UNAVAILABLE')) });
  }));
}

async function status() {
  if (!configured && !preview && !mobile.enabled) return { modelReady: false, state: hasPairing ? 'NATIVE_VALIDATION_PENDING' : 'NOT_AUTHORIZED' };
  const stamp = generation;
  const probe = async () => {
    const current = await getSession();
    if (stamp !== generation) throw errorFor('REVIEW_OUT_OF_SYNC');
    const result = await call('/probe', { session: current, review });
    if (stamp !== generation || !Number.isInteger(result.knowledgeMatches) || result.knowledgeMatches < 1) {
      throw errorFor('EVIDENCE_UNAVAILABLE');
    }
    return { ...result, state: 'CONNECTED' };
  };
  try {
    return await probe().catch(error => {
      if (error.code !== 'SESSION_EXPIRED' || stamp !== generation) throw error;
      return probe();
    });
  } catch { return { modelReady: false, state: 'SERVICE_UNAVAILABLE' }; }
}

function setReview(rejected) {
  review = { revision: rejected.length, rejected: rejected.slice() };
  generation++;
  contextVersion++;
  for (const listener of listeners) listener();
  if (session) call('/sync', { session, review }).catch(() => {});
  if (deepSession) call('/sync', { session: deepSession, review }).catch(() => {});
}

function reset() {
  session = '';
  opening = null;
  deepSession = '';
  openingDeep = null;
  setReview([]);
}

function onReview(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

async function getSession(deep = false) {
  if (deep) {
    if (deepSession) return deepSession;
    if (!openingDeep) {
      const stamp = generation;
      const operation = call('/session', {}).then(result => {
        if (stamp !== generation) throw errorFor('REVIEW_OUT_OF_SYNC');
        deepSession = result.session;
        return deepSession;
      }).finally(() => { if (openingDeep === operation) openingDeep = null; });
      openingDeep = operation;
    }
    return openingDeep;
  }
  if (session) return session;
  if (!opening) {
    const stamp = generation;
    const operation = call('/session', {}).then(result => {
      if (stamp !== generation) throw errorFor('REVIEW_OUT_OF_SYNC');
      session = result.session;
      return session;
    }).finally(() => { if (opening === operation) opening = null; });
    opening = operation;
  }
  return opening;
}

function run(kind, { conversationMode, ...input }, onChunk = () => {}, onAccepted = () => {}) {
  let id = '', cancelled = false, boundSession, cancellation;
  const stamp = generation;
  const check = () => {
    if (cancelled) throw errorFor('CANCELLED');
    if (stamp !== generation) throw errorFor('REVIEW_OUT_OF_SYNC');
  };
  const send = (route, params) => call(route, { ...params, session: boundSession, review });
  const cancelJob = () => {
    if (id && !cancellation) cancellation = call('/cancel', { session: boundSession, id }).catch(() => {});
    return cancellation;
  };
  const promise = (async () => {
    boundSession = await getSession(input.mode === 'deep' || conversationMode === 'deep');
    check();
    const version = contextVersion;
    const requestId = mobile.enabled ? [Date.now(), ++requestSequence, Math.random().toString(36).slice(2)].join('-') : undefined;
    let cursor = 0;
    let terminal = false;
    const recoverUntil = Date.now() + 87000;
    try {
      const accepted = await send('/start', { ...input, kind, ...(requestId ? { requestId } : {}) });
      ({ id } = accepted);
      const deadline = Date.now() + (accepted.leadPipeline ? 87000 : input.mode === 'deep' ? 78000 : 47000);
      check();
      onAccepted({ historicalReplay: accepted.historicalReplay === true });
      while (Date.now() < deadline) {
        check();
        const event = await send('/poll', { id, cursor });
        check();
        if (event.state === 'error') {
          terminal = true;
          throw errorFor(event.error);
        }
        for (const text of event.chunks) onChunk(text);
        cursor += event.chunks.length;
        if (event.state === 'done') {
          if (event.leadSaved && (!event.lead || typeof event.lead !== 'object')) throw errorFor('INVALID_RESPONSE');
          if (event.leadSaved) confirmations.add(event.lead);
          return { ...event, id, contextVersion: version, confirm: async () => {
            check();
            const response = await send('/confirm', { id });
            check();
            if (!response.lead || typeof response.lead !== 'object') throw errorFor('INVALID_RESPONSE');
            confirmations.add(response.lead);
            return response.lead;
          } };
        }
        await new Promise(resolve => setTimeout(resolve, 220));
      }
      throw errorFor('DEADLINE_EXCEEDED');
    } catch (error) {
      if (!terminal && requestId && kind === 'lead' &&
          ['SERVICE_UNAVAILABLE', 'SESSION_EXPIRED', 'DEADLINE_EXCEEDED', 'INVALID_RESPONSE'].includes(error.code)) {
        let misses = 0;
        do {
          check();
          let receipt;
          try { receipt = await business('leadReceipt', { sourceId: input.sourceId, requestId }); }
          catch (readError) {
            if (!['SERVICE_UNAVAILABLE', 'SESSION_EXPIRED'].includes(readError.code)) throw readError;
          }
          check();
          if (receipt?.state === 'error') throw errorFor(receipt.error);
          if (receipt?.state === 'done') return receipt;
          misses = receipt?.state === 'running' ? 0 : misses + 1;
          if (misses >= 3 || Date.now() >= recoverUntil) break;
          await new Promise(resolve => setTimeout(resolve, 900));
        } while (Date.now() < recoverUntil);
        throw errorFor('LEAD_RESULT_UNCONFIRMED');
      }
      if (!terminal) await cancelJob();
      throw error;
    }
  })();
  return { promise, cancel() {
    cancelled = true;
    return cancelJob();
  } };
}

function takeConfirmation(lead) { return confirmations.delete(lead); }

async function business(operation, input, command) {
  if (!preview && !mobile.enabled) throw errorFor('LOCAL_AUTH_REQUIRED');
  if (mobile.enabled && operation === 'previewBootstrap') operation = 'bootstrap';
  if (mobile.enabled && operation === 'previewEvents') operation = 'events';
  const invoke = async () => (await call('/business', { session: await getSession(), operation, input, command })).result;
  try { return await invoke(); } catch (error) {
    if (!mobile.enabled || error.code !== 'SESSION_EXPIRED') throw error;
    return invoke();
  }
}

module.exports = { status, run, setReview, reset, onReview, takeConfirmation, openDevtoolsPreview, business,
  mobileEnabled: Boolean(mobile.enabled), sessionId: () => session,
  profile: () => mobile.enabled ? 'cvm-mobile' : preview ? 'cvm-test' : 'local', contextVersion: () => contextVersion };
