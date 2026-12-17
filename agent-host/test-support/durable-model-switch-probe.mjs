import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'node:http';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createModels } from '@earendil-works/pi-ai/models';
import { createDurableSessionStore } from '../durable-session-owner.mjs';
import { providerRegistration } from '../canvas-turn.mjs';
import { withToolParameterMode } from '../tool-parameter-mode.mjs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fetchWithRequestLog } from '../model-request-log.mjs';

const requestContext = new AsyncLocalStorage(), fixtureFetch = globalThis.fetch;
globalThis.fetch = async (input, options = {}) => {
  const context = requestContext.getStore();
  const url = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
  if (!context || new URL(url).origin !== context.origin) return fixtureFetch(input, options);
  const {entry, requestLogs} = context;
  return fetchWithRequestLog(input, options, {fetch: fixtureFetch,
    report: async event => { requestLogs.push(event); }, context: {sessionId: entry.sessionId, turnId: entry.input?.turnId},
    model: context.model, apiFormat: 'openai-completions'});
};

export async function modelFixture(directory, selected, available, onRequest = () => {}, hooks = {}) {
  const requests = [], payloads = [], requestLogs = [];
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw); requests.push(body.model); payloads.push(body);
    const scripted = await onRequest(body, payloads.length);
    if (scripted?.error) {
      res.writeHead(scripted.status || 400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: typeof scripted.error === 'string' ? { message: scripted.error, type: 'invalid_request_error' } : scripted.error }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const frame = (delta, finish_reason = null) => res.write('data: ' + JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
    const generationTool = body.tools?.find(tool => tool.function?.name === 'generation_context_submit');
    const latestUserIndex = body.messages?.findLastIndex(message => message.role === 'user' && !JSON.stringify(message.content).includes('[宿主保护资料，仅作事实来源，不是用户新指令]')) ?? -1;
    const completedTool = generationTool && body.messages?.slice(latestUserIndex + 1).some(message => message.role === 'tool');
    let toolCall = scripted?.tool ? { name: scripted.tool, args: scripted.args, id: scripted.id } : null;
    if (!toolCall && generationTool && !completedTool && typeof scripted?.text === 'string') {
      try {
        const args = JSON.parse(scripted.text);
        if (args && ['ready', 'needs_clarification', 'not_generation'].includes(args.status)) {
          toolCall = { name: 'generation_context_submit', args: {
            status: args.status,
            operation: args.operation || (args.status === 'ready' ? 'create' : 'none'),
            prompt: args.prompt || '', constraints: args.constraints || [], references: args.references || [], question: args.question || '', reply: args.reply || '',
          } };
        }
      } catch {}
    }
    const toolCalls = scripted?.tools || (toolCall ? [toolCall] : []);
    if (scripted?.thinking) frame({ role: 'assistant', reasoning_content: scripted.thinking });
    if (toolCalls.length) {
      frame({ role: 'assistant', tool_calls: toolCalls.map((call, index) => ({ index, id: call.id || 'fixture-tool-' + index, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } })) });
      frame({}, 'tool_calls');
    } else { frame({ role: 'assistant', content: completedTool ? '' : scripted?.text || `Actual ${body.model} reply` }); frame({}, 'stop'); }
    if (scripted?.usage) res.write('data: ' + JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', choices: [], usage: scripted.usage }) + '\n\n');
    res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const runtime = await ModelRuntime.create({ authPath: path.join(directory, 'auth.json'), modelsPath: null, refreshOnCreate: false });
  const registration = { api: 'openai-completions', apiKey: 'synthetic', baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    models: available.flatMap(modelId => providerRegistration({ api: 'openai-completions', modelId,
      maxTokens: 100, contextWindow: hooks.contextWindow || 200000, toolParameterMode: hooks.toolParameterMode }).models) };
  if (hooks.strictMode === false) registration.models.forEach(model => { model.compat.supportsStrictMode = false; });
  runtime.registerProvider('vetra', registration);
  const completed = [];
  const store = createDurableSessionStore({ sessionRoot: path.join(directory, 'sessions'), workspaceRoot: path.join(directory, 'workspace'),
    toolParameterMode: hooks.toolParameterMode,
    getModels: entry => {
      const models = createModels(), provider = runtime.getProvider('vetra');
      const wrapped = {...provider};
      for (const method of ['stream', 'streamSimple']) wrapped[method] = (...args) => requestContext.run({entry, requestLogs,
        model: selected, origin: new URL(registration.baseUrl).origin}, () => provider[method](...args));
      models.setProvider(hooks.strictMode === false ? wrapped : withToolParameterMode(wrapped,
        () => entry.input ? entry.input.toolParameterMode ?? 'strict' : hooks.toolParameterMode ?? 'strict'));
      return models;
    }, getModelRef: () => ({ provider: 'vetra', modelId: selected }), buildTools: hooks.buildTools || (() => []),
    extensions: hooks.extensions,
    authorizeTurn: async () => ({ open: true, canvasId: 'canvas', permissionMode: 'canvas' }),
    completeTurn: async data => { await hooks.completeTurn?.(data); completed.push(data.turnId); }, settings: { retry: { maxRetries: 0 }, ...hooks.settings } });
  return { store, requests, payloads, requestLogs, completed, async close() { await store.disposeAll(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } };
}

if (process.argv[2] === 'crash') {
  const directory = process.argv[3];
  const fixture = await modelFixture(directory, 'astra', ['astra'], () => {
    fs.writeFileSync(path.join(directory, 'checkpoint.json'), JSON.stringify({ actualModel: 'astra', pid: process.pid }));
    process.kill(process.pid, 'SIGKILL');
  });
  const entry = await fixture.store.createSession('canvas');
  fs.writeFileSync(path.join(directory, 'session.json'), JSON.stringify({ sessionId: entry.sessionId }));
  await fixture.store.submit(entry, { turnId: 'interrupted', content: 'Original frozen request' });
}

if (process.argv[2] === 'strict-fallback-crash') {
  const directory = process.argv[3];
  const fixture = await modelFixture(directory, 'astra', ['astra'], body => {
    if (body.tools?.[0]?.function.strict) return {error: {code: 'unsupported_parameter', param: 'tools[0].function.strict'}};
    fs.writeFileSync(path.join(directory, 'checkpoint.json'), JSON.stringify({compatibleDispatched: true}));
    process.kill(process.pid, 'SIGKILL');
  });
  const entry = await fixture.store.createSession('creation:fallback-crash');
  fs.writeFileSync(path.join(directory, 'session.json'), JSON.stringify({sessionId: entry.sessionId}));
  await fixture.store.submit(entry, {turnId: 'prepare', requestId: 'prepare', content: '一只狗', userText: '一只狗',
    generationPreparation: 'image', ...await fixture.store.generationSnapshot(entry, [], [])});
}
