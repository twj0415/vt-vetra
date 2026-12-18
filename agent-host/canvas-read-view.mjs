// Model-facing reads only. The Go canvas and write/CAS payloads stay intact.
const MAX_BYTES = 40000;
const MAX_ITEMS = 50;
const MAX_TEXT = 8000;
const pointer = parts => parts.length ? '/' + parts.map(p => String(p).replace(/~/g, '~0').replace(/\//g, '~1')).join('/') : '';
const bytes = value => Buffer.byteLength(JSON.stringify(value), 'utf8');
const noisy = new Set(['taskFailureDiagnostics', 'generationFailureDiagnostics']);

export function canvasDraftContext(data, selectedNodeIds = [], instruction = '') {
  const canvas = data?.result?.canvas;
  if (!Number.isSafeInteger(canvas?.revision)) throw Error('canvas_read_revision_missing');
  const nodes = Array.isArray(canvas.nodes) ? canvas.nodes : [];
  const selected = new Set(selectedNodeIds);
  const relevant = nodes.filter(node => selected.has(node.id) || ['text', 'markdown', 'storyboard', 'script'].includes(node.type));
  relevant.sort((a, b) => Number(selected.has(b.id)) - Number(selected.has(a.id)));
  const excerpt = (value, limit) => typeof value === 'string' ? value.slice(0, limit) : undefined;
  const drafts = [];
  let remaining = 6000;
  for (const node of relevant) {
    const storyboard = node.metadata?.storyboard;
    const body = ['text', 'markdown'].includes(node.type) ? node.metadata?.content ?? node.content : undefined;
    const draft = {
      id: node.id, type: node.type, title: excerpt(node.title, 120),
      text: excerpt(body, 1000), textPartial: typeof body === 'string' && body.length > 1000 || undefined,
      ...(typeof body === 'string' ? { fieldPath: node.metadata?.content == null ? '/content' : '/metadata/content' } : {}),
      ...(Array.isArray(storyboard?.rows) ? {
        rows: storyboard.rows.slice(0, 5).map(row => ({
          id: row.id, shot: row.shotNumber, dialogue: excerpt(row.dialogue, 240), plot: excerpt(row.plotDescription, 180),
        })),
        rowCount: storyboard.rows.length,
      } : {}),
    };
    remaining -= bytes(draft) + 1;
    if (remaining < 0) break;
    drafts.push(draft);
  }
  const context = { canvasId: data.result.canvasId ?? canvas.id, revision: canvas.revision, drafts, omittedDrafts: relevant.length - drafts.length };
  // Use the already-authorized snapshot for spatial edits. A partial index can
  // misidentify a pair, so leave large canvases to the paginated layout tool.
  if (nodes.length && nodes.length <= 96 && /左右|[左右上下](?:侧|边|面|方|列|排)|对应|逐个|每个节点|全部节点|所有.{0,6}节点|批量/u.test(instruction)) {
    const layout = {
      fields: ['id', 'type', 'titleExcerpt', 'x', 'y', 'parentId', 'locked'],
      rows: nodes.map(node => [node.id, node.type, excerpt(node.title, 48), node.position?.x, node.position?.y, node.parentId, node.metadata?.locked === true]),
    };
    if (bytes(layout) <= 12000) context.layout = layout;
  }
  return context;
}

function readPage(request, values, budget, transform, offset, overflow) {
  const limit = request.limit ?? MAX_ITEMS;
  const items = [];
  let pageBytes = 2; // JSON array brackets
  const end = Math.min(values.length, offset + limit);
  for (let i = offset; i < end; i++) {
    let item = transform(values[i], i);
    let itemBytes = bytes([item]);
    if (itemBytes > budget && overflow) {
      item = overflow(values[i], i);
      itemBytes = bytes([item]);
    }
    const addedBytes = itemBytes - 2 + (items.length ? 1 : 0);
    if (pageBytes + addedBytes > budget) break;
    items.push(item);
    pageBytes += addedBytes;
  }
  if (offset < values.length && !items.length) throw Error('canvas_read_field_too_large: 请按 nodeId/fieldPath 定位字段');
  const nextOffset = offset + items.length;
  return { items, page: { offset, returned: items.length, total: values.length, recordsComplete: nextOffset >= values.length,
    ...(nextOffset < values.length ? { nextOffset } : {}) } };
}

export const CANVAS_READ_VIEW_SCHEMA = {
  type: 'object', additionalProperties: false,
  description: '只读分页。默认返回节点与连线紧凑视图；complete=false 的字段通过 nodeId + fieldPath 读取原文。每页核对 revision，后续页带 expectedRevision；不改变业务画布。',
  properties: {
    section: { type: 'string', enum: ['nodes', 'connections', 'canvas', 'layout'], description: 'layout 仅返回节点名称、类型、分组归属、位置和尺寸，适合批量排版和查找组内成员。' },
    nodeId: { type: 'string', description: '按真实节点 ID 定位；可搭配 fieldPath 读取完整字段' },
    nodeIds: { type: 'array', minItems: 1, maxItems: 32, uniqueItems: true, items: { type: 'string', minLength: 1 }, description: '按顺序批量读同一字段，例如 /metadata/composerContent。省略 fieldPath 时读取节点摘要。长字段沿每项的 readView 续读。' },
    fieldPath: { type: 'string', description: '相对节点或 section=canvas 的 JSON Pointer。正文 /metadata/content，媒体编辑稿 /metadata/composerContent，原提示词 /metadata/prompt。/metadata 是对象，用 offset 和 limit 分页。' },
    offset: { type: 'integer', minimum: 0, description: '数组或对象字段分页起点' },
    limit: { type: 'integer', minimum: 1, maximum: MAX_ITEMS, description: '仅用于记录条数，最多 50 条。读取正文时省略。' },
    textLength: { type: 'integer', minimum: 1, maximum: MAX_TEXT, description: '原文字符数，默认 8000。首次读取正文只需 nodeId 和 fieldPath。' },
    textOffset: { type: 'integer', minimum: 0, description: '长字符串原文字符起点，沿 nextTextOffset 续读' },
    expectedRevision: { type: 'integer', minimum: 0 },
  },
};

// SDK validates after prepareArguments. Repair an unambiguous legacy character
// count before it can be rejected as an oversized record page.
export function prepareCanvasRead(args) {
  const view = args?.readView;
  if (!view?.fieldPath || view.textOffset === undefined || view.textLength !== undefined ||
      !Number.isSafeInteger(view.limit) || view.limit <= MAX_ITEMS || view.limit > MAX_TEXT) return args;
  const { limit, ...rest } = view;
  return { ...args, readView: { ...rest, textLength: limit } };
}

export function canvasReadView(data, request = {}) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw Error('invalid_canvas_read_view');
  if (Object.keys(request).some(key => !Object.hasOwn(CANVAS_READ_VIEW_SCHEMA.properties, key))) throw Error('invalid_canvas_read_view');
  for (const key of ['offset', 'textOffset', 'expectedRevision', 'limit']) {
    if (request[key] !== undefined && (!Number.isSafeInteger(request[key]) || request[key] < (key === 'limit' ? 1 : 0))) throw Error('invalid_canvas_read_view');
  }
  if (request.limit > MAX_ITEMS || (request.section !== undefined && !CANVAS_READ_VIEW_SCHEMA.properties.section.enum.includes(request.section))) throw Error('invalid_canvas_read_view');
  if (request.textLength !== undefined && (!Number.isSafeInteger(request.textLength) || request.textLength < 1 || request.textLength > MAX_TEXT)) throw Error('invalid_canvas_read_view');
  if (!request.fieldPath && (request.textOffset || (request.textLength && !request.nodeId && !request.nodeIds))) throw Error('invalid_canvas_read_view');
  if (request.nodeId !== undefined && typeof request.nodeId !== 'string' || request.fieldPath !== undefined && typeof request.fieldPath !== 'string') throw Error('invalid_canvas_read_view');
  const doc = data?.result?.canvas;
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw Error('invalid_canvas_read_result');
  const revision = doc.revision;
  if (!Number.isSafeInteger(revision) || revision < 0) throw Error('canvas_read_revision_missing');
  if (request.expectedRevision !== undefined && revision !== request.expectedRevision) throw Error('canvas_read_revision_changed: 画布已变化，请重新读取第一页');
  const nodes = Array.isArray(doc.nodes) ? doc.nodes : [];
  const base = { canvasId: data.result.canvasId, revision };
  let partialFields = 0;
  const rootRead = request.nodeId ? { nodeId: request.nodeId } : { section: 'canvas' };
  function shortened(value, parts) {
    partialFields++;
    return { complete: false, type: Array.isArray(value) ? 'array' : typeof value,
      ...(value && typeof value === 'object' && typeof value.id === 'string' ? { id: value.id } : {}),
      ...(typeof value === 'string' ? { characters: value.length, preview: value.slice(0, 160) } : {}),
      readView: { ...rootRead, fieldPath: pointer(parts), expectedRevision: revision } };
  }
  function compact(value, parts = [], depth = 0) {
    if (typeof value === 'string') return Buffer.byteLength(value, 'utf8') > 2000 ? shortened(value, parts) : value;
    if (!value || typeof value !== 'object') return value;
    if (depth > 5 || noisy.has(parts.at(-1)) || Object.keys(value).length > MAX_ITEMS) return shortened(value, parts);
    if (Array.isArray(value)) return value.map((v, i) => compact(v, [...parts, i], depth + 1));
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, compact(v, [...parts, k], depth + 1)]));
  }
  const page = (values, budget, transform, offset = request.offset ?? 0, overflow) =>
    readPage(request, values, budget, transform, offset, overflow);
  let output;
  const ids = request.nodeIds;
  if (ids !== undefined) {
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 32 || new Set(ids).size !== ids.length ||
        ids.some(id => typeof id !== 'string' || !id.trim()) || request.nodeId !== undefined ||
        (request.section && !['nodes', 'connections'].includes(request.section)) ||
        (request.section === 'connections' && request.fieldPath !== undefined)) {
      throw Error('invalid_canvas_read_view');
    }
  }
  if (ids && request.section !== 'connections') {
    const singleView = nodeId => ({ nodeId, fieldPath: request.fieldPath, expectedRevision: revision,
      textOffset: request.textOffset, textLength: request.textLength });
    const result = page(ids, 30000, nodeId => {
      const view = singleView(nodeId);
      const { value, readView } = canvasReadView(data, view).result;
      if (readView.complete) return { nodeId, value };
      if (!request.fieldPath) return { nodeId, value, complete: false, readView: view };
      if (request.textLength && readView.nextTextOffset !== undefined) {
        return { nodeId, value, complete: false, readView: { ...view, textOffset: readView.nextTextOffset } };
      }
      return { nodeId, complete: false, readView: view };
    }, request.offset ?? 0, nodeId => ({ nodeId, complete: false, readView: singleView(nodeId) }));
    const complete = result.page.recordsComplete && result.items.every(item => item.complete !== false);
    output = { ...base, values: result.items, readView: { fieldPath: request.fieldPath, ...result.page, complete } };
  } else if (request.section === 'layout') {
    if (request.nodeId || request.fieldPath !== undefined || request.textOffset !== undefined) throw Error('invalid_canvas_read_view');
    const result = page(nodes, 30000, node => ({
      id: node.id, type: node.type, title: typeof node.title === 'string' ? node.title.slice(0, 120) : undefined,
      parentId: node.parentId, position: { x: node.position?.x, y: node.position?.y }, width: node.width, height: node.height,
      locked: node.metadata?.locked === true || undefined, collapsed: node.metadata?.frame?.collapsed === true || undefined,
      workflowKind: typeof node.metadata?.workflowKind === 'string' ? node.metadata.workflowKind.slice(0, 64) : undefined,
    }));
    output = { canvasId: base.canvasId, canvas: { revision, nodes: result.items },
      readView: { section: 'layout', ...result.page, complete: result.page.recordsComplete } };
  } else if (request.nodeId || request.fieldPath !== undefined || request.section === 'canvas') {
    let selected = request.nodeId ? nodes.find(node => node?.id === request.nodeId) : doc;
    if (!selected) throw Error('canvas_read_node_missing');
    if (request.fieldPath && !request.fieldPath.startsWith('/')) throw Error('invalid_canvas_field_path');
    const optionalError = request.nodeId && request.fieldPath === '/metadata/errorDetails';
    const fallbackDraft = request.nodeId && request.fieldPath === '/metadata/composerContent' &&
      ['image', 'video', 'audio'].includes(selected.type) && selected.metadata?.composerContent == null;
    const parts = (request.fieldPath ?? '').split('/').slice(1).map(p => p.replace(/~1/g, '/').replace(/~0/g, '~'));
    if (fallbackDraft) {
      // Match the editor without mutating the canvas or restoring an explicitly cleared draft.
      selected = selected.metadata?.prompt ?? '';
    } else {
      for (const part of parts) {
        if (optionalError && !Object.hasOwn(selected ?? {}, part)) {
          selected = null;
          break;
        }
        if (!selected || typeof selected !== 'object' || !Object.hasOwn(selected, part)) {
          const hint = request.nodeId && ['/text', '/content'].includes(request.fieldPath) && typeof selected?.metadata?.content === 'string'
            ? ': 正文请读取 /metadata/content' : '';
          throw Error(`canvas_read_field_missing${hint}`);
        }
        selected = selected[part];
      }
    }
    let value, pagination;
    if (optionalError && selected == null) {
      value = null;
      pagination = { recordsComplete: true, note: '节点暂无错误详情' };
    } else if (typeof selected === 'string') {
      const offset = request.textOffset ?? 0;
      value = selected.slice(offset, offset + (request.textLength ?? MAX_TEXT));
      while (bytes(value) > 30000) value = value.slice(0, Math.floor(value.length * 0.8));
      // UTF-8 can use four bytes per character, safely below official 50KiB.
      const next = offset + value.length;
      pagination = { textOffset: offset, characters: selected.length, recordsComplete: next >= selected.length,
        ...(fallbackDraft ? { note: '节点没有独立草稿，按编辑器规则读取 metadata.prompt，缺省为空。' } : {}),
        ...(next < selected.length ? { nextTextOffset: next } : {}) };
    } else if (request.textLength !== undefined && (request.textOffset || !selected || typeof selected !== 'object')) {
      throw Error('canvas_read_text_expected: 非字符串字段请用 offset 和 limit 分页');
    } else if (selected && typeof selected === 'object' && request.fieldPath !== undefined) {
      const entries = Array.isArray(selected) ? selected.map((v, i) => [i, v]) : Object.entries(selected);
      const result = page(entries, 30000, ([key, value]) => ({ key, value: compact(value, [...parts, key]) }), request.offset ?? 0,
        ([key, value]) => ({ key, value: shortened(value, [...parts, key]) }));
      value = result.items; pagination = { ...result.page, type: Array.isArray(selected) ? 'arrayEntries' : 'objectEntries' };
    } else {
      value = compact(selected);
      if (bytes(value) > 30000) value = shortened(selected, parts);
      pagination = { recordsComplete: true };
    }
    output = { ...base, value, readView: { ...rootRead, fieldPath: request.fieldPath ?? '', ...pagination,
      complete: pagination.recordsComplete && partialFields === 0, partialFields } };
  } else {
    const section = request.section ?? 'nodes';
    const connections = doc.connections ?? [];
    const values = section === 'nodes' ? nodes : ids
      ? connections.filter(edge => ids.includes(edge.fromNodeId) || ids.includes(edge.toNodeId)) : connections;
    const edgePath = index => ['connections', ids ? connections.indexOf(values[index]) : index];
    const result = page(values, section === 'nodes' ? 21000 : 28000, (value, index) => {
      if (section === 'nodes') {
        rootRead.nodeId = value.id; delete rootRead.section;
        return compact(value);
      }
      rootRead.section = 'canvas'; delete rootRead.nodeId;
      return compact(value, edgePath(index));
    }, request.offset ?? 0, (value, index) => shortened(value, section === 'nodes' ? [] : edgePath(index)));
    let edges, nodeIndex;
    if (section === 'nodes') {
      nodeIndex = page(nodes, 7000, node => ({ id: node.id, type: node.type,
        ...(typeof node.title === 'string' ? { title: node.title.slice(0, 120), titleComplete: node.title.length <= 120 } : {}) }));
      rootRead.section = 'canvas'; delete rootRead.nodeId;
      edges = page(doc.connections ?? [], 7000, (value, index) => compact(value, ['connections', index]), 0,
        (value, index) => shortened(value, ['connections', index]));
    }
    output = { canvasId: base.canvasId, canvas: { revision, [section]: result.items,
      ...(nodeIndex ? { nodeIndex: nodeIndex.items } : {}),
      ...(edges ? { connections: edges.items } : {}) },
      readView: { section, ...result.page, complete: result.page.recordsComplete && (!edges || edges.page.recordsComplete) && partialFields === 0,
        partialFields, ...(edges ? { connectionsPage: edges.page } : {}),
        ...(nodeIndex ? { nodeIndexPage: nodeIndex.page } : {}),
        canvasFields: Object.keys(doc), timelinePresent: doc.timeline != null } };
  }
  const response = { ...data, result: output };
  if (bytes(response) > MAX_BYTES) throw Error('canvas_read_field_too_large: 请按 nodeId/fieldPath 定位字段');
  return response;
}
