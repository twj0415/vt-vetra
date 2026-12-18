import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { AsyncLocalStorage } from 'node:async_hooks';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createModels } from '@earendil-works/pi-ai/models';
import { createOperationBridge } from './operation-bridge.mjs';
import { createDurableSessionStore } from './durable-session-owner.mjs';
import { canvasCommand, commandReply } from './canvas-command.mjs';

async function fixtureStore(directory, baseUrl) {
  const runtime = await ModelRuntime.create({ authPath: path.join(directory, 'auth.json'), modelsPath: null, refreshOnCreate: false });
  runtime.registerProvider('fixture', { api: 'openai-completions', apiKey: 'synthetic', baseUrl: `${baseUrl}/v1`, models: [{ id: 'fixture', name: 'fixture', reasoning: false, input: ['text'], contextWindow: 200000, maxTokens: 2048, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] });
  const models = createModels();
  models.setProvider(runtime.getProvider('fixture'));
  const bridge = createOperationBridge({ opsUrl: baseUrl, hostToken: 'synthetic', turnBudgetContext: new AsyncLocalStorage() });
  await bridge.loadDescriptors();
  return createDurableSessionStore({ sessionRoot: path.join(directory, 'sessions'), workspaceRoot: path.join(directory, 'workspace'),
    getModels: () => models, getModelRef: () => ({ provider: 'fixture', modelId: 'fixture' }), buildTools: bridge.buildTools,
    authorizeTurn: async () => ({ open: true, canvasId: 'canvas', permissionMode: 'canvas' }), completeTurn: async () => {}, settings: { retry: { maxRetries: 0 } } });
}

test('explicit canvas commands use one authorized batch, persist once and never dispatch a model', { timeout: 30000 }, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vetra-canvas-command-'));
  const descriptors = JSON.parse(fs.readFileSync(new URL('./operation-descriptors.fixture.json', import.meta.url), 'utf8'));
  const attachments = Array.from({length: 6}, (_, i) => ({ kind: 'image', assetId: `a${i}`, resourceId: `r${i}` }));
  const base = { canvasId: 'canvas', scope: {kind: 'canvas', id: 'canvas'}, permissionMode: 'canvas', revisionBefore: 11 };
  const command = { ...base, userText: '请帮我把这六张图片加到画布上', attachments };
  const planned = canvasCommand(command);
  const selected = { ...base, selectedNodeIds: ['one', 'two'] };
  assert.deepEqual(canvasCommand({ ...selected, userText: '把选中节点提示词里的"绸带"改成" 蓝色绸带 "' }).args.edit,
    { mode: 'replaceAll', match: '绸带', text: ' 蓝色绸带 ' });
  for (const userText of ['先分析选中节点的正文追加“x”', '选中节点的正文追加“x”，再排版', '选中节点的正文追加“x"']) {
    assert.equal(canvasCommand({ ...selected, userText }), undefined);
  }
  assert.deepEqual(canvasCommand({ ...command, userText: '添加6张图片到画布' }), planned);
  assert.throws(() => commandReply(planned, { revision: 12, created: [{ id: 'one' }] }), {reason:'canvas_receipt_missing'});
  for (const extra of [{permissionMode:'read-only'}, {userText:'把其中五张图加到画布'}, {userText:'把这六张图片加到画布，按内容分组'},
    {userText:'不要把这六张图片加到画布'}, {userText:'把5张图加到画布'}, {skills:[{}]}, {questionAnswer:{}}, {references:[{kind:'canvas',id:'foreign'}]}]) {
    assert.equal(canvasCommand({...command, ...extra}), undefined);
  }
  const writes = [];
  let requests = 0, store;
  const server = createServer(async (req, res) => {
    if (req.url === '/ops') return res.end(JSON.stringify({ code: 0, data: { ops: descriptors } }));
    if (!req.url.startsWith('/ops/')) { requests++; res.writeHead(400); return res.end('{}'); }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const { params, opId } = JSON.parse(raw);
    writes.push({ name: req.url, params, opId, turn: req.headers['x-vetra-agent-turn'] });
    const result = { canvasId: 'canvas', revision: params.expectedRevision + 1, previousRevision: params.expectedRevision,
      created: params.items?.map(item => ({id: item.assetId})), updatedNodeIds: params.nodeIds ?? params.updates?.map(item => item.nodeId), draftConfigured: Boolean(params.patch),
      createdEdgeIds: params.edges?.map((_, i) => `edge-${i}`) };
    res.end(JSON.stringify({ code: 0, data: { result } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    store = await fixtureStore(directory, baseUrl);
    let entry = await store.ensureSession('canvas');
    const session = entry.sessionId;
    const cases = [[command.userText, 'canvas.assets.import'], ['把选中的节点横向排列', 'canvas.nodes.arrange'],
      ['把选中的视频时长改成8秒', 'canvas.nodes.configure'], ['按选择顺序连线', 'canvas.edges.create'],
      ['把选中节点的提示词中的“绸带”替换为“蓝色 绸带”', 'canvas.nodes.update'], ['选中节点的正文追加“ 保留空格”', 'canvas.nodes.update']];
    for (const [index, [text, op]] of cases.entries()) {
      const input = { ...base, revisionBefore: 11 + index, turnId: `turn-${index}`, userText: text, content: [{type:'text', text}],
        ...(index === 0 ? {attachments, references: attachments.map(item => ({kind:'asset', id:item.assetId}))} : {selectedNodeIds: ['one', 'two']}) };
      const started = performance.now();
      let submission = await store.submit(entry, input);
      if (op === 'canvas.nodes.arrange') {
        // The durable command was admitted, but the old host never ran the operation.
        await submission.wait(BACKGROUND_CONTEXT);
        await store.disposeAll();
        store = await fixtureStore(directory, baseUrl);
        entry = await store.ensureSession('canvas', session);
        submission = await store.recover(entry);
      }
      const result = await store.wait(entry, submission);
      console.log(op, Math.round(performance.now() - started), 'ms');
      assert.equal(requests, 0);
      assert.equal(result.error, null, JSON.stringify(result));
      assert.equal(writes[index].name, `/ops/${op}`);
      if (index === 4) assert.deepEqual(writes[index].params.edit, { mode: 'replaceAll', match: '绸带', text: '蓝色 绸带' });
      if (index === 5) assert.deepEqual(writes[index].params.edit, { mode: 'append', text: ' 保留空格' });
      assert.equal(writes[index].turn, input.turnId);
      assert.equal(result.change.revisionAfter, input.revisionBefore + 1);
      assert.equal(result.toolCalls.length, 1);
      assert.equal(result.change.operationIds[0], writes[index].opId);
      if (!index) assert.equal(result.change.createdNodeIds.length, 6);
      const duplicate = await store.submit(entry, input);
      assert.equal((await store.wait(entry, duplicate)).reply, result.reply);
      assert.equal(writes.length, index + 1);
    }
    await store.disposeAll();
    store = await fixtureStore(directory, baseUrl);
    entry = await store.ensureSession('canvas', session);
    const history = await store.history('canvas', entry.sessionId);
    assert.equal(history.turns.length, cases.length);
    assert.match(history.turns[0].reply, /6 份素材/);
    assert.equal(requests, 0);
  } finally {
    await store?.disposeAll();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

for (const steer of [false, true]) test(`Durable copies 11 drafts with a local receipt (supplement=${steer})`, { timeout: 30000 }, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vetra-canvas-copy-'));
  const descriptors = JSON.parse(fs.readFileSync(new URL('./operation-descriptors.fixture.json', import.meta.url), 'utf8'));
  const updates = Array.from({ length: 11 }, (_, i) => ({ nodeId: `right-${i}`, sourceNodeId: `left-${i}` }));
  const edit = { mode: 'before', match: '[Shot 1]', text: '彩旗轻摆。\n' };
  const writes = [], requests = [];
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const server = createServer(async (req, res) => {
    if (req.url === '/ops') return res.end(JSON.stringify({ code: 0, data: { ops: descriptors } }));
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    if (req.url.startsWith('/ops/')) {
      writes.push({ url: req.url, ...body });
      const result = { canvasId: 'canvas', revision: 8, previousRevision: 7, updatedNodeIds: updates.map(item => item.nodeId) };
      return res.end(JSON.stringify({ code: 0, data: { result } }));
    }
    requests.push(body);
    if (steer && requests.length === 1) {
      started.resolve();
      await release.promise;
    }
    const draftId = /draftId=(\d+)/.exec(JSON.stringify(body.messages))?.[1];
    const call = requests.length === 1 ? ['canvas_nodes_update', { updates, edit, expectedRevision: 7, finishTurn: true }]
      : steer && requests.length === 2 && draftId ? ['canvas_nodes_update_resume', { draftId }] : null;
    const delta = call ? { role: 'assistant', tool_calls: [{ index: 0, id: `call-${requests.length}`, type: 'function',
      function: { name: call[0], arguments: JSON.stringify(call[1]) } }] } : { role: 'assistant', content: '已按追加要求处理' };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const frame of [{ delta, finish_reason: null }, { delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }]) {
      res.write('data: ' + JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model: 'fixture', choices: [{ index: 0, ...frame }] }) + '\n\n');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let store;
  try {
    store = await fixtureStore(directory, `http://127.0.0.1:${server.address().port}`);
    const entry = await store.ensureSession('canvas');
    const submission = await store.submit(entry, { turnId: 'copy-turn', content: '复制左侧 11 个原稿到右侧，加上彩旗轻摆', revisionBefore: 7 });
    if (steer) {
      await started.promise;
      await store.supplement(entry, { requestId: 'also', content: '保留原要求，并说明结果' });
      release.resolve();
    }
    const result = await store.wait(entry, submission);
    assert.equal(result.error, null);
    assert.equal(requests.length, steer ? 3 : 1);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].url, '/ops/canvas.nodes.update');
    assert.deepEqual(writes[0].params, { canvasId: 'canvas', expectedRevision: 7, updates, edit });
    assert.equal(result.reply, steer ? '已按追加要求处理' : '已更新 11 个节点。');
    assert.equal(result.contentParts.at(-1).text, result.reply);
    assert.equal(result.change.updatedNodeIds.length, 11);
    assert.equal((await store.history('canvas', entry.sessionId)).turns[0].reply, result.reply);
    if (steer) assert.match(JSON.stringify(requests[1].messages), /保留原要求/);
  } finally {
    release.resolve();
    await store?.disposeAll();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('official Durable creates a free-form Markdown document alongside ordered image attachments', { timeout: 30000 }, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vetra-canvas-import-'));
  const descriptors = JSON.parse(fs.readFileSync(new URL('./operation-descriptors.fixture.json', import.meta.url), 'utf8'));
  const attachments = [5, 6, 7, 1, 2, 3, 4].map(i => ({ kind: 'image', name: `分镜${i}.png`, assetId: `asset-${i}`, resourceId: `res-${i}` }));
  attachments.push({ kind: 'file', name: '分镜.txt', assetId: 'script', resourceId: 'text' });
  const imageNodeIds = Array.from({ length: 7 }, (_, i) => `node-${i+1}`);
  const source = '第一幕 内景 夜\n\n甲：出发！\n转场：淡出';
  const steps = [
    ['canvas_assets_import', { imagesOnly: true }],
    ['canvas_documents_create', { documents: [source] }],
  ];
  const writes = [];
  let requests = 0, providerError, store;
  const server = createServer(async (req, res) => {
    try {
      if (req.url === '/ops') return res.end(JSON.stringify({ code: 0, data: { ops: descriptors } }));
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      if (req.url.startsWith('/ops/')) {
        assert.equal(req.headers['x-vetra-agent-turn'], 'canvas-import-turn');
        writes.push({ url: req.url, ...body });
        const result = writes.length === 1
          ? { previousRevision: 44, revision: 45, created: imageNodeIds.map(id => ({id})), imageNodeIds, writeBaselines: {'node.binding:node-1':'internal'} }
          : { previousRevision: 45, revision: 46, created: [{id: 'doc', type: 'markdown'}] };
        return res.end(JSON.stringify({ code: 0, data: { result: { canvasId: 'canvas', ...result } } }));
      }
      const step = steps[requests++];
      assert(!body.tools.some(tool => tool.function.name === 'canvas_script_create'));
      if (step) assert(body.tools.some(tool => tool.function.name === step[0]));
      assert(!JSON.stringify(body.messages).includes('writeBaselines'));
      const delta = step ? { role: 'assistant', tool_calls: [{ index: 0, id: `step-${requests}`, type: 'function', function: { name: step[0], arguments: JSON.stringify(step[1]) } }] }
        : { role: 'assistant', content: '已完成' };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const frame = (delta, finish_reason) => res.write('data: ' + JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model: 'fixture', choices: [{index: 0, delta, finish_reason}] }) + '\n\n');
      frame(delta, null);
      frame({}, step ? 'tool_calls' : 'stop');
      res.end('data: [DONE]\n\n');
    } catch (error) {
      providerError = error;
      res.writeHead(500);
      res.end('fixture assertion failed');
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    store = await fixtureStore(directory, baseUrl);
    const entry = await store.ensureSession('canvas');
    const submission = await store.submit(entry, { turnId: 'canvas-import-turn', content: `按镜号导入七图，将这段剧本放到画布上\n${source}`, attachments, revisionBefore: 42 });
    const result = await store.wait(entry, submission);
    if (providerError) throw providerError;
    assert.equal(result.error, null);
    assert.equal(writes.length, 2);
    assert.equal(writes[0].url, '/ops/canvas.assets.import');
    assert.deepEqual(writes[0].params, { canvasId: 'canvas', expectedRevision: 42, items: imageNodeIds.map((_,i) => ({assetId:`asset-${i+1}`,resourceId:`res-${i+1}`})) });
    assert.equal(writes[1].url, '/ops/canvas.nodes.create');
    assert.deepEqual(writes[1].params, { canvasId:'canvas', expectedRevision:45, nodes:[{type:'markdown',title:'第一幕 内景 夜',prompt:source}] });
    assert.deepEqual(result.change.createdNodeIds, [...imageNodeIds, 'doc']);
  } finally {
    await store?.disposeAll();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('official Durable provider receives complete parseable 23-node view and original field chunk', { timeout: 30000 }, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vetra-canvas-view-'));
  const longPrompt = 'original prompt '.repeat(4000);
  let canvas = { nodes: Array.from({ length: 23 }, (_, i) => ({ id: `node-${i}`, type: i === 0 ? 'image' : 'video',
    title: `synthetic shot ${i}`, metadata: { prompt: i === 22 ? longPrompt : `prompt ${i}`, model: 'configured-model',
      size: '16:9', seconds: '5', assetId: `asset-${i}`, taskId: `task-${i}`, storageKey: `resource:r-${i}`,
      taskFailureDiagnostics: { request: 'diagnostic blob '.repeat(10000) },
      ...(i === 0 ? { svg: '<svg>' + 'synthetic'.repeat(50000) + '</svg>' } : {}) } })),
    connections: [{ id: 'edge', source: 'node-0', target: 'node-22' }], revision: 399 };
  if (process.env.VETRA_CANVAS_VIEW_TEST_FIXTURE) {
    canvas = JSON.parse(fs.readFileSync(process.env.VETRA_CANVAS_VIEW_TEST_FIXTURE, 'utf8'));
    assert.equal(canvas.nodes.length, 23);
    canvas.revision = 399;
    for (let i = 0; i < canvas.nodes.length; i++) {
      canvas.nodes[i].id = `node-${i}`;
      canvas.nodes[i].metadata = { ...canvas.nodes[i].metadata, model: 'configured-model',
        taskId: `task-${i}`, storageKey: `resource:r-${i}`,
        ...(i === 22 ? { prompt: longPrompt } : {}) };
    }
  }
  canvas.nodes[0].metadata = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`field-${i}`, 'x'.repeat(1900)]));
  let requests = 0, reads = 0, providerError;
  const server = createServer(async (req, res) => {
    try {
    let raw = ''; for await (const chunk of req) raw += chunk;
    if (req.url === '/ops') { res.end(JSON.stringify({ code: 0, data: { ops: [{ id: 'canvas.get', assistantModes: ['canvas', 'full-access', 'read-only'], readOnly: true,
      summary: 'Read canvas', params: { type: 'object', properties: { canvasId: { type: 'string' } } } }] } })); return; }
    if (req.url === '/ops/canvas.get') {
      const body = JSON.parse(raw); assert.deepEqual(body.params, { canvasId: 'canvas' });
      assert.equal(req.headers['x-vetra-agent-turn'], 'canvas-view-turn');
      reads++;
      // Keep the request in flight until both independent SDK calls can join it.
      await new Promise(resolve => setTimeout(resolve, 45));
      const latest = reads === 1 ? canvas : { revision: 400, nodes: [], connections: [] };
      res.end(JSON.stringify({ code: 0, data: { result: { canvasId: 'canvas', canvas: latest } } })); return;
    }
    const payload = JSON.parse(raw); requests++;
    const descriptor = payload.tools.find(tool => tool.function.name === 'canvas_get');
    assert(descriptor.function.parameters.properties.readView, 'actual official provider schema lacks paging');
    const toolResults = payload.messages.filter(message => message.role === 'tool');
    if (requests > 1) {
      const content = toolResults.at(-1).content;
      const text = typeof content === 'string' ? content : content.map(part => part.text || '').join('');
      assert(!text.includes('Output truncated'), 'official truncation still corrupted tool JSON');
      const view = JSON.parse(text);
      assert(Buffer.byteLength(text) < 40000);
      if (requests === 2) {
        assert.equal(view.result.canvas.revision, 399);
        assert.deepEqual(view.result.canvas.nodeIndex.map(n => n.id), canvas.nodes.map(n => n.id));
        assert.equal(view.result.readView.nodeIndexPage.recordsComplete, true);
        assert.equal(view.result.canvas.nodes[0].id, 'node-0');
        assert.equal(view.result.canvas.nodes[0].complete, false);
      } else if (requests === 3) {
        assert.equal(view.result.readView.latestRevision, 400);
        assert.equal(view.result.value[0].value.id, 'node-0');
        assert.equal(view.result.value[0].value.complete, false);
        assert.equal(view.result.readView.complete, false);
      } else if (requests === 4) {
        assert.equal(view.result.value, 'x'.repeat(1900));
        assert.equal(view.result.readView.complete, true);
      } else if (requests === 5) {
        const tail = view.result.value;
        assert.equal(tail.id, 'node-22');
        assert.equal(tail.metadata.taskId, 'task-22'); assert.equal(tail.metadata.storageKey, 'resource:r-22');
        assert.equal(tail.metadata.model, 'configured-model');
        assert.equal(tail.metadata.prompt.complete, false);
      } else {
        assert.equal(toolResults.length, 6);
        const range = JSON.parse(toolResults.find(message => message.tool_call_id === 'range').content);
        assert.equal(range.result.value, longPrompt.slice(1500, 2900));
        assert.equal(range.result.readView.nextTextOffset, 2900);
        assert.equal(JSON.parse(toolResults.find(message => message.tool_call_id === 'canvas-5').content).result.value, longPrompt.slice(8000, 16000));
      }
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const frame = (delta, finish_reason = null) => res.write('data: ' + JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model: 'fixture', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
    const args = requests === 1 ? {} : { readView: { expectedRevision: 399,
      ...(requests === 2 ? { section: 'canvas', fieldPath: '/nodes' } :
        requests === 3 ? { nodeId: 'node-0', fieldPath: '/metadata/field-19' } :
        { nodeId: 'node-22', ...(requests === 5 ? { fieldPath: '/metadata/prompt', textOffset: 8000 } : {}) }) } };
    const calls = [{ index: 0, id: `canvas-${requests}`, type: 'function', function: { name: 'canvas_get', arguments: JSON.stringify(args) } }];
    if (requests === 5) calls.push({ index: 1, id: 'range', type: 'function', function: { name: 'canvas_get',
      arguments: JSON.stringify({ readView: { ...args.readView, textOffset: 1500, limit: 1400 } }) } });
    frame(requests < 6 ? { role: 'assistant', tool_calls: calls } : { role: 'assistant', content: 'Verified all 23 IDs and revision' });
    frame({}, requests < 6 ? 'tool_calls' : 'stop'); res.end('data: [DONE]\n\n');
    } catch (error) { providerError = error; res.writeHead(500); res.end('fixture assertion failed'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  let store;
  try {
    store = await fixtureStore(directory, baseUrl);
    const entry = await store.ensureSession('canvas');
    const submitted = await store.submit(entry, { turnId: 'canvas-view-turn', content: 'Read the canvas and inspect the final node original prompt', revisionBefore: 399 });
    const result = await store.wait(entry, submitted);
    if (providerError) throw providerError;
    assert.equal(result.error, null); assert.equal(requests, 6); assert.equal(reads, 5);
  } finally {
    await store?.disposeAll(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
