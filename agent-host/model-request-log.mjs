import crypto from 'node:crypto';
import { generationContextSamplingFailure } from './tool-parameter-mode.mjs';
import { MODEL_STREAM_IDLE_CODE } from './model-stream-idle.mjs';

const MAX_TEXT = 24000;

// 超时先于中断判断，并各有说法：等不到响应头、流长时间没有新内容、连接断开、请求被中止分开记，
// 不能把上游迟迟不返回记成用户取消或网络断开。
function transportFailure(error, signal, connectionMessage) {
  const idle = error?.code === MODEL_STREAM_IDLE_CODE;
  const timeout = idle || error?.name === 'TimeoutError' || signal?.reason?.name === 'TimeoutError';
  const cancelled = !timeout && Boolean(signal?.aborted || error?.name === 'AbortError');
  return {outcome: cancelled ? 'cancelled' : 'failed', error: {type: 'transport_error',
    code: timeout ? 'upstream_timeout' : cancelled ? 'request_cancelled' : 'transport_error',
    message: idle ? '模型长时间没有输出，已停止等待' : timeout ? '等待模型响应超时' : cancelled ? '模型请求已中断' : connectionMessage}};
}

export function requestLogPayload(value, key = '', depth = 0) {
  if (depth > 14) return '[层级过深，已省略]';
  if (/api.?key|authorization|password|secret|cookie|signature|^(access.?token|refresh.?token|token)$/i.test(key)) return '[REDACTED]';
  if (/base64|b64|image_url|file_data|inline_data|inlineData/i.test(key)) return '[媒体已省略]';
  if (typeof value === 'string') {
    if (/^data:/i.test(value)) return '[内嵌媒体已省略]';
    if (/^https?:\/\//i.test(value)) {
      try { const url = new URL(value); url.username = ''; url.password = ''; url.search = ''; url.hash = ''; return url.href; } catch { return '[地址已省略]'; }
    }
    return value.length > MAX_TEXT ? value.slice(0, MAX_TEXT) + '[已截断]' : value;
  }
  if (Array.isArray(value)) return value.slice(0, 64).map(item => requestLogPayload(item, key, depth + 1));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).slice(0, 80).map(([name, item]) => [name, requestLogPayload(item, name, depth + 1)]));
  return value;
}

function boundedPayload(value) {
  const safe = requestLogPayload(value);
  return JSON.stringify(safe).length > 90000 ? {omitted: '报文过大，已省略'} : safe;
}

function responseObserver(onOutput) {
  let line = '', data = [], previousCR = false, oversized = false, ended = false, failed = false;
  let output = '', usage = null, responseId = '', error = null, parsed = false, finishReason = '', hasToolCalls = false, hasTextDeltas = false;
  const inspect = payload => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
    parsed = true;
    responseId ||= payload.id || payload.response?.id || payload.message?.id || '';
    usage = {...usage, ...(payload.usage || payload.response?.usage || payload.message?.usage || payload.usageMetadata || {})};
    if (payload.usageMetadata) {
      usage.input_tokens = payload.usageMetadata.promptTokenCount;
      usage.output_tokens = payload.usageMetadata.candidatesTokenCount;
      usage.cached_tokens = payload.usageMetadata.cachedContentTokenCount;
    }
    if (payload.error || ['error', 'response.failed', 'response.incomplete'].includes(payload.type)) {
      failed = true; error = boundedPayload(payload.error || payload.response?.error || {type: payload.type});
    }
    if (['response.completed', 'message_stop'].includes(payload.type)) ended = true;
    finishReason = payload.response?.incomplete_details?.reason || payload.incomplete_details?.reason || finishReason;
    finishReason = payload.delta?.stop_reason || payload.stop_reason || finishReason;
    if (payload.content_block?.type === 'tool_use' || payload.type === 'response.function_call_arguments.delta' ||
      payload.item?.type === 'function_call') hasToolCalls = true;
    if (payload.type === 'response.output_text.delta') { output += payload.delta || ''; hasTextDeltas = true; }
    if (payload.type === 'content_block_delta') output += payload.delta?.text || '';
    for (const choice of payload.choices || []) {
      if (choice.finish_reason) { ended = true; finishReason = choice.finish_reason; }
      if (choice.finish_reason === 'error') {
        failed = true;
        error ||= {type: 'provider_error', code: 'server_error', message: '模型服务异常结束（finish_reason: error）'};
      }
      if (choice.delta?.tool_calls?.length || choice.message?.tool_calls?.length || choice.delta?.function_call || choice.message?.function_call) hasToolCalls = true;
      output += choice.delta?.content || choice.message?.content || '';
    }
    if (payload.output_text && !hasTextDeltas) output += payload.output_text;
    for (const part of payload.content || []) {
      if (part.type === 'text') output += part.text || '';
      if (part.type === 'tool_use') hasToolCalls = true;
    }
    for (const item of payload.output || payload.response?.output || []) {
      if (item.type === 'function_call') hasToolCalls = true;
      if (!hasTextDeltas && !payload.output_text) for (const part of item.content || []) if (part.type === 'output_text') output += part.text || '';
    }
    for (const candidate of payload.candidates || []) {
      if (candidate.finishReason) { ended = true; finishReason = candidate.finishReason; }
      for (const part of candidate.content?.parts || []) {
        if (!part.thought) output += part.text || '';
        if (part.functionCall) hasToolCalls = true;
      }
    }
    if (output.length || hasToolCalls) onOutput();
    output = output.slice(0, MAX_TEXT);
  };
  const finishLine = () => {
    if (!line) {
      const raw = data.join('\n');
      if (!oversized && raw) {
        if (raw === '[DONE]') ended = true;
        else { try { inspect(JSON.parse(raw)); } catch { /* Malformed frames still reach pi. */ } }
      }
      data = []; oversized = false;
    } else if (line.startsWith('data:') && !oversized) {
      data.push(line.slice(5).trimStart());
      if (data.reduce((sum, item) => sum + item.length, 0) > 128000) { data = []; oversized = true; }
    }
    line = '';
  };
  return {
    json: inspect,
    text(chunk) {
      for (const ch of chunk) {
        if (ch === '\n' && previousCR) { previousCR = false; continue; }
        previousCR = ch === '\r';
        if (ch === '\n' || ch === '\r') finishLine();
        else if (line.length < 128000) line += ch;
        else oversized = true;
      }
    },
    finish() { if (line) finishLine(); finishLine(); },
    result(streaming) {
      const complete = streaming ? ended : parsed;
      // 安全策略拦截既不是成功也不是空回复：OpenAI 兼容协议的 content_filter，Anthropic 的 refusal 与 sensitive。
      const filtered = ['content_filter', 'refusal', 'sensitive'].includes(finishReason);
      const limited = ['length', 'max_tokens', 'max_output_tokens', 'MAX_TOKENS'].includes(finishReason);
      const empty = complete && !failed && !filtered && !output.trim() && !hasToolCalls;
      const resultError = limited ? {code: 'model_output_limit', message: output.trim() ? '回复未完成' : '本次未返回内容'}
        : error || (filtered ? {type: 'provider_error', code: 'content_filter', message: `内容被模型服务的安全策略拦截（${finishReason}）`}
          : empty ? {code: 'model_empty_response', message: '本次未返回内容'} : null);
      return {outcome: failed || filtered || limited || empty ? 'failed' : complete ? 'succeeded' : 'unknown',
        responseBody: boundedPayload({id: responseId, text: output, usage, error: resultError, finishReason: finishReason || null, hasToolCalls})};
    },
  };
}

// Observe the body consumed by pi, preserving backpressure and original bytes.
// HTTP 200 alone never proves that a streamed answer completed.
export async function fetchWithRequestLog(input, options, {fetch: transport, report, context, model, channelId = '', apiFormat, requestId, protocolAttempt, onComplete, onReportError = () => {}}) {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  url.username = ''; url.password = ''; url.search = ''; url.hash = '';
  const started = Date.now();
  const event = {requestId: requestId || crypto.randomUUID(), sessionId: context?.sessionId || '', model, channelId, apiFormat, method: options.method || input.method || 'POST', path: url.pathname, upstreamUrl: url.href, startedAt: new Date(started).toISOString()};
  let payload = {}; try { payload = JSON.parse(options.body || '{}'); } catch { payload = {omitted: '非 JSON 请求'}; }
  const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,200}$/.test(value) ? value : undefined;
  let upstreamRequestId;
  const logged = value => protocolAttempt ? {...value, _vetraProtocol: {...protocolAttempt, ...(upstreamRequestId ? {upstreamRequestId} : {})}} : value;
  const requestBody = protocolAttempt ? {model, tools: payload.tools?.map(tool => ({name: tool.function?.name || tool.name, strict: tool.function?.strict ?? tool.strict ?? false}))} : payload;
  await report({...event, phase: 'start', requestBody: boundedPayload(logged(requestBody))}, context);
  const dispatched = performance.now();
  const timing = {};
  let completed = false, statusCode = 0;
  const complete = async (outcome, responseBody) => {
    if (completed) return; completed = true;
    if (protocolAttempt) {
      const sampling = generationContextSamplingFailure(responseBody.error?.message);
      responseBody = {id: identifier(responseBody.id), usage: responseBody.usage, finishReason: responseBody.finishReason, hasToolCalls: responseBody.hasToolCalls,
        ...(responseBody.error ? {error: {code: sampling?.errorReason || identifier(responseBody.error.code), type: identifier(responseBody.error.type), message: sampling?.error || '生成准备模型请求未完成，请结合本轮失败原因与降级证据排查。'}} : {})};
    }
    timing.elapsedMs = Math.round(performance.now() - dispatched);
    const tokens = responseBody.usage?.output_tokens ?? responseBody.usage?.completion_tokens;
    if (Number.isSafeInteger(tokens) && tokens > 0 && timing.elapsedMs > 0) {
      timing.outputTokensPerSecond = Math.round(tokens * 10000 / timing.elapsedMs) / 10;
    }
    try { await report({...event, phase: 'finish', outcome, statusCode, durationMs: Date.now() - started,
      responseBody: logged({ ...responseBody, _vetraTiming: timing })}, context); }
    catch (error) { onReportError(error, {requestId: event.requestId, turnId: context?.turnId}); }
    await onComplete?.({outcome, statusCode});
  };
  let response;
  try { response = await transport(input, options); statusCode = response.status;
    timing.headersMs = Math.round(performance.now() - dispatched);
    upstreamRequestId = identifier(response.headers.get('x-request-id') || response.headers.get('request-id'));
  }
  catch (error) {
    const failure = transportFailure(error, options.signal, '模型连接失败');
    await complete(failure.outcome, {error: failure.error});
    throw error;
  }
  const observer = responseObserver(() => { timing.firstOutputMs ??= Math.round(performance.now() - dispatched); });
  const streaming = /text\/event-stream/i.test(response.headers.get('content-type') || '');
  if (!response.body) { await complete('failed', {error: {code: response.ok ? 'model_empty_response' : 'empty_response', message: '本次未返回内容'}}); return response; }
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let jsonBody = '', jsonBytes = 0, cancelled = false;
  const body = new ReadableStream({
    async pull(controller) {
      try {
        const next = await reader.read();
        if (cancelled) return;
        if (next.done) {
          if (streaming) { observer.text(decoder.decode()); observer.finish(); }
          else {
            const raw = jsonBody + decoder.decode();
            if (jsonBytes <= 128000) {
              try {
                const payload = JSON.parse(raw);
                observer.json(response.ok ? payload : {error: payload.error || payload});
              } catch {
                if (!response.ok) observer.json({error: {message: raw}});
              }
            }
          }
          const result = observer.result(streaming);
          await complete(response.ok ? result.outcome : 'failed', result.responseBody); controller.close(); return;
        }
        const text = decoder.decode(next.value, {stream: true});
        if (streaming) observer.text(text);
        else { jsonBytes += next.value.byteLength; if (jsonBytes <= 128000) jsonBody += text; }
        controller.enqueue(next.value);
      } catch (error) {
        if (cancelled) return;
        const result = observer.result(streaming).responseBody;
        const failure = transportFailure(error, options.signal, '模型响应连接中断');
        await complete(failure.outcome, {...result, error: result.error || failure.error});
        controller.error(error);
      }
    },
    async cancel(reason) {
      cancelled = true;
      try { await reader.cancel(reason); }
      finally {
        const result = observer.result(streaming);
        await complete(result.outcome === 'unknown' ? 'cancelled' : result.outcome, result.responseBody);
      }
    },
  });
  return new Response(body, {status: response.status, statusText: response.statusText, headers: response.headers});
}
