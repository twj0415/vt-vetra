import { expect, test } from 'bun:test';
import { attachmentContent } from './attachment-content.mjs';

const image = { type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' };
const attachment = { kind: 'image', assetId: 'asset', resourceId: 'resource' };
const body = { canvasId: '', scope: { kind: 'creation', id: 'chat' }, message: '图片里有什么', attachments: [attachment] };
const metadata = content => content.filter(part => part.type === 'text').flatMap(part => {
  try { const value = JSON.parse(part.text); return value.inspectParams ? [value] : []; } catch { return []; }
});

test('already read original images reach the model once with usable crop parameters', async () => {
  const calls = [];
  const content = await attachmentContent(body, 'turn', async (...args) => {
    calls.push(args);
    return { result: { content: [image], source: { assetId: 'asset', resourceId: 'resource', version: 'version' }, image: { view: 'original', width: 537, height: 1092 } } };
  });
  expect(calls).toEqual([['POST', '/ops/media.overview', { params: { canvasId: '', assetId: 'asset', resourceId: 'resource' } }, undefined, 'turn']]);
  expect(content.filter(part => part.type === 'image')).toEqual([image]);
  expect(metadata(content)[0].inspectParams).toEqual({ canvasId: '', assetId: 'asset', resourceId: 'resource', expectedVersion: 'version', mode: 'frames', startMs: 0, endMs: 0 });
  expect(content[1].text).toContain('可以直接分析，无需再次调用 media.inspect');
});

test('canvas reuses pixels across distinct targets, retaining same-name images with different identities', async () => {
  const actions = [], requests = [];
  const attachments = ['first', 'second', 'third'].map((nodeId, index) => ({ nodeId, name: 'same.jpg', kind: 'image', resourceId: index === 2 ? 'other' : 'shared' }));
  const content = await attachmentContent({ canvasId: 'c', scope: { kind: 'canvas' }, attachments }, 'turn', async (method, route, { params }) => {
    requests.push(params.nodeId);
    return { result: { content: [image], source: { version: 'v' } } };
  }, actions);
  expect(requests).toEqual(['first', 'third']);
  expect(content.filter(part => part.type === 'image')).toHaveLength(2);
  expect(content.some(part => part.text?.includes('"nodeId":"second"'))).toBe(true);
  expect(actions).toHaveLength(2);
});

test('creation keeps repeated image references with separate purposes in input order', async () => {
  const attachments = [{ ...attachment, purpose: 'style' }, { ...attachment, purpose: 'subject' }];
  const actions = [];
  const content = await attachmentContent({ ...body, attachments }, 'turn', async () => ({
    result: { content: [image], source: { version: 'v' } },
  }), actions);
  expect(content.filter(part => part.type === 'image')).toEqual([image, image]);
  expect(actions).toHaveLength(2);
});

test('canvas image prefetch bounds concurrency, preserves input order and retries an unreadable resource', async () => {
  let active = 0, peak = 0;
  const ids = ['one', 'two', 'three', 'four', 'five', 'one', 'two'];
  const attachments = ids.map((resourceId, i) => ({ nodeId: String(i), kind: 'image', resourceId }));
  const content = await attachmentContent({ canvasId: 'c', scope: { kind: 'canvas' }, attachments }, 'turn', async (_method, _route, { params }) => {
    peak = Math.max(peak, ++active);
    await Bun.sleep(params.nodeId === '0' ? 10 : 1);
    active--;
    if (params.nodeId === '0') throw new Error('missing');
    return { result: { content: [image], source: { version: 'v' } } };
  });
  expect(peak).toBe(4);
  expect(metadata(content).map(item => item.inspectParams.nodeId)).toEqual(['1', '2', '3', '4', '5']);
});

test('metadata without pixels still requires an authorized read with the overview version', async () => {
  const calls = [];
  const content = await attachmentContent({ ...body, attachments: [{ kind: 'image', resourceId: 'generated' }] }, 'turn', async (method, route, request, signal, turnId) => {
    calls.push({ route, params: request.params, turnId });
    return route.endsWith('overview')
      ? { result: { image: { view: 'preview' }, source: { resourceId: 'generated', version: 'generated-version' } } }
      : { result: { content: [image], source: { resourceId: 'generated', version: 'generated-version' }, image: { view: 'original' } } };
  });
  expect(calls).toEqual([
    { route: '/ops/media.overview', params: { canvasId: '', conversationId: 'chat', resourceId: 'generated' }, turnId: 'turn' },
    { route: '/ops/media.inspect', params: { canvasId: '', conversationId: 'chat', resourceId: 'generated', expectedVersion: 'generated-version', mode: 'frames' }, turnId: 'turn' },
  ]);
  expect(metadata(content)[0].inspectParams).toEqual({ ...calls[1].params, startMs: 0, endMs: 0 });
  expect(content.filter(part => part.type === 'image')).toEqual([image]);
});

test('multiple images retain their own version and target instead of mixing references', async () => {
  const content = await attachmentContent({ ...body, attachments: [attachment, { kind: 'image', nodeId: 'node', resourceId: 'other' }], canvasId: 'canvas' }, 'turn', async (method, route, { params }) => ({ result: {
    content: [image], source: { resourceId: params.resourceId, version: `${params.resourceId}-version` },
  } }));
  expect(metadata(content).map(item => item.inspectParams)).toEqual([
    { canvasId: 'canvas', assetId: 'asset', resourceId: 'resource', expectedVersion: 'resource-version', mode: 'frames', startMs: 0, endMs: 0 },
    { canvasId: 'canvas', nodeId: 'node', resourceId: 'other', expectedVersion: 'other-version', mode: 'frames', startMs: 0, endMs: 0 },
  ]);
});

test('failed reads and missing pixels cannot be presented as successfully viewed images', async () => {
  const cases = [
    async () => { throw Object.assign(new Error('素材不可访问'), { reason: 'media_not_referenced' }); },
    async () => ({ result: { source: { version: 'version' }, content: [] } }),
    async () => ({ result: { content: [image] } }),
  ];
  for (const request of cases) {
    const actions = [];
    const content = await attachmentContent(body, 'turn', request, actions);
    expect(actions.map(action => action.state)).toEqual(['failed']);
    expect(content.some(part => part.type === 'image')).toBe(false);
    expect(content.at(-1).text).toContain('未能读取');
  }
  const outage = Object.assign(new Error('down'), { reason: 'ops_timeout' });
  await expect(attachmentContent(body, 'turn', async () => { throw outage; })).rejects.toBe(outage);
});

test('audio and video keep the inspection requirement and version discovery instructions', async () => {
  for (const kind of ['audio', 'video']) {
    const content = await attachmentContent({ ...body, attachments: [{ ...attachment, kind }] }, 'turn', async () => { throw new Error('unexpected eager read'); });
    expect(content[1].text).toContain('使用 media.inspect');
    expect(content[1].text).toContain('没有版本时先调用 media.overview');
    expect(content[1].text).not.toContain('无需再次调用');
  }
});

test('document references retain the shared text budget after attachment preparation moves', async () => {
  let reads = 0;
  const content = await attachmentContent({ ...body, attachments: [1, 2, 3].map(n => ({ kind: 'file', assetId: `file-${n}`, name: `file-${n}` })) }, 'turn', async (method, route, request, signal, turnId) => {
    expect(route).toBe('/ops/document.read');
    expect(turnId).toBe('turn');
    reads++;
    return { result: { text: 'x'.repeat(40000) } };
  });
  const expanded = content.slice(1, 3).map(part => JSON.parse(part.text.slice(part.text.indexOf('{'))));
  expect(reads).toBe(2);
  expect(expanded.map(item => item.text.length)).toEqual([40000, 25536]);
  expect(expanded[1].truncated).toBe(true);
  expect(content.at(-1).text).toContain('未自动展开');
});
