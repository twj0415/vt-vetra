import { describe, expect, test } from 'bun:test';
import { canvasDraftContext, canvasReadView } from './canvas-read-view.mjs';

const fixture = (count = 23) => ({ result: { canvasId: 'canvas', canvas: {
  nodes: Array.from({ length: count }, (_, i) => ({ id: `node-${i}`, type: 'video', title: `shot-${i}`, metadata: {
    prompt: `real prompt ${i}`, model: 'real-model', seconds: '5', assetId: `asset-${i}`,
    storageKey: `resource:resource-${i}`, taskId: `task-${i}`,
    taskFailureDiagnostics: { repeated: 'diagnostic'.repeat(10000) },
  } })), connections: [{ id: 'edge', source: 'node-0', target: 'node-22' }], revision: 399,
} } });

describe('bounded authenticated canvas read view', () => {
  test('batch text ranges, selected node summaries and linked edges use the same bounded reader', () => {
    const board = fixture(11);
    const nodeIds = board.result.canvas.nodes.map(n => n.id);
    const request = { nodeIds, fieldPath: '/metadata/prompt', textOffset: 0, textLength: 8000, expectedRevision: 399 };
    const batch = canvasReadView(board, request).result;
    expect(batch.values).toHaveLength(11);
    expect(batch.values[10].value).toBe('real prompt 10');
    const first = canvasReadView(board, { ...request, textLength: 4 }).result.values[0];
    expect(first.value).toBe('real');
    expect(canvasReadView(board, first.readView).result.value).toBe(' pro');
    expect(canvasReadView(board, { nodeIds }).result.values.map(item => item.nodeId)).toEqual(nodeIds);
    expect(canvasReadView(board, { nodeIds, textLength: 8000 }).result.values[0].value.title).toBe('shot-0');
    board.result.canvas.nodes[0].metadata.content = '正文';
    expect(() => canvasReadView(board, { nodeId: 'node-0', fieldPath: '/text' })).toThrow('/metadata/content');
    board.result.canvas.connections = [{ fromNodeId: 'node-2', toNodeId: 'node-1' }, { fromNodeId: 'node-1', toNodeId: 'node-0' }];
    expect(canvasReadView(board, { section: 'connections', nodeIds: ['node-0'] }).result.canvas.connections).toEqual(board.result.canvas.connections.slice(1));
    expect(canvasReadView(board, { nodeId: 'node-0', fieldPath: '/metadata', textLength: 8000 }).result.readView.type).toBe('objectEntries');
  });
  test('a spatial command gets all 56 IDs and positions without adding historical prompts to the snapshot', () => {
    const board = fixture(56);
    board.result.canvas.nodes[55].position = { x: 700, y: 120 };
    const input = '把左边的提示词复制到右边微动版';
    const view = canvasDraftContext(board, [], input);
    expect(view.layout.rows).toHaveLength(56);
    expect(view.layout.rows.at(-1)).toEqual(['node-55', 'video', 'shot-55', 700, 120, undefined, false]);
    expect(JSON.stringify(view)).not.toContain('real prompt');
    expect(canvasDraftContext(board, [], '解释一下视频参数')).not.toHaveProperty('layout');
    expect(canvasDraftContext(fixture(100), [], input)).not.toHaveProperty('layout');
  });
  test('batch reads keep ID order, revision, empty drafts and long-field cursors', () => {
    const board = fixture(11);
    const nodeIds = board.result.canvas.nodes.map(node => node.id).reverse();
    const request = { nodeIds, fieldPath: '/metadata/composerContent', expectedRevision: 399 };
    board.result.canvas.nodes[0].metadata.composerContent = '';
    const result = canvasReadView(board, request).result;
    expect(result.values.map(item => item.nodeId)).toEqual(nodeIds);
    expect(result.values[0].value).toBe('real prompt 10');
    expect(result.values.at(-1).value).toBe('');
    board.result.canvas.nodes[10].metadata.composerContent = '词'.repeat(10000);
    const partial = canvasReadView(board, request).result;
    expect(partial.readView.complete).toBe(false);
    expect(canvasReadView(board, partial.values[0].readView).result.readView.nextTextOffset).toBe(8000);
    expect(() => canvasReadView(board, { ...request, expectedRevision: 400 })).toThrow('canvas_read_revision_changed');
    expect(() => canvasReadView(board, { ...request, nodeIds: ['node-0', 'node-0'] })).toThrow('invalid_canvas_read_view');
  });
  test('media draft reads match the editor, including paging and explicitly cleared drafts', () => {
    const board = fixture(1);
    const node = board.result.canvas.nodes[0];
    const request = { nodeId: node.id, fieldPath: '/metadata/composerContent', textLength: 4, expectedRevision: 399 };
    for (const type of ['image', 'video', 'audio']) {
      node.type = type;
      expect(canvasReadView(board, request).result).toMatchObject({ value: 'real', readView: { complete: false, nextTextOffset: 4 } });
      expect(canvasReadView(board, { ...request, textOffset: 4 }).result.value).toBe(' pro');
      expect(node.metadata).not.toHaveProperty('composerContent');
    }
    node.metadata.composerContent = '';
    expect(canvasReadView(board, request).result.value).toBe('');
    node.metadata.composerContent = '新草稿';
    expect(canvasReadView(board, request).result.value).toBe('新草稿');
    delete node.metadata;
    expect(canvasReadView(board, request).result.value).toBe('');
    node.type = 'markdown';
    expect(() => canvasReadView(board, request)).toThrow('canvas_read_field_missing');
  });

  test('an absent node error is an empty result, while unknown fields and nodes still fail', () => {
    const board = fixture(1);
    const request = { nodeId: 'node-0', fieldPath: '/metadata/errorDetails', textLength: 100 };
    expect(canvasReadView(board, request).result).toMatchObject({ value: null, revision: 399, readView: { complete: true } });
    board.result.canvas.nodes[0].metadata.errorDetails = '生成失败';
    expect(canvasReadView(board, request).result.value).toBe('生成失败');
    expect(() => canvasReadView(board, { ...request, fieldPath: '/metadata/typo' })).toThrow('canvas_read_field_missing');
    expect(() => canvasReadView(board, { ...request, nodeId: 'missing' })).toThrow('canvas_read_node_missing');
  });
  test('layout pages contain only geometry and membership, with revision checks across pages', () => {
    const board = fixture(100);
    Object.assign(board.result.canvas.nodes[0], { parentId: 'group', position: { x: 20, y: 40 }, width: 140, height: 80 });
    const first = canvasReadView(board, { section: 'layout' }).result;
    expect(first.canvas.nodes[0]).toEqual({ id: 'node-0', type: 'video', title: 'shot-0', parentId: 'group', position: { x: 20, y: 40 }, width: 140, height: 80 });
    expect(first.readView).toMatchObject({ complete: false, nextOffset: 50, total: 100 });
    const request = { section: 'layout', offset: first.readView.nextOffset, expectedRevision: first.canvas.revision };
    expect(canvasReadView(board, request).result.readView.complete).toBe(true);
    board.result.canvas.revision++;
    expect(() => canvasReadView(board, request)).toThrow('canvas_read_revision_changed');
  });
  test('assistant draft uses the edited text and then the restored text at its new revision', () => {
    const snapshot = (revision, content) => ({ result: { canvasId: 'canvas', canvas: { revision,
      nodes: [{ id: 'script', type: 'text', metadata: { content } }],
    } } });
    expect(canvasDraftContext(snapshot(400, '林川推开门。'), ['script'])).toMatchObject({
      revision: 400, drafts: [{ id: 'script', text: '林川推开门。' }],
    });
    expect(canvasDraftContext(snapshot(401, '沈舟推开门。'), ['script'])).toMatchObject({
      revision: 401, drafts: [{ id: 'script', text: '沈舟推开门。' }],
    });
  });

  test('one oversized record stays discoverable and every original small field can be read', () => {
    const data = fixture(2);
    data.result.canvas.nodes[0].metadata = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`field-${i}`, 'x'.repeat(1900)]));
    const original = JSON.stringify(data);
    const first = canvasReadView(data);
    expect(first.result.canvas.revision).toBe(399);
    expect(first.result.canvas.nodeIndex.map(n => n.id)).toEqual(['node-0', 'node-1']);
    expect(first.result.canvas.nodes[0].id).toBe('node-0');
    expect(first.result.canvas.nodes[0].complete).toBe(false);
    expect(first.result.canvas.nodes[0].readView).toEqual({ nodeId: 'node-0', fieldPath: '', expectedRevision: 399 });
    expect(first.result.readView.complete).toBe(false);
    const array = canvasReadView(data, { section: 'canvas', fieldPath: '/nodes', expectedRevision: 399 });
    expect(array.result.value[0].key).toBe(0);
    expect(array.result.value[0].value.id).toBe('node-0');
    expect(array.result.value[0].value.complete).toBe(false);
    const node = canvasReadView(data, first.result.canvas.nodes[0].readView);
    expect(node.result.value.find(entry => entry.key === 'metadata').value.complete).toBe(false);
    expect(node.result.readView.complete).toBe(false);
    for (let i = 0; i < 20; i++) {
      const field = canvasReadView(data, { nodeId: 'node-0', fieldPath: `/metadata/field-${i}`, expectedRevision: 399 });
      expect(field.result.value).toBe('x'.repeat(1900));
      expect(field.result.readView.complete).toBe(true);
    }
    const metadata = canvasReadView(data, { nodeId: 'node-0', fieldPath: '/metadata', expectedRevision: 399 });
    expect(metadata.result.readView.nextOffset).toBeGreaterThan(0);
    expect(metadata.result.readView.complete).toBe(false);
    expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThan(40000);
    expect(Buffer.byteLength(JSON.stringify(array))).toBeLessThan(40000);
    expect(JSON.stringify(data)).toBe(original);
  });
  test('all 23 real IDs, configuration, references and trailing revision survive noisy metadata', () => {
    const input = fixture(), original = JSON.stringify(input), result = canvasReadView(input);
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(40000);
    expect(result.result.canvas.revision).toBe(399);
    expect(result.result.canvas.nodes.map(n => n.id)).toEqual(input.result.canvas.nodes.map(n => n.id));
    expect(result.result.canvas.nodeIndex.map(n => n.id)).toEqual(input.result.canvas.nodes.map(n => n.id));
    expect(result.result.canvas.nodes[22].metadata.prompt).toBe('real prompt 22');
    expect(result.result.canvas.nodes[22].metadata.storageKey).toBe('resource:resource-22');
    expect(result.result.canvas.nodes[22].metadata.taskId).toBe('task-22');
    expect(result.result.readView.recordsComplete).toBe(true);
    expect(result.result.readView.complete).toBe(false);
    expect(result.result.canvas.nodes[22].metadata.taskFailureDiagnostics.complete).toBe(false);
    expect(JSON.stringify(input)).toBe(original);
  });
  test('large canvas is explicitly paged; node and long original field remain addressable', () => {
    const data = fixture(1000); data.result.canvas.nodes[999].metadata.prompt = '真实原文'.repeat(40000);
    const first = canvasReadView(data);
    expect(first.result.readView.complete).toBe(false);
    expect(first.result.readView.nextOffset).toBeGreaterThan(0);
    expect(first.result.readView.nodeIndexPage.recordsComplete).toBe(false);
    const last = canvasReadView(data, { offset: 999, expectedRevision: 399 });
    expect(last.result.canvas.nodes[0].id).toBe('node-999');
    const field = canvasReadView(data, { nodeId: 'node-999', fieldPath: '/metadata/prompt', textOffset: 6000, expectedRevision: 399 });
    expect(field.result.value).toBe(data.result.canvas.nodes[999].metadata.prompt.slice(6000, field.result.readView.nextTextOffset));
    expect(field.result.readView.complete).toBe(false);
    expect(Buffer.byteLength(JSON.stringify(field))).toBeLessThan(40000);
    expect(() => canvasReadView(data, { expectedRevision: 398 })).toThrow('canvas_read_revision_changed');
    expect(() => canvasReadView(data, { nodeId: 'foreign' })).toThrow('canvas_read_node_missing');
    expect(() => canvasReadView(data, { nodeId: 'node-999', fieldPath: '/__proto__/constructor' })).toThrow('canvas_read_field_missing');
    expect(() => canvasReadView(data, { offset: -1 })).toThrow('invalid_canvas_read_view');
    expect(() => canvasReadView(data, { limit: 999 })).toThrow('invalid_canvas_read_view');
    const object = canvasReadView(data, { nodeId: 'node-999', fieldPath: '/metadata', limit: 2 });
    expect(object.result.readView.type).toBe('objectEntries');
    expect(object.result.readView.nextOffset).toBe(2);
  });
});
