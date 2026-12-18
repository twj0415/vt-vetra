import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchWithRequestLog, requestLogPayload} from './model-request-log.mjs';

const metadata = {context: {turnId: 'aabbccddeeff0011', sessionId: 'durable:fixture'}, model: 'fixture', channelId: 'channel', apiFormat: 'openai-completions'};

test('reasoning-only or truncated completions never masquerade as success', async () => {
  for (const [finishReason, content, expected] of [['stop', '', 'model_empty_response'], ['length', '', 'model_output_limit'], ['length', 'partial', 'model_output_limit']]) {
    const source = 'data: ' + JSON.stringify({choices: [{delta: {content, reasoning_content: 'private reasoning'}, finish_reason: finishReason}],
      usage: {completion_tokens: 16383, completion_tokens_details: {reasoning_tokens: 16383}}}) + '\n\ndata: [DONE]\n\n';
    const {events} = await observe(source);
    const finish = events.at(-1);
    assert.equal(finish.outcome, 'failed');
    assert.equal(finish.responseBody.error.code, expected);
    assert.equal(finish.responseBody.finishReason, finishReason);
    assert.equal(finish.responseBody.text, content);
    assert(!JSON.stringify(finish).includes('private reasoning'));
  }
});

test('tool-only responses are valid and are not reported as empty', async () => {
  for (const payload of [
    {choices: [{delta: {tool_calls: [{index: 0, function: {name: 'read', arguments: '{}'}}]}, finish_reason: 'tool_calls'}]},
    {type: 'content_block_start', content_block: {type: 'tool_use', name: 'read'}},
    {type: 'response.output_item.added', item: {type: 'function_call', name: 'read'}},
  ]) {
    const {events} = await observe('data: ' + JSON.stringify(payload) + '\n\ndata: [DONE]\n\n');
    assert.equal(events.at(-1).outcome, 'succeeded');
    assert.equal(events.at(-1).responseBody.hasToolCalls, true);
    const timing = events.at(-1).responseBody._vetraTiming;
    assert(timing.headersMs >= 0 && timing.firstOutputMs >= timing.headersMs && timing.elapsedMs >= timing.firstOutputMs);
  }
});

test('provider error finish reasons remain failures with empty, partial or tool output', async () => {
  for (const delta of [
    {reasoning_content: 'private reasoning'},
    {content: 'partial'},
    {tool_calls: [{index: 0, function: {name: 'read', arguments: '{}'}}]},
  ]) {
    const payload = {choices: [{delta, finish_reason: 'error'}], usage: {completion_tokens: 2}};
    const source = 'data: ' + JSON.stringify(payload) + '\n\ndata: [DONE]\n\n';
    for (const [body, options] of [[source, {}], [JSON.stringify(payload), {headers: {'content-type': 'application/json'}}]]) {
      const {text, events} = await observe(body, options);
      const finish = events.at(-1);
      assert.equal(text, body);
      assert.equal(finish.statusCode, 200);
      assert.equal(finish.outcome, 'failed');
      assert.equal(finish.responseBody.error.code, 'server_error');
      assert.equal(finish.responseBody.finishReason, 'error');
      assert.equal(finish.responseBody.text, delta.content || '');
      assert.equal(finish.responseBody.usage.completion_tokens, 2);
      assert(!JSON.stringify(finish).includes('private reasoning'));
    }
  }
});

test('provider error finish reasons preserve explicit upstream error details', async () => {
  const payload = {error: {code: 'model_not_found', message: 'invalid model'}, choices: [{delta: {}, finish_reason: 'error'}]};
  const {events} = await observe('data: ' + JSON.stringify(payload) + '\n\ndata: [DONE]\n\n');
  assert.equal(events.at(-1).outcome, 'failed');
  assert.deepEqual(events.at(-1).responseBody.error, payload.error);
});

async function observe(body, options = {}) {
  const events = [];
  const response = await fetchWithRequestLog('https://user:secret@example.com/v1/chat/completions?key=secret', {method: 'POST', body: JSON.stringify({messages: [{role: 'user', content: '你好'}], apiKey: 'secret'})}, {
    ...metadata, report: async event => events.push(event),
    fetch: async () => new Response(body, {headers: {'content-type': 'text/event-stream'}, ...options}),
  });
  return {text: await response.text(), events};
}

test('Responses snapshots do not duplicate streamed text and retain truncation reasons', async () => {
  for (const limited of [false, true]) {
    const frames = [
      {type: 'response.output_text.delta', delta: 'partial'},
      {type: limited ? 'response.incomplete' : 'response.completed', response: {
        incomplete_details: limited ? {reason: 'max_output_tokens'} : null,
        output: [{type: 'message', content: [{type: 'output_text', text: 'partial'}]}],
      }},
    ];
    const source = frames.map(frame => 'data: ' + JSON.stringify(frame) + String.fromCharCode(10, 10)).join('');
    const result = await observe(source);
    const finish = result.events.at(-1);
    assert.equal(finish.responseBody.text, 'partial');
    assert.equal(finish.outcome, limited ? 'failed' : 'succeeded');
    assert.equal(finish.responseBody.error?.code, limited ? 'model_output_limit' : undefined);
  }
});

test('stream bytes are preserved and usage is retained with one start and finish', async () => {
  const source = 'data: {"id":"answer","choices":[{"delta":{"content":"你好"}}]}\r\n\r\ndata: {"choices":[{"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":3}}\r\n\r\ndata: [DONE]\r\n\r\n';
  const bytes = new TextEncoder().encode(source);
  const body = new ReadableStream({start(controller) { for (const byte of bytes) controller.enqueue(Uint8Array.of(byte)); controller.close(); }});
  const result = await observe(body);
  assert.equal(result.text, source);
  assert.deepEqual(result.events.map(event => event.phase), ['start', 'finish']);
  assert.equal(result.events[1].requestId, result.events[0].requestId);
  assert.equal(result.events[1].outcome, 'succeeded');
  assert.equal(result.events[1].responseBody.text, '你好');
  assert.equal(result.events[1].responseBody.usage.prompt_tokens, 12);
  assert.equal(result.events[0].requestBody.apiKey, '[REDACTED]');
  assert.equal(result.events[0].upstreamUrl, 'https://example.com/v1/chat/completions');
});

test('HTTP success with a provider stream error is failed', async () => {
  const result = await observe('data: {"type":"error","error":{"message":"invalid model"}}\n\n');
  assert.equal(result.events[1].statusCode, 200);
  assert.equal(result.events[1].outcome, 'failed');
});

test('SDK cancellation after a complete SSE message retains success', async () => {
  const events = [];
  const source = 'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
  const response = await fetchWithRequestLog('https://example.com/v1/messages', {}, {...metadata, report: async event => events.push(event),
    fetch: async () => new Response(new ReadableStream({start(controller) {controller.enqueue(new TextEncoder().encode(source));}}), {headers: {'content-type': 'text/event-stream'}}),
  });
  const reader = response.body.getReader(); await reader.read(); await reader.cancel();
  assert.equal(events[1].outcome, 'succeeded');
});

test('incomplete streams and invalid JSON cannot be labeled successful', async () => {
  for (const [body, options] of [['data: {"choices":[{"delta":{"content":"partial"}}]}\n\n', {}], ['not-json', {headers: {'content-type': 'application/json'}}]]) {
    const result = await observe(body, options);
    assert.equal(result.events[1].outcome, 'unknown');
  }
  assert.equal((await observe('{}', {status: 502})).events[1].outcome, 'failed');
});

test('bodyless HTTP success records an empty response failure', async () => {
  const events = [];
  const response = await fetchWithRequestLog('https://example.com/v1/messages', {}, {...metadata,
    report: async event => events.push(event), fetch: async () => new Response(null, {status: 204}),
  });
  assert.equal(response.status, 204);
  assert.equal(events.at(-1).outcome, 'failed');
  assert.equal(events.at(-1).responseBody.error.code, 'model_empty_response');
});

test('cancelled response records interruption once', async () => {
  const events = [];
  const response = await fetchWithRequestLog('https://example.com/v1/messages', {method: 'POST'}, {...metadata,
    report: async event => events.push(event), fetch: async () => new Response(new ReadableStream()),
  });
  await response.body.cancel();
  assert.deepEqual(events.map(event => event.phase), ['start', 'finish']);
  assert.equal(events[1].outcome, 'cancelled');
});

test('start receipt failure prevents dispatch and finish receipt failure preserves output', async () => {
  let dispatched = false, diagnostic = false;
  await assert.rejects(fetchWithRequestLog('https://example.com/v1/messages', {}, {...metadata, report: async () => {throw Error('storage unavailable');}, fetch: async () => {dispatched = true;}}));
  assert.equal(dispatched, false);
  const response = await fetchWithRequestLog('https://example.com/v1/messages', {}, {...metadata,
    report: async event => {if (event.phase === 'finish') throw Error('storage unavailable');}, onReportError: () => {diagnostic = true;},
    fetch: async () => Response.json({content: [{type: 'text', text: 'ok'}]}),
  });
  assert.equal((await response.json()).content[0].text, 'ok');
  assert.equal(diagnostic, true);
});

test('redaction keeps token counts and removes credentials and embedded media', () => {
  const result = requestLogPayload({input_tokens: 8, output_tokens: 4, access_token: 'secret', image_url: 'data:xxx', url: 'https://name:secret@example.com/file?key=secret'});
  assert.equal(result.input_tokens, 8);
  assert.equal(result.output_tokens, 4);
  assert.equal(result.access_token, '[REDACTED]');
  assert.equal(result.image_url, '[媒体已省略]');
  assert.equal(result.url, 'https://example.com/file');
});

test('HTTP failures retain plain text and top-level provider messages', async () => {
  for (const body of ['Upstream request failed', JSON.stringify({message: 'Upstream request failed'})]) {
    const result = await observe(body, {status: 502, headers: {'content-type': 'text/plain'}});
    assert.equal(result.events[1].outcome, 'failed');
    assert.equal(result.events[1].responseBody.error.message, 'Upstream request failed');
  }
});

test('transport failure, timeout and interruption keep distinct codes without raw errors', async () => {
  for (const [name, code, outcome] of [['TypeError', 'transport_error', 'failed'], ['TimeoutError', 'upstream_timeout', 'failed'], ['AbortError', 'request_cancelled', 'cancelled']]) {
    const events = [];
    const failure = Object.assign(Error('PRIVATE https://host/?key=PRIVATE'), {name});
    await assert.rejects(fetchWithRequestLog('https://example.com/v1/messages', {}, {...metadata, report: async event => events.push(event), fetch: async () => {throw failure;}}));
    assert.equal(events[1].outcome, outcome);
    assert.equal(events[1].responseBody.error.code, code);
    assert.equal(JSON.stringify(events).includes('PRIVATE'), false);
    assert.equal(events.length, 2);
  }
});

test('a response read failure is reported without masking the original exception', async () => {
  const events = [];
  const failure = new TypeError('connection terminated');
  const response = await fetchWithRequestLog('https://example.com/v1/messages', {}, {...metadata, report: async event => events.push(event), fetch: async () => new Response(new ReadableStream({start(controller) {controller.error(failure);}}), {headers: {'content-type': 'text/event-stream'}})});
  await assert.rejects(response.text(), error => error === failure);
  assert.equal(events[1].outcome, 'failed');
  assert.equal(events[1].responseBody.error.code, 'transport_error');
});

test('preparation protocol logs retain safe evidence and upstream request ids without source text', async () => {
  const events = [];
  const response = await fetchWithRequestLog('https://example.com/v1/chat/completions', {body: JSON.stringify({
    messages: [{role: 'user', content: 'PRIVATE user prompt'}], tools: [{function: {name: 'generation_context_submit', strict: true}}],
  })}, {...metadata, protocolAttempt: {configuredMode: 'strict', effectiveMode: 'compatible', attempt: 2, retryOfRequestId: 'first',
    evidence: {parameter: 'tools[0].function.strict', code: 'unsupported_parameter', statusCode: 400}},
    report: async event => events.push(event), fetch: async () => Response.json({error: {message: 'Invalid schema PRIVATE user prompt', code: 'invalid_schema'}},
      {status: 400, headers: {'x-request-id': 'upstream-123'}})});
  await response.text();
  assert.equal(events[0].requestBody._vetraProtocol.retryOfRequestId, 'first');
  assert.equal(events[1].responseBody._vetraProtocol.upstreamRequestId, 'upstream-123');
  assert.equal(events[1].responseBody.error.code, 'generation_context_schema_unsupported');
  assert.ok(!JSON.stringify(events).includes('PRIVATE'));
});
