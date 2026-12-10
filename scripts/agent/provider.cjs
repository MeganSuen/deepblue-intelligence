'use strict';

const { withDictionaryReference } = require('../dictionaries/context.cjs');

const endpoint = 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions';
const limits = Object.freeze({ inputBytes: 7000, promptTokens: 7200, chat: 650, lead: 600 });
const standardAcceptanceOutput = 1500;
const deepAcceptanceOutput = 4000;

function configuredProvider(env = process.env, request = fetch) {
  if (env.DEEPBLUE_AGENT_MODEL_APPROVED !== 'qwen-plus-cn' || !env.DASHSCOPE_API_KEY) return null;
  return makeProvider({ key: env.DASHSCOPE_API_KEY, request, url: endpoint, model: 'qwen-plus', streamBytes: 192000 });
}

function standardAcceptanceProvider({ key, host, request, allowDeep = false, leadStage }) {
  if (!/^sk-[a-z0-9_-]{12,}$/i.test(key || '') || key.startsWith('sk-sp-') ||
      !/^(?:(?:llm|ws)-[a-z0-9]+\.cn-beijing\.maas|dashscope)\.aliyuncs\.com$/.test(host || '') ||
      (leadStage !== undefined && !['extract', 'advise'].includes(leadStage)) ||
      typeof request !== 'function') throw new Error('MODEL_SCOPE_DENIED');
  return makeProvider({ key, request, url: 'https://' + host + '/compatible-mode/v1/chat/completions',
    model: 'qwen4-max', streamBytes: 768000, scopedStandard: true, allowDeep, leadStage });
}

function scopedLeadProvider({ key, host, request }) {
  if (!/^sk-[a-z0-9_-]{12,}$/i.test(key || '') || key.startsWith('sk-sp-') ||
      !/^(?:llm|ws)-[a-z0-9]+\.cn-beijing\.maas\.aliyuncs\.com$/.test(host || '') ||
      typeof request !== 'function') throw new Error('MODEL_SCOPE_DENIED');
  return makeProvider({ key, request, url: 'https://' + host + '/compatible-mode/v1/chat/completions',
    model: 'qwen-plus', streamBytes: 192000 });
}

function requestBody(model, messages, maxOutput, scopedStandard) {
  return JSON.stringify({ model, messages, stream: true, stream_options: { include_usage: true },
    enable_search: false, enable_thinking: false, ...(scopedStandard
      ? { preserve_thinking: false, max_completion_tokens: maxOutput } : { max_tokens: maxOutput }) });
}

const leadRequestBody = messages => requestBody('qwen-plus', messages, limits.lead, false);
const leadAdviceBody = messages => requestBody('qwen4-max', messages, standardAcceptanceOutput, true);

function makeProvider({ key, request, url, model, streamBytes, scopedStandard = false, allowDeep = false, leadStage }) {
  return async function* generate({ messages, kind, stage, mode = 'standard', signal, reportUsage = () => {}, dictionaryContext }) {
    if (scopedStandard && (leadStage ? kind !== 'lead' || stage !== leadStage : kind !== 'chat' || stage)) {
      throw new Error('MODEL_SCOPE_DENIED');
    }
    if (mode !== 'standard' && (mode !== 'deep' || !allowDeep || kind !== 'chat')) throw new Error('MODEL_SCOPE_DENIED');
    if (Buffer.byteLength(JSON.stringify(messages)) > limits.inputBytes) throw new Error('INPUT_BUDGET_EXCEEDED');
    const maxOutput = mode === 'deep' ? deepAcceptanceOutput : scopedStandard ? standardAcceptanceOutput : limits[kind];
    const scope = kind === 'chat' && !stage ? 'reference' : leadStage === 'advise' ? 'advice' : '';
    const build = reference => {
      if (!reference) return requestBody(model, messages, maxOutput, scopedStandard);
      const last = messages.at(-1);
      const content = JSON.stringify({ ...JSON.parse(last.content), dictionaryReference: reference });
      return requestBody(model, [...messages.slice(0, -1), { ...last, content }], maxOutput, scopedStandard);
    };
    const body = withDictionaryReference(dictionaryContext, scope, build, value => Buffer.byteLength(value) <= limits.inputBytes);
    if (Buffer.byteLength(body) > limits.inputBytes) throw new Error('INPUT_BUDGET_EXCEEDED');
    const response = await request(url, {
      method: 'POST', redirect: 'error', signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key }, body
    }).catch(error => { throw new Error('USAGE_NOT_VERIFIED', { cause: error }); });
    if (!response.ok || !response.body) throw new Error('USAGE_NOT_VERIFIED');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffered = '', received = 0, finished = false, finishReason, usage;
    try {
      while (!finished) {
        const { value, done } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > streamBytes) throw new Error('OUTPUT_BUDGET_EXCEEDED');
        buffered += decoder.decode(value, { stream: true });
        let end;
        while ((end = buffered.indexOf('\n')) >= 0) {
          const line = buffered.slice(0, end).trim();
          buffered = buffered.slice(end + 1);
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (payload === '[DONE]') { finished = true; break; }
          const data = JSON.parse(payload);
          if (data.error) throw new Error('MODEL_UPSTREAM_ERROR');
          if (data.usage) usage = data.usage;
          const choice = data.choices?.[0];
          if (scopedStandard && choice?.delta?.reasoning_content) throw new Error('MODEL_SCOPE_DENIED');
          if (choice?.finish_reason) finishReason = choice.finish_reason;
          const delta = choice?.delta?.content;
          if (typeof delta === 'string' && delta) yield delta;
        }
      }
      if (!finished) throw new Error('USAGE_NOT_VERIFIED');
    } catch (error) {
      if (!usage) throw new Error('USAGE_NOT_VERIFIED', { cause: error });
      throw error;
    } finally {
      await reader.cancel().catch(() => {});
      const counts = { inputTokens: usage?.prompt_tokens, outputTokens: usage?.completion_tokens };
      if (Number.isInteger(counts.inputTokens) && counts.inputTokens >= 0 &&
          Number.isInteger(counts.outputTokens) && counts.outputTokens >= 0) reportUsage(counts);
    }
    if (!Number.isInteger(usage?.prompt_tokens) || usage.prompt_tokens < 0 || usage.prompt_tokens > limits.promptTokens ||
        !Number.isInteger(usage?.completion_tokens) || usage.completion_tokens < 0 || usage.completion_tokens > maxOutput) {
      throw new Error('USAGE_NOT_VERIFIED');
    }
    if (finishReason === 'length') throw new Error('OUTPUT_TRUNCATED');
    if (finishReason !== 'stop') throw new Error('STREAM_INCOMPLETE');
  };
}

module.exports = { configuredProvider, standardAcceptanceProvider, scopedLeadProvider, leadRequestBody, leadAdviceBody,
  limits, standardAcceptanceOutput, deepAcceptanceOutput };
