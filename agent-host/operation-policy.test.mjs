import { test, expect } from 'bun:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer } from 'node:http';
import descriptors from './operation-descriptors.fixture.json';
import { createOperationBridge, rememberInitialCanvas } from './operation-bridge.mjs';
import { durableToolReplay } from './durable-session-owner.mjs';
import { newTurnAccumulator } from './canvas-turn.mjs';

test('canvas pages need fresh authorization and only successful reads advance field proofs', async () => {
  let revision = 7, denied = false;
  const server = createServer((req, res) => {
    req.resume();
    if (req.url === '/ops') return res.end(JSON.stringify({ code: 0, data: { ops: descriptors } }));
    if (denied) {
      res.writeHead(403);
      return res.end(JSON.stringify({ code: 403, reason: 'scope_denied' }));
    }
    const canvas = { revision, nodes: [{ id: 'a', title: `draft-${revision}` }] };
    const nodeFieldBaselines = { a: { title: `proof-${revision}` } };
    res.end(JSON.stringify({ code: 0, data: { result: { canvasId: 'canvas', canvas, nodeFieldBaselines } } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const bridge = createOperationBridge({ opsUrl: `http://127.0.0.1:${server.address().port}`, hostToken: 'test', turnBudgetContext: new AsyncLocalStorage() });
    await bridge.loadDescriptors();
    const turn = { ...newTurnAccumulator(), turnId: 'turn', canvasId: 'canvas', revisionBefore: 7 };
    const generation = { intentEpoch: 0, modelEpoch: 0 };
    const tools = bridge.buildTools('canvas', [], generation, turn, 'session');
    const get = tools.find(tool => tool.name === 'canvas_get');
    const page = { readView: { expectedRevision: 7, nodeId: 'a', fieldPath: '/title' } };
    await get.execute('first', {});
    expect(JSON.stringify(turn)).not.toContain('draft-7');
    revision++;
    expect(JSON.stringify(await get.execute('next', page))).toContain('draft-7');
    denied = true;
    await expect(get.execute('denied', page)).rejects.toThrow('scope_denied');
    denied = false;
    generation.intentEpoch++;
    await expect(get.execute('changed', page)).rejects.toThrow('canvas_read_revision_changed');
    await expect(get.execute('invalid', { readView: { nodeId: 'missing' } })).rejects.toThrow('canvas_read_node_missing');
    expect(turn.canvasBaselineRevisions.canvas).toBe(7);
    expect(turn.nodeFieldSnapshots.map(item => item.revision)).toEqual([7]);
    expect(turn.revisionAfter).toBe(0);
    generation.modelEpoch = generation.intentEpoch;
    const configure = tools.find(tool => tool.name === 'canvas_nodes_configure');
    await expect(configure.execute('unseen', { expectedRevision: 8, kind: 'video', nodeIds: ['a', 'b'], patch: { seconds: '6' } })).rejects.toThrow('revision_conflict');
    await get.execute('refresh', {});
    expect(turn.canvasBaselineRevisions.canvas).toBe(8);
  } finally { server.close(); }
});

test('a batch sends only the edited fields and blocks further writes to a conflicting field', async () => {
  const requests = [];
  const server = createServer(async (req, res) => {
    if (req.url === '/ops') return res.end(JSON.stringify({ code: 0, data: { ops: descriptors } }));
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const { params } = JSON.parse(raw);
    requests.push(params);
    if (params.updates?.length === 2) {
      res.writeHead(409);
      return res.end(JSON.stringify({ code: 409, reason: 'revision_conflict', details: { fields: ['node.patch:a:content'] } }));
    }
    const result = { canvasId: 'canvas', revision: params.expectedRevision + 1, updatedNodeIds: ['b'],
      writeBaselines: { 'node.patch:b:seconds': 'saved-duration', 'node.patch:a:content': 'user-edit' } };
    res.end(JSON.stringify({ code: 0, data: { result } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const bridge = createOperationBridge({ opsUrl: `http://127.0.0.1:${server.address().port}`, hostToken: 'test', turnBudgetContext: new AsyncLocalStorage() });
    await bridge.loadDescriptors();
    const turn = { ...newTurnAccumulator(), canvasId: 'canvas', revisionBefore: 7,
      nodeFieldSnapshots: [{ canvasId: 'canvas', revision: 7, complete: true, nodes: {
        a: { content: 'old-draft', title: 'unrelated', seconds: 'first-duration' }, b: { seconds: 'old-duration', title: 'other' },
      } }] };
    const tools = bridge.buildTools('canvas', [], {}, turn, 'session');
    const batch = tools.find(tool => tool.name === 'canvas_nodes_update');
    const single = tools.find(tool => tool.name === 'canvas_node_update');
    const updates = [{ nodeId: 'a', content: 'new' }, { nodeId: 'b', seconds: '8' }];
    await expect(batch.execute('batch', { expectedRevision: 7, updates })).rejects.toThrow('revision_conflict');
    expect(requests[0].writeBaselines).toEqual({ 'node.patch:a:content': 'old-draft', 'node.patch:b:seconds': 'old-duration' });
    await expect(batch.execute('again', { expectedRevision: 7, updates })).rejects.toThrow('停止');
    await expect(single.execute('single', { expectedRevision: 7, nodeId: 'a', patch: { content: 'new' } })).rejects.toThrow('停止');
    expect(requests).toHaveLength(1);
    await batch.execute('valid', { expectedRevision: 7, updates: [updates[1]] });
    await batch.execute('next', { expectedRevision: 7, updates: [{ nodeId: 'b', seconds: '9' }] });
    expect(requests[1].writeBaselines).toEqual({ 'node.patch:b:seconds': 'old-duration' });
    expect(requests[2]).toMatchObject({ expectedRevision: 8, writeBaselines: { 'node.patch:b:seconds': 'saved-duration' } });
    const configure = tools.find(tool => tool.name === 'canvas_nodes_configure');
    await configure.execute('together', { expectedRevision: 9, kind: 'video', nodeIds: ['a', 'b'], patch: { seconds: '6' } });
    expect(requests[3].writeBaselines).toEqual({ 'node.patch:a:seconds': 'first-duration', 'node.patch:b:seconds': 'saved-duration' });
    expect(requests).toHaveLength(4);
    const fresh = { ...newTurnAccumulator(), canvasId: 'canvas', revisionBefore: 12 };
    const proof = { 'node.patch:a:content': 'source', 'node.patch:b:content': 'target', 'node.identity:a': 'reference' };
    rememberInitialCanvas(fresh, { canvasId: 'canvas', canvas: { revision: 12 }, writeBaselines: proof,
      nodeFieldBaselines: { a: { content: 'source' }, b: { content: 'target' } } });
    const automatic = bridge.buildTools('canvas', [], {}, fresh, 'session');
    await automatic.find(tool => tool.name === 'canvas_nodes_create').execute('create', {
      nodes: [{ title: '副本', type: 'video', sourceNodeId: 'a', referenceNodeIds: ['a'] }], finishTurn: true,
    });
    expect(requests[4].writeBaselines).toEqual({ 'node.patch:a:content': 'source', 'node.identity:a': 'reference' });
    expect(requests[4]).not.toHaveProperty('finishTurn');
    await automatic.find(tool => tool.name === 'canvas_nodes_update').execute('copy', {
      expectedRevision: 12, updates: [{ nodeId: 'b', sourceNodeId: 'a' }], edit: { mode: 'append', text: '轻摆' },
    });
    expect(requests[5].writeBaselines).toEqual({ 'node.patch:a:content': 'source', 'node.patch:b:content': 'target' });
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('Go descriptors drive default Pi discovery, calls and durable replay', async () => {
 const writes = [];
 const server = createServer(async (req, res) => {
  res.setHeader('content-type', 'application/json');
  if (req.url === '/ops') {
   res.end(JSON.stringify({code:0, data:{ops:[...descriptors, {id:'unknown.write', readOnly:false}]}})); return;
  }
  let raw = ''; for await (const chunk of req) raw += chunk;
  writes.push(JSON.parse(raw));
  if (req.url === '/ops/canvas.node.delete') {
   res.writeHead(409);
   res.end(JSON.stringify({code:409,reason:'revision_conflict',msg:'目标已变化',details:{fields:['node:row-a']}}));
   return;
  }
  const imageNodeIds = req.url === '/ops/canvas.assets.import' ? ['second', 'first'] : undefined;
  res.end(JSON.stringify({code:0,data:{result:{canvasId:'canvas-a', revision:2, imageNodeIds, writeBaselines:{'node:row-a':'internal'}, created:[{id:'row-a',shotNumber:1}]}}}));
 });
 await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
 try {
  const bridge = createOperationBridge({opsUrl:`http://127.0.0.1:${server.address().port}`,hostToken:'test',turnBudgetContext:new AsyncLocalStorage()});
  await bridge.loadDescriptors();
  const build = mode => bridge.buildTools('canvas-a',[],{aborted:false,...(mode ? {permissionMode:mode}: {})},newTurnAccumulator(),'session');
  const tools = build();
  const search = tools.find(tool => tool.label === 'project.media.search');
  expect(search.prepareArguments({ pageSize: 50 })).toEqual({ pageSize: 20 });
  expect(search.prepareArguments({ page: 2, pageSize: 50 })).toEqual({ page: 2, pageSize: 50 });
  for (const id of ['canvas.script.rows.append','canvas.script.row.update','canvas.script.row.remove','canvas.storyboard_group.create','canvas.assets.import',
    'canvas.nodes.arrange','canvas.nodes.update','canvas.nodes.configure','canvas.edges.create','canvas.character.save','canvas.batch.rows.append']) {
   const tool = tools.find(tool => tool.label === id);
   expect(tool).toBeDefined(); expect(durableToolReplay(tool)).toBe('safe');
   expect(build('read-only').some(tool => tool.label === id)).toBe(false);
   expect(build('full-access').some(tool => tool.label === id)).toBe(true);
  }
  expect(tools.some(tool => tool.label === 'canvas.document.commit')).toBe(false);
  for (const mode of ['canvas','full-access']) {
   expect(build(mode).some(tool => tool.name === 'canvas_script_create')).toBe(false);
   expect(build(mode).find(tool => tool.name === 'canvas_node_create').parameters.properties.type.enum).not.toContain('script');
  }
  expect(build('read-only').some(tool => tool.label === 'canvas.generation.propose')).toBe(false);
  expect(build('full-access').some(tool => tool.label === 'conversation.message.attach')).toBe(false);
  expect(tools.some(tool => tool.label === 'unknown.write')).toBe(false);
  expect(build('full-access').some(tool => tool.label === 'unknown.write')).toBe(false);
  expect(durableToolReplay({label:'canvas.script.rows.append'})).toBe('unsafe');
  const append = tools.find(tool => tool.label === 'canvas.script.rows.append');
  await append.execute('call-1',{nodeId:'script',expectedRevision:1,rows:[{durationSeconds:6}]});
  expect(writes[0].params.canvasId).toBe('canvas-a');
  expect(writes[0].opId).toBeTruthy();
  await expect(append.execute('call-2',{canvasId:'other',nodeId:'script',expectedRevision:1,rows:[{}]})).rejects.toThrow('scope_denied');
  expect(writes).toHaveLength(1);
  const group = tools.find(tool => tool.name === 'canvas_storyboard_group_create');
  const images = Array.from({length:7}, (_, i) => ({assetId:`asset-${i}`, resourceId:`res-${i}`}));
  await group.execute('call-3', {expectedRevision:2, title:'分镜', images});
  expect(writes[1].params).toEqual({canvasId:'canvas-a', expectedRevision:2, title:'分镜', images});
  const turn = {...newTurnAccumulator(), revisionBefore:42};
  const generation = { attachments: [5,6,7,1,2,3,4].map(i => ({...images[i-1],name:`分镜${i}.png`,kind:'image'})) };
  generation.attachments.push({assetId:'text',resourceId:'doc',kind:'file',name:'分镜.txt'});
  const current = bridge.buildTools('canvas-a',[],generation,turn,'session');
  const batch = current.find(tool => tool.name === 'canvas_assets_import');
  expect(batch.parameters.required).toEqual([]);
  const output = await batch.execute('import',{});
  expect(writes[2].params).toEqual({canvasId:'canvas-a',expectedRevision:42,items:[...images,{assetId:'text',resourceId:'doc'}]});
  expect(output.content[0].text).not.toContain('writeBaselines');
  expect(turn.canvasWriteBaselines['canvas-a']['node:row-a']).toBe('internal');
  turn.canvasBaselineRevisions['canvas-a'] = 44;
  await current.find(tool => tool.name === 'canvas_storyboard_group_create').execute('group',{expectedRevision:41});
  expect(writes[3].params).toEqual({canvasId:'canvas-a',expectedRevision:44,images});
  generation.attachments = [];
  await batch.execute('import',{});
  expect(writes[4]).toEqual(writes[2]);
  const docs = current.find(tool => tool.name === 'canvas_documents_create');
  const documents = ['\n00:00 进站\n小林：早。\n转场：淡出', '## 第二场\n\n| 场景 | 备注 |'];
  await docs.execute('documents', docs.prepareArguments({documents}));
  expect(writes[5].params.nodes).toEqual([
   {type:'markdown',title:'00:00 进站',prompt:documents[0]},
   {type:'markdown',title:'第二场',prompt:documents[1]},
  ]);
  expect(() => docs.prepareArguments({documents:['   ']})).toThrow('正文为空');
  expect(writes).toHaveLength(6);
  turn.canvasWriteBaselines['canvas-a']['node:unrelated'] = 'other';
  const remove = current.find(tool => tool.name === 'canvas_node_delete');
  await expect(remove.execute('remove',{expectedRevision:2,nodeId:'row-a'})).rejects.toThrow('revision_conflict');
  expect(writes[6].params.writeBaselines).toEqual({'node:row-a':'internal'});
  await expect(remove.execute('remove-again',{expectedRevision:3,nodeId:'row-a'})).rejects.toThrow('停止');
  expect(writes).toHaveLength(7);
 } finally { await new Promise(resolve => server.close(resolve)); }
});
