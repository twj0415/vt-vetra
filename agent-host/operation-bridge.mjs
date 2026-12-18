// 操作桥：把已鉴权的共享 ops 能力变成官方 customTools。
// 画布 scope、operationId 与回合身份只在这里注入；业务规则仍在 Go 操作层。
// 内置助手对 canvas.node.update 做字段投影：模型只看到 title/content。
// 遗留 patch.prompt 仍留给 CLI/MCP；模型若编造该字段，在本桥拒绝，避免清空可见草稿。

import { setTimeout as delay } from 'node:timers/promises';
import { canvasReadSnapshot, collectTurnEffects, extendWriteChain, rebaseOntoWriteChain } from './canvas-turn.mjs';
import { toolOperationId } from './session-identity.mjs';
import { budgetError, spendToolStep } from './request-budget.mjs';
import { mediaToolResult, supportsNativeMedia, unsupportedMediaInput } from './media-content.mjs';
import { canvasReadView, CANVAS_READ_VIEW_SCHEMA, prepareCanvasRead } from './canvas-read-view.mjs';

const CANVAS_NODE_UPDATE = 'canvas.node.update';
const CANVAS_NODES_UPDATE = 'canvas.nodes.update';
const CANVAS_NODES_CONFIGURE = 'canvas.nodes.configure';
const STORYBOARD_ROW_UPDATE = 'canvas.script.row.update';
const ASSET_IMPORT = 'canvas.assets.import';
const STORYBOARD_GROUP = 'canvas.storyboard_group.create';
const IMPORT_WRITES = new Set([ASSET_IMPORT, STORYBOARD_GROUP]);
const PLACEMENT_WRITES = new Set([...IMPORT_WRITES, 'canvas.nodes.create', 'canvas.character.save']);

// Only accept an absolute pair literally supplied by the user. A model-generated
// coordinate from the canvas read view must not override local placement.
function requestedCoordinates(text, position) {
  if (!position) return false;
  const pairs = /(?:\bx\s*[:=：]?|(?:坐标|位置|放在|放到|\bat\b)\s*[为是:：]?\s*[（(\[]?)\s*(-?\d+(?:\.\d+)?)\s*(?:[,，、]\s*(?:y\s*[:=：]?\s*)?|y\s*[:=：]?\s*)(-?\d+(?:\.\d+)?)/gi;
  for (const [, x, y] of text.matchAll(pairs)) {
    if (Number(x) === position.x && Number(y) === position.y) return true;
  }
  return false;
}
const BATCH_WRITES = new Set([CANVAS_NODES_UPDATE, 'canvas.nodes.arrange', CANVAS_NODES_CONFIGURE, 'canvas.edges.create', 'canvas.character.save', 'canvas.batch.rows.append']);
const PARALLEL_READS = new Set([
  'canvas.get', 'canvas.search', 'project.canvas.search', 'project.media.search', 'document.read', 'asset.get',
  'media.overview', 'skill.get', 'skill.file', 'skill.catalog', 'model.catalog', 'task.get',
]);

function orderedAttachmentRefs(attachments, imagesOnly) {
  const items = (attachments || []).filter(item => !imagesOnly || item.kind === 'image');
  if (!items.length || items.some(item => !item.assetId || !item.resourceId || item.nodeId || item.start != null || item.end != null)) {
    throw new Error('invalid_attachment_selection: 请选择要完整导入的素材。');
  }
  // 同一命名序列才按镜号排列，保留文本等其他附件所在位置。
  const pictures = items.filter(item => item.kind === 'image');
  const names = pictures.map(item => /^(.*?)(\d+)\.[^.]+$/.exec(item.name || ''));
  if (names.length > 1 && names.every(match => match && match[1] === names[0][1])) {
    pictures.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
  }
  let index = 0;
  return items.map(item => {
    const { assetId, resourceId } = item.kind === 'image' ? pictures[index++] : item;
    return { assetId, resourceId };
  });
}

function markdownTitle(document) {
  if (typeof document !== 'string') return '';
  const firstLine = document.trimStart().split(/[\r\n]/, 1)[0].trimEnd();
  const heading = /^#{1,6}[ \t]+(.+)$/.exec(firstLine);
  const title = heading ? heading[1].replace(/[ \t]+#+$/, '').trim() : firstLine;
  return Array.from(title).slice(0, heading ? 240 : 40).join('');
}

function prepareDocumentNodes(args) {
  if (!Array.isArray(args?.nodes)) return args;
  const nodes = args.nodes.map(node => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return null;
    if (node.type === 'markdown' && typeof node.title === 'string' && node.title.trim()) return node;
    if (node.title !== undefined || (node.type !== undefined && node.type !== 'markdown')) return null;
    if (!node.type && (typeof node.prompt !== 'string' || !/^#[ \t]+\S/.test(node.prompt.trimStart()))) return null;
    if (Object.keys(node).some(key => !['type', 'position', 'prompt'].includes(key))) return null;
    const title = markdownTitle(node.prompt);
    return title ? { ...node, title, type: 'markdown' } : null;
  });
  // Only infer omitted fields when the entire batch consists of Markdown documents.
  return nodes.every(Boolean) ? { ...args, nodes } : args;
}

// Go 业务层连不上或超时属于本机服务故障，不是参数、素材、授权或上下文问题。
// 这里打上机器可读原因，上层才不会把无原因的异常兜底成别的类别；调用方自己取消时原样抛出。
export function opsTransportFailure(error, signal) {
  if (signal?.aborted) return error;
  const reason = error?.name === 'TimeoutError' ? 'ops_timeout' : 'ops_unreachable';
  return Object.assign(new Error(`${reason}: ${reason === 'ops_timeout' ? '本机服务响应超时' : '本机服务没有响应'}`), { reason, cause: error });
}

// 连不上、超时或 Go 返回 5xx 都是服务故障；4xx 才说明请求的对象或权限本身有问题。
export function isOpsServiceFailure(error) {
  return ['ops_unreachable', 'ops_timeout', 'ops_failed'].includes(error?.reason) || Number(error?.status) >= 500;
}
const GENERIC_SERVICE_REASONS = new Set(['internal', 'internal_error', 'unavailable', 'bad_gateway', 'timeout']);

// 局部写入：模型从同一份旧版本并行发出的几次写入，可以接到本轮自己的最新版本上。
// canvas.document.commit 提交的是整份文档，旧版本的整份文档会覆盖本轮刚写的内容，所以不改写。
const REBASABLE_WRITES = new Set([...IMPORT_WRITES, ...BATCH_WRITES, 'canvas.nodes.create', 'canvas.node.configure', 'canvas.edge.create', CANVAS_NODE_UPDATE, STORYBOARD_ROW_UPDATE,
  'canvas.node.bind_asset', 'canvas.node.move', 'canvas.node.delete', 'canvas.edge.delete', 'canvas.script.rows.append',
  'canvas.script.row.remove', 'canvas.timeline.update']);
const NODE_FIELD_WRITES = new Set([CANVAS_NODE_UPDATE, 'canvas.node.configure']);
const REVIEWABLE_WRITES = new Set([...NODE_FIELD_WRITES, CANVAS_NODES_UPDATE, CANVAS_NODES_CONFIGURE, STORYBOARD_ROW_UPDATE]);

// Keep one canvas snapshot, but persist and resend only the proof for this write.
function targetBaselines(snapshot, params) {
  if (!snapshot) return undefined;
  const ids = new Set([params.nodeId, params.fromNodeId, params.toNodeId, ...(params.nodeIds || [])]);
  for (const edge of params.edges || []) {
    ids.add(edge.fromNodeId);
    ids.add(edge.toNodeId);
  }
  for (const row of params.rows || []) {
    for (const id of row.inputNodeIds || []) ids.add(id);
  }
  const keys = new Set(params.updates ? protectedTargets(CANVAS_NODES_UPDATE, params) : []);
  if (params.timeline) {
    keys.add('timeline');
    keys.add('timeline.bound_sources');
  }
  if (params.edgeId) {
    keys.add(`edge:${params.edgeId}`);
    keys.add(`edge.exists:${params.edgeId}`);
  }
  for (const id of ids) {
    if (!id) continue;
    for (const prefix of ['node', 'node.identity', 'node.exists', 'node.layout', 'node.edges', 'node.binding', 'node.binding.exists', 'storyboard.order']) {
      keys.add(`${prefix}:${id}`);
    }
    for (const field of Object.keys(params.patch || {})) keys.add(`node.patch:${id}:${field}`);
  }
  for (const rowId of params.rowIds || []) {
    keys.add(`storyboard.row:${params.nodeId}:${rowId}`);
    keys.add(`storyboard.edges:${params.nodeId}:${rowId}`);
  }
  for (const patch of params.patches || []) {
    keys.add(`storyboard.exists:${params.nodeId}:${patch.rowId}`);
    for (const field of Object.keys(patch)) keys.add(`storyboard-field:${params.nodeId}:${patch.rowId}:${field}`);
  }
  const proof = {};
  for (const key of keys) if (snapshot[key]) proof[key] = snapshot[key];
  return Object.keys(proof).length ? proof : undefined;
}

// The wire edit operates on the editor's content field. Protect its source
// as well as its destination even when the two are in the same batch.
function batchUpdateFields(params) {
  return params.updates.flatMap(({ nodeId, sourceNodeId, edit, ...fields }) => {
    if (params.edit || edit || sourceNodeId) fields.content = true;
    const targets = [{ nodeId, ...fields }];
    if (sourceNodeId) targets.push({ nodeId: sourceNodeId, content: true });
    return targets;
  });
}

function protectedTargets(op, params) {
  if (NODE_FIELD_WRITES.has(op)) return Object.keys(params.patch || {}).map(field => `node.patch:${params.nodeId}:${field}`);
  switch (op) {
    case CANVAS_NODES_UPDATE: return batchUpdateFields(params).flatMap(({ nodeId, ...fields }) => Object.keys(fields).map(field => `node.patch:${nodeId}:${field}`));
    case 'canvas.nodes.create': return (params.nodes || []).flatMap(node => [
      ...(node.sourceNodeId ? [`node.patch:${node.sourceNodeId}:content`] : []),
      ...(node.referenceNodeIds || []).map(id => `node.identity:${id}`),
    ]);
    case CANVAS_NODES_CONFIGURE: return params.nodeIds.flatMap(id => Object.keys(params.patch).map(field => `node.patch:${id}:${field}`));
    case 'canvas.node.delete': return [`node:${params.nodeId}`];
    case 'canvas.edge.delete': return [`edge:${params.edgeId}`];
    case 'canvas.script.row.remove': return params.rowIds.map(id => `row:${params.nodeId}:${id}`);
    case 'canvas.timeline.update': return ['timeline'];
    default: return [];
  }
}

function rememberNodeFields(turn, canvasId, revision, nodes, complete = false) {
  if (!canvasId || !Number.isSafeInteger(revision) || !nodes) return;
  turn.nodeFieldSnapshots ||= [];
  const index = turn.nodeFieldSnapshots.findIndex(item => item.canvasId === canvasId && item.revision === revision);
  const existing = index >= 0 ? turn.nodeFieldSnapshots.splice(index, 1)[0] : null;
  // Carry proofs, never values, through sparse receipts. Go compares each
  // requested field against the current document before committing the patch.
  const snapshot = { canvasId, revision, nodes: complete ? nodes : { ...existing?.nodes, ...nodes } };
  if (complete || existing?.complete) snapshot.complete = true;
  turn.nodeFieldSnapshots.push(snapshot);
  // Retain a full read and sparse receipts separately. A large canvas should
  // not be copied into every subsequent single-node receipt.
  const matching = turn.nodeFieldSnapshots.filter(item => item.complete === snapshot.complete);
  if (matching.length > (snapshot.complete ? 4 : 64)) turn.nodeFieldSnapshots.splice(turn.nodeFieldSnapshots.indexOf(matching[0]), 1);
}

function rememberCanvasRead(turn, result, epoch) {
  const { canvasId, canvas, nodeFieldBaselines } = result;
  if (!canvasId || turn.canvasBaselineRevisions?.[canvasId] > canvas.revision) return;
  turn.canvasWriteBaselines ||= {};
  turn.canvasWriteBaselines[canvasId] = result.writeBaselines || {};
  turn.canvasBaselineRevisions ||= {};
  turn.canvasBaselineRevisions[canvasId] = canvas.revision;
  rememberNodeFields(turn, canvasId, canvas.revision, nodeFieldBaselines, true);
  if (!turn.turnId || canvasId !== turn.canvasId) return;
  const snapshot = turn[canvasReadSnapshot];
  if (snapshot?.turnId === turn.turnId && snapshot.epoch === epoch && snapshot.canvasId === canvasId && snapshot.canvas.revision === canvas.revision) return;
  delete turn[canvasReadSnapshot];
  if (Buffer.byteLength(JSON.stringify(canvas)) <= 8 * 1024 * 1024) {
    turn[canvasReadSnapshot] = { turnId: turn.turnId, canvasId, epoch, canvas };
  }
}

export function rememberInitialCanvas(turn, result) {
  const revision = result?.canvas?.revision;
  if (result?.canvasId !== turn.canvasId || !Number.isSafeInteger(revision) || !result.nodeFieldBaselines ||
      turn.nodeFieldSnapshots?.some(item => item.canvasId === turn.canvasId && item.complete)) return;
  rememberCanvasRead(turn, result, 0);
}

function authorizedCanvasView(turn, response, readView, epoch) {
  const { canvasId, canvas } = response.result;
  const snapshot = turn[canvasReadSnapshot];
  // A page may use an earlier authorized revision. Never import proofs from
  // the newer document until the model actually reads that revision.
  if (snapshot && snapshot.turnId === turn.turnId && snapshot.epoch === epoch && snapshot.canvasId === canvasId &&
      readView?.expectedRevision === snapshot.canvas.revision && canvas?.revision > snapshot.canvas.revision) {
    const page = canvasReadView({ result: { canvasId, canvas: snapshot.canvas } }, readView);
    page.result.readView.latestRevision = canvas.revision;
    return page;
  }
  const page = canvasReadView(response, readView);
  rememberCanvasRead(turn, response.result, epoch);
  return page;
}

function nodeFieldBaselines(turn, params, fields, rebased) {
  if (!fields.length) return undefined;
  for (const revision of new Set([rebased, params.expectedRevision])) {
    const snapshots = (turn.nodeFieldSnapshots || []).filter(item => item.canvasId === params.canvasId && item.revision <= revision);
    if (!snapshots.some(item => item.revision === revision)) continue;
    const snapshot = snapshots.sort((a, b) => b.revision - a.revision).find(item => item.complete || Object.hasOwn(item.nodes, params.nodeId));
    if (snapshot?.complete && snapshot.revision === revision && !Object.hasOwn(snapshot.nodes, params.nodeId)) {
      throw Object.assign(new Error('canvas_read_node_missing: 该节点 ID 不在当前画布，请从 nodeIndex 核对真实 ID。'), { reason: 'canvas_read_node_missing' });
    }
    const source = snapshot?.nodes?.[params.nodeId];
    if (source && fields.every(field => Object.hasOwn(source, field))) {
      return Object.fromEntries(fields.map(field => [field, source[field]]));
    }
  }
}

function batchFieldBaselines(turn, params, rebased) {
  const proof = {};
  const updates = params.updates ? batchUpdateFields(params) : params.nodeIds.map(nodeId => ({ nodeId, ...params.patch }));
  for (const { nodeId, ...patch } of updates) {
    const fields = Object.keys(patch);
    const hashes = nodeFieldBaselines(turn, { ...params, nodeId }, fields, rebased);
    if (!hashes) return undefined;
    for (const field of fields) proof[`node.patch:${nodeId}:${field}`] = hashes[field];
  }
  return proof;
}

function assertToolGeneration(generation, descriptor, signal) {
  if (generation.aborted || signal?.aborted) throw new Error('aborted');
  if (generation.permissionMode === 'read-only' && (!descriptor.readOnly || descriptor.id === 'canvas.generation.propose')) throw new Error('scope_denied: 本轮助手只能读取');
  if ((!descriptor.readOnly || descriptor.id === 'canvas.generation.propose') &&
      (generation.pendingInput?.state === 'pending' || generation.pendingInputError || generation.modelEpoch !== generation.intentEpoch)) {
    throw new Error('turn_intent_changed: 已收到新的要求，先读取新要求再修改');
  }
}

export const ASSISTANT_CANVAS_NODE_UPDATE_PATCH = {
  title: {
    type: 'string',
    description: '节点名称。只在要改名时提交。',
  },
  content: {
    type: 'string',
    description: '媒体节点的下次生成提示词草稿，或文本节点的正文。只提交要改的字段；省略的字段保持原样。',
  },
};

export function createOperationBridge({
  opsUrl,
  hostToken,
  desktopToken = '',
  readOnly = false,
  turnBudgetContext,
  mediaModel = { api: '', modelId: '' },
  nativePartStore,
}) {
  const descriptors = new Map();
  const nativeMedia = supportsNativeMedia(mediaModel);
  const pendingReads = new Map();
  const readQueue = [];
  let reading = 0;

  // Share overlapping reads only within one authorized turn. The view and
  // outcome of each call are projected separately from the immutable response.
  async function readOnce(key, send, signal) {
    if (pendingReads.has(key)) return pendingReads.get(key);
    const request = (async () => {
      if (reading >= 4) await new Promise(resolve => readQueue.push(resolve));
      else reading++;
      try {
        signal?.throwIfAborted();
        return await send();
      } catch (error) {
        if (error.reason !== 'ops_unreachable' || error.cause?.cause?.code !== 'ECONNREFUSED') throw error;
        await delay(250, undefined, { signal });
        return await send();
      } finally {
        if (readQueue.length) readQueue.shift()();
        else reading--;
      }
    })();
    pendingReads.set(key, request);
    try { return await request; } finally { pendingReads.delete(key); }
  }

  async function opsRequest(method, apiPath, body, signal, turnId) {
    const timeoutMs = apiPath.startsWith('/ops/media.') ? 95000 : 30000;
    let response, text;
    try {
      response = await fetch(`${opsUrl}${apiPath}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'X-vetra-Agent-Token': hostToken,
          ...(turnId ? { 'X-vetra-Agent-Turn': turnId } : {}),
          ...(desktopToken ? { 'X-Desktop-Token': desktopToken } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
      });
      text = await response.text();
    } catch (error) { throw opsTransportFailure(error, signal); }
    let envelope = null;
    try { envelope = JSON.parse(text); } catch { /* 非 JSON */ }
    if (!response.ok || !envelope || envelope.code !== 0) {
      const goReason = envelope?.reason || `http_${response.status}`;
      const error = new Error(`${goReason}: ${envelope?.msg || text.slice(0, 200)}`);
      // Go 的通用 5xx 原因（internal、unavailable 等）在助手里统一记为本机服务失败；轮次记录损坏这类具体原因保留。
      error.reason = response.status >= 500 && (GENERIC_SERVICE_REASONS.has(goReason) || /^http_5\d\d$/.test(goReason)) ? 'ops_failed' : goReason;
      error.status = response.status;
      error.details = envelope?.details || null;
      throw error;
    }
    return envelope.data;
  }

  async function loadDescriptors() {
    const data = await opsRequest('GET', '/ops');
    const ops = (data.ops || []).filter((descriptor) => !readOnly || descriptor.readOnly);
    descriptors.clear();
    for (const descriptor of ops) descriptors.set(descriptor.id.replace(/\./g, '_'), descriptor);
    return descriptors.size;
  }

  function buildTools(canvasId, log, generation, turn, identityPrefix) {
    const mode = generation.permissionMode || 'canvas';
    const tools = [...descriptors.entries()].filter(([,d]) => Array.isArray(d.assistantModes) && d.assistantModes.includes(mode) &&
      (Array.isArray(d.assistantProfiles) ? d.assistantProfiles.includes(generation.profile || 'canvas') : generation.profile !== 'creation' && !d.id.startsWith('creation.draft.'))).map(([toolName, descriptor]) => ({
      name: toolName,
      label: descriptor.id,
      readOnly: descriptor.readOnly === true,
      replay: descriptor.replay === 'safe' ? 'safe' : 'unsafe',
      description: descriptor.id === 'skill.file' ? '读取固定版本的一个辅助文件，path 必须来自该版本文件清单。'
        : descriptor.id === 'skill.get' ? '获取固定版本的技能正文和文件清单。读取指定路径用 skill_file。'
        : descriptor.summary + (descriptor.id === 'canvas.get'
        ? '。用于查看实际画布内容，不能据此判断 Vetra 支持哪些功能。返回有界只读视图：revision 与真实节点/连线；readView 标明完整或部分。沿 nextOffset 分页，长字段按 nodeId/fieldPath/textOffset 读取，不把 preview 当完整原文；后续读取带 expectedRevision。'
        : descriptor.id === 'canvas.nodes.create'
          ? '。每项需要 title 和 type。关联现有内容时提供 anchorNodeIds，自动就近排版。整批 Markdown 文档优先用 canvas_documents_create。'
          : descriptor.id === 'skill.catalog'
            ? '。用于查询已安装的创作技能；Vetra 内置功能和画布节点不在此目录。'
            : ''),
      parameters: scopedSchema(descriptor.params, mode !== 'canvas' || descriptor.id === 'canvas.get', descriptor.id),
      ...(descriptor.id === 'canvas.get' ? { prepareArguments: prepareCanvasRead } : {}),
      executionMode: descriptor.readOnly && PARALLEL_READS.has(descriptor.id) ? 'parallel' : 'sequential',
      execute: async (executionId, args, signal, toolCallId = executionId) => {
        assertToolGeneration(generation, descriptor, signal);
        const budget = turnBudgetContext.getStore();
        const step = spendToolStep(budget);
        if (!step.allowed) {
          if (budget) budget.failure = step;
          log.push({ toolCallId: toolCallId || null, tool: descriptor.id, args: args || {}, isError: true, error: step.message, errorReason: step.reason });
          throw budgetError(step);
        }
        const params = { ...(args || {}) };
        delete params.finishTurn;
        const readView = descriptor.id === 'canvas.get' ? params.readView : undefined;
        if (descriptor.id === 'canvas.get') delete params.readView;
        delete params.operationId;
        delete params.opId;
        delete params.fieldBaselines;
        delete params.writeBaselines;
        if (descriptor.id === 'canvas.node.configure') delete params.configurationBaseline;
        if (descriptor.id === 'canvas.search') {
          // The public operation's legacy canvasId is a PROJECT filter, not a
          // canvas scope. Keep explicit old callers compatible; never inject it.
          if (params.projectId !== undefined) {
            if (typeof params.projectId !== 'string' || (params.canvasId !== undefined && params.canvasId !== params.projectId)) throw new Error('invalid_project_filter');
            params.canvasId = params.projectId;
            delete params.projectId;
          }
        } else if (Object.hasOwn(descriptor.params?.properties || {}, 'canvasId')) {
          const scopedCanvasId = generation.profile === 'creation' ? '' : canvasId;
          params.canvasId ||= scopedCanvasId;
          if ((generation.permissionMode || 'canvas') === 'canvas' && descriptor.id !== 'canvas.get' && params.canvasId !== undefined && params.canvasId !== scopedCanvasId) {
            throw new Error(`scope_denied: 画布参数与当前会话不一致（${params.canvasId} ≠ ${canvasId}）`);
          }
        }
        let opId = '';
        if (!descriptor.readOnly) {
          if (!executionId) {
            throw new Error(`missing_tool_call_id: ${descriptor.id} 写入缺少工具调用标识，已拒绝以免重复写入`);
          }
          opId = toolOperationId(identityPrefix, executionId);
          if (descriptor.id === 'canvas.task.bind') {
            // Binding has one durable identity shared with automatic task delivery.
            // Normalize the default too, so a replay uses the same payload hash.
            params.taskId = typeof params.taskId === 'string' ? params.taskId.trim() : '';
            params.nodeId = typeof params.nodeId === 'string' ? params.nodeId.trim() : '';
            params.outputIndex = params.outputIndex ?? 0;
            if (!params.taskId || !params.nodeId || !Number.isSafeInteger(params.outputIndex) || params.outputIndex < 0) {
              throw new Error('invalid_params: 绑定产物需要有效任务、节点和输出序号');
            }
            opId = `attach-node:${params.taskId}:${params.nodeId}:${params.outputIndex}`;
          }
        }
        let rebasedFrom;
        let writeRequest;
        const prior = turn.writeRequests?.find(item => item.opId === opId);
        const importing = IMPORT_WRITES.has(descriptor.id);
        const started = Date.now();
        try {
          if (descriptor.id === 'media.inspect' && !nativeMedia && ['audio', 'video'].includes(params.mode)) {
            throw unsupportedMediaInput();
          }
          if (descriptor.id === 'canvas.nodes.create' && Array.isArray(params.nodes)) {
            params.nodes = params.nodes.map(node => {
              if (!node?.position || requestedCoordinates(generation.placementText || '', node.position)) return node;
              const { position, ...automatic } = node;
              return automatic;
            });
          }
          if (importing) {
            const field = descriptor.id === ASSET_IMPORT ? 'items' : 'images';
            const imagesOnly = field === 'images' || params.imagesOnly === true;
            delete params.imagesOnly;
            if (params[field] === undefined) {
              params[field] = prior?.importRefs ?? orderedAttachmentRefs(generation.attachments, imagesOnly);
            }
          }
          const appending = importing || (descriptor.id === 'canvas.nodes.create' && params.nodes?.every(node => !node.position)) ||
            (descriptor.id === 'canvas.character.save' && params.nodeId === undefined);
          const dependentCreate = descriptor.id === 'canvas.nodes.create' && params.nodes?.some(node => node.sourceNodeId || node.referenceNodeIds?.length);
          if (appending && params.canvasId === canvasId && turn.revisionBefore > 0 && !(dependentCreate && params.expectedRevision !== undefined)) {
            params.expectedRevision = prior?.expectedRevision ?? turn.canvasBaselineRevisions?.[canvasId] ?? turn.revisionBefore;
          }
          const chainWrite = REBASABLE_WRITES.has(descriptor.id) && typeof params.canvasId === 'string' && Number.isSafeInteger(params.expectedRevision);
          assertAssistantNodeUpdateArgs(descriptor, params);
          if (chainWrite) {
            turn.writeRequests ||= [];
            if (prior && (prior.opID !== descriptor.id || prior.canvasId !== params.canvasId || prior.expectedRevision !== params.expectedRevision)) {
              throw new Error('operation_id_reused_with_different_payload: 工具调用标识对应的操作已经改变');
            }
            const rebased = prior ? prior.sentRevision : rebaseOntoWriteChain(turn, params.canvasId, params.expectedRevision);
            const fields = NODE_FIELD_WRITES.has(descriptor.id) ? Object.keys(params.patch || {}) : [];
            const baselineRevision = turn.canvasBaselineRevisions?.[params.canvasId];
            const targets = protectedTargets(descriptor.id, params);
            if (!prior && fields.length && turn.writeRequests.some(item => item.canvasId === params.canvasId &&
                item.nodeId === params.nodeId && item.conflictFields?.some(field => fields.includes(field)))) {
              throw Object.assign(new Error('node_field_conflict_already_reported: 目标字段已有新值，本轮已停止写入该字段，请让用户确认。'), { reason: 'node_field_conflict_already_reported' });
            }
            if (!prior && targets.length && turn.writeRequests.some(item => item.canvasId === params.canvasId && item.conflictTargets?.some(key => targets.includes(key)))) {
              throw Object.assign(new Error('revision_conflict: 目标已有新修改，已保留当前内容。请停止对此目标重试。'), { reason: 'revision_conflict' });
            }
            const baselines = prior ? prior.fieldBaselines : nodeFieldBaselines(turn, params, fields, rebased);
            const batchProof = !prior && (descriptor.id === CANVAS_NODES_UPDATE || descriptor.id === CANVAS_NODES_CONFIGURE)
              ? batchFieldBaselines(turn, params, rebased) : undefined;
            if (!prior && !baselines && !batchProof && REVIEWABLE_WRITES.has(descriptor.id) && params.canvasId === turn.canvasId) {
              const chain = turn.writeChains?.find(item => item.canvasId === params.canvasId);
              const expected = chain?.start === turn.revisionBefore ? chain.head : turn.revisionBefore;
              if (rebased !== expected) {
                throw Object.assign(new Error('revision_conflict: 画布在本轮开始后有其他改动，建议稿已保留。结束这项写入，请让用户查看建议稿。'), { reason: 'revision_conflict' });
              }
            }
            writeRequest = prior;
            if (!writeRequest) {
              writeRequest = { opId, opID: descriptor.id, canvasId: params.canvasId, expectedRevision: params.expectedRevision, sentRevision: rebased };
              if (PLACEMENT_WRITES.has(descriptor.id)) {
                const local = params.canvasId === canvasId && generation.profile !== 'creation';
                const previous = turn.canvasChanges?.[params.canvasId]?.createdNodeIds ?? (local ? turn.createdNodeIds : []);
                writeRequest.placement = {
                  ...(local ? { view: generation.canvasView, selected: generation.selectedNodeIds } : {}),
                  previous: [...new Set(previous)].slice(-64),
                };
              }
              if (descriptor.id === 'canvas.nodes.create') writeRequest.autoPlaced = appending;
              if (descriptor.id === CANVAS_NODES_CONFIGURE && params.patch?.size) {
                // Only reflow the same automatic batch at its creation revision.
                const batch = turn.writeRequests.find(item => item.autoPlaced && item.canvasId === params.canvasId && item.resultRevision === rebased);
                if (batch?.createdNodes?.length) {
                  writeRequest.placement = { previous: batch.createdNodes.map(node => node.id), view: batch.placement?.view };
                }
              }
              if (importing) writeRequest.importRefs = params.items ?? params.images;
              if (baselines) writeRequest.fieldBaselines = baselines;
              if (dependentCreate && baselineRevision === params.expectedRevision) {
                const snapshot = turn.canvasWriteBaselines?.[params.canvasId];
                if (targets.every(key => snapshot?.[key])) writeRequest.writeBaselines = Object.fromEntries(targets.map(key => [key, snapshot[key]]));
              } else if (batchProof) writeRequest.writeBaselines = batchProof;
              else if (!appending && !baselines && baselineRevision === params.expectedRevision) {
                const proof = targetBaselines(turn.canvasWriteBaselines?.[params.canvasId], params);
                if (proof) writeRequest.writeBaselines = proof;
              }
              if (fields.length) writeRequest.nodeId = params.nodeId;
              if (!baselines && descriptor.id === 'canvas.node.configure') {
                for (const creation of turn.writeRequests) {
                  if (creation.opID !== 'canvas.nodes.create' || creation.canvasId !== params.canvasId ||
                      !Number.isSafeInteger(creation.resultRevision) || creation.resultRevision > rebased) continue;
                  const node = creation.createdNodes?.find(item => item.id === params.nodeId);
                  if (node) {
                    writeRequest.configurationBaseline = node.configurationBaseline;
                    break;
                  }
                }
              }
              turn.writeRequests.push(writeRequest);
            }
            if (rebased !== params.expectedRevision) {
              rebasedFrom = params.expectedRevision;
              params.expectedRevision = rebased;
            }
          }
          // Persist the first wire revision before Go can commit. A resumed
          // tool must reuse that revision, even after this turn's chain advances.
          if (chainWrite && generation.persistEffects) await generation.persistEffects();
          assertToolGeneration(generation, descriptor, signal);
          const wireParams = { ...params,
            ...(writeRequest?.fieldBaselines ? { fieldBaselines: writeRequest.fieldBaselines } : {}),
            ...(writeRequest?.writeBaselines ? { writeBaselines: writeRequest.writeBaselines } : {}),
            ...(writeRequest?.configurationBaseline ? { configurationBaseline: writeRequest.configurationBaseline } : {}),
          };
          const { turnId } = turn;
          const epoch = generation.intentEpoch ?? 0;
          const send = () => opsRequest('POST', `/ops/${descriptor.id}`, { opId, params: wireParams, placement: writeRequest?.placement }, signal, turnId);
          const parallel = descriptor.readOnly && PARALLEL_READS.has(descriptor.id) && turn.turnId;
          const request = parallel ? readOnce(JSON.stringify([identityPrefix, turn.turnId, generation.intentEpoch, descriptor.id, wireParams]), send, signal) : send();
          const response = await request.catch(error => {
            // 查询或补交同一事务，Go 按相同 opId 和请求哈希回放成功回执。
            if (error.reason !== 'ops_timeout' || !(importing || BATCH_WRITES.has(descriptor.id) || descriptor.id === 'canvas.node.bind_asset')) throw error;
            assertToolGeneration(generation, descriptor, signal);
            return send();
          });
          if (parallel) assertToolGeneration(generation, descriptor, signal);
          if (descriptor.id === 'canvas.get' && (turn.turnId !== turnId || (generation.intentEpoch ?? 0) !== epoch)) {
            throw new Error('turn_intent_changed: 已收到新的要求，请重新读取画布');
          }
          const data = descriptor.id === 'canvas.get' ? authorizedCanvasView(turn, response, readView, epoch) : response;
          if (!descriptor.readOnly && params.canvasId === turn.canvasId) delete turn[canvasReadSnapshot];
          const rebaseNote = rebasedFrom === undefined ? {} : { rebasedFrom };
          const result = data?.result;
          if (result?.writeBaselines && typeof result.canvasId === 'string') {
            const olderReplay = data.replayed && turn.canvasBaselineRevisions?.[result.canvasId] > result.revision;
            if (!result.canvas && !olderReplay) {
              turn.canvasWriteBaselines ||= {};
              turn.canvasWriteBaselines[result.canvasId] = result.writeBaselines;
              turn.canvasBaselineRevisions ||= {};
              turn.canvasBaselineRevisions[result.canvasId] = result.revision;
              if (descriptor.id === CANVAS_NODES_UPDATE || descriptor.id === CANVAS_NODES_CONFIGURE) {
                const changed = new Set(result.updatedNodeIds);
                const proofs = Object.create(null);
                for (const [key, hash] of Object.entries(result.writeBaselines)) {
                  if (!key.startsWith('node.patch:')) continue;
                  const split = key.lastIndexOf(':');
                  const id = key.slice('node.patch:'.length, split);
                  if (changed.has(id)) (proofs[id] ??= {})[key.slice(split + 1)] = hash;
                }
                rememberNodeFields(turn, result.canvasId, result.revision, proofs);
              }
            }
            delete result.writeBaselines;
          }
          if (result?.nodeFieldBaselines) {
            rememberNodeFields(turn, result.canvasId, result.canvas?.revision ?? result.revision, result.nodeFieldBaselines);
            delete result.nodeFieldBaselines;
          }
          const writeBase = result?.previousRevision ?? params.expectedRevision;
          const chain = turn.writeChains?.find(item => item.canvasId === params.canvasId);
          // Start after any intervening revision so it cannot be treated as an own write.
          if (!descriptor.readOnly && Number.isSafeInteger(writeBase) && result?.revision === writeBase + 1 &&
              (!data.replayed || writeRequest && result.canvasId === params.canvasId && (!chain || chain.head <= writeBase))) {
            extendWriteChain(turn, params.canvasId, writeBase, result.revision);
          }
          if (descriptor.id === 'canvas.nodes.create' && writeRequest && Array.isArray(result?.created)) {
            writeRequest.resultRevision = result.revision;
            writeRequest.createdNodes = result.created.filter(item => item?.configurationBaseline)
              .map(({ id, configurationBaseline }) => ({ id, configurationBaseline }));
            rememberNodeFields(turn, result.canvasId, result.revision, Object.fromEntries(
              result.created.filter(item => item?.fieldBaselines).map(item => [item.id, item.fieldBaselines]),
            ));
            result.created = result.created.map(({ configurationBaseline, fieldBaselines, ...item }) => item);
          }
          // A binding replay projects the current canvas, not a write by this turn.
          if (descriptor.id !== 'canvas.get' && (descriptor.id !== 'canvas.task.bind' || !data?.replayed)) {
            collectTurnEffects(turn, descriptor.id, data?.result, opId);
          }
          // A successful patch already exists in the model's call. Returning the
          // full node would resend its prompt and unrelated diagnostics every turn.
          if (NODE_FIELD_WRITES.has(descriptor.id) && result?.node && result.nodeId && Number.isSafeInteger(result.revision)) {
            result.savedFields = Object.keys(params.patch || {});
            delete result.node;
          }
          const output = mediaToolResult(data, descriptor.id, { ...mediaModel, originTurnId:turn.turnId,
            ...(generation.durable ? {nativePartStore} : {}) });
          log.push({ toolCallId: toolCallId || null, tool: descriptor.id, args: readView ? { ...params, readView } : params, isError: false, readOnly: descriptor.readOnly, ms: Date.now() - started, replayed: !!data?.replayed, ...rebaseNote });
          return output;
        } catch (error) {
          if (writeRequest && error.reason === 'revision_conflict' && Array.isArray(error.details?.fields) && error.details.fields.length) {
            const targets = protectedTargets(descriptor.id, params);
            if (targets.length) writeRequest.conflictTargets = targets.filter(key => !key.startsWith('node.patch:') ||
              error.details.fields.includes(key) || error.details.fields.includes(key.split(':').at(-1)));
          }
          if (writeRequest && NODE_FIELD_WRITES.has(descriptor.id) && error.reason === 'revision_conflict' && Array.isArray(error.details?.fields)) {
            const prefix = `node.patch:${params.nodeId}:`;
            writeRequest.conflictFields = error.details.fields.map(field => field.startsWith(prefix) ? field.slice(prefix.length) : field);
          }
          const errorReason = REVIEWABLE_WRITES.has(descriptor.id) && error.reason === 'stale_revision' ? 'revision_conflict' : error.reason;
          log.push({
            toolCallId: toolCallId || null, tool: descriptor.id, args: readView ? { ...params, readView } : params, isError: true, error: error.message, ms: Date.now() - started,
            ...(errorReason ? { errorReason } : {}), ...(rebasedFrom === undefined ? {} : { rebasedFrom }),
          });
          throw error;
        }
      },
    }));
    if (!nativeMedia) {
      for (const tool of tools) {
        if (!['media.inspect', 'media.check', 'media.overview'].includes(tool.label)) continue;
        if (tool.parameters.properties?.mode) {
          tool.parameters.properties.mode = { type: 'string', enum: ['frames'], description: '当前连接仅支持静态画面，无法听取音频或观看连续视频。' };
        }
        if (tool.label === 'media.inspect') {
          tool.description = '查看图片、局部裁剪或视频截图，每次最多 15 秒。先从 media.overview 获取同一素材的 source.version 作为 expectedVersion。当前连接无法听取音频或观看连续视频。';
        } else if (tool.label === 'media.check') {
          tool.description = '测量黑屏、音量和静音停顿。必须传同一素材的 source.version 作为 expectedVersion。停顿只能作为候选切点，无法据此判断对白或声音内容。';
        }
      }
    }
    const batchCreate = tools.find(tool => tool.name === 'canvas_nodes_create');
    const batchFields = batchCreate?.parameters?.properties;
    const nodeFields = batchFields?.nodes?.items?.properties;
    if (nodeFields?.title && nodeFields.type && nodeFields.prompt && batchFields.expectedRevision) {
      const { canvasId: targetCanvas, expectedRevision } = batchFields;
      const { title, type, prompt } = nodeFields;
      const canvasScope = targetCanvas ? { canvasId: targetCanvas } : {};
      const anchors = batchFields.anchorNodeIds ? { anchorNodeIds: batchFields.anchorNodeIds } : {};
      tools.push({
        ...batchCreate,
        name: 'canvas_node_create',
        description: '创建一个自动排布的通用节点。title 填标题，type 选节点类型，prompt 填正文或媒体生成提示词。',
        parameters: {
          type: 'object',
          properties: { title, type, prompt, ...(nodeFields.size ? { size: nodeFields.size } : {}), ...anchors, expectedRevision, ...canvasScope },
          required: ['title', 'type'],
          additionalProperties: false,
        },
        constrainedSampling: { type: 'json_schema', strict: 'prefer' },
        execute: (executionId, { title, type, prompt, size, ...options }, signal, toolCallId) =>
          batchCreate.execute(executionId, {
            ...options,
            nodes: [{ title, type, ...(prompt !== undefined && { prompt }), ...(size !== undefined && { size }) }],
          }, signal, toolCallId),
      });
      if (type.enum?.includes('markdown')) {
        const { minItems, maxItems } = batchFields.nodes;
        tools.push({
          ...batchCreate,
          name: 'canvas_documents_create',
          description: '在画布上创建剧本、小说、策划案等 Markdown 文档并自动排布。documents 每项传一份完整原文，标题可选，保留原有排版。',
          parameters: {
            type: 'object',
            properties: {
              documents: { type: 'array', minItems, maxItems, items: { type: 'string', minLength: 1 } },
              ...anchors,
              expectedRevision,
              ...canvasScope,
            },
            required: ['documents'],
            additionalProperties: false,
          },
          prepareArguments(args) {
            if (Array.isArray(args?.documents) && args.documents.every(document => typeof document === 'string')) {
              const invalid = args.documents.findIndex(document => !markdownTitle(document));
              if (invalid >= 0) throw new Error('第 ' + (invalid + 1) + ' 份文档正文为空。');
            }
            return args;
          },
          constrainedSampling: { type: 'json_schema', strict: 'prefer' },
          execute: (executionId, { documents, ...options }, signal, toolCallId) =>
            batchCreate.execute(executionId, {
              ...options,
              nodes: documents.map(document => ({ title: markdownTitle(document), type: 'markdown', prompt: document })),
            }, signal, toolCallId),
        });
        batchCreate.prepareArguments = prepareDocumentNodes;
      }
    }
    for (const tool of tools) {
      if (!['project.media.search', 'project.canvas.search'].includes(tool.label)) continue;
      const max = tool.parameters.properties?.pageSize?.maximum;
      if (!Number.isSafeInteger(max)) continue;
      tool.prepareArguments = args => {
        // Only the first page has the same start when reducing the page size.
        if ((args?.page ?? 1) <= 1 && Number.isSafeInteger(args?.pageSize) && args.pageSize > max) return { ...args, pageSize: max };
        return args;
      };
    }
    return tools;
  }

  return { descriptors, opsRequest, loadDescriptors, buildTools };
}

export function scopedSchema(params, allowReferencedCanvasRead = false, descriptorId = '') {
  if (allowReferencedCanvasRead && typeof allowReferencedCanvasRead === 'object' && !Array.isArray(allowReferencedCanvasRead)) {
    const options = allowReferencedCanvasRead;
    descriptorId = options.descriptorId || descriptorId;
    allowReferencedCanvasRead = options.allowReferencedCanvasRead === true;
  }
  if (!params || typeof params !== 'object') return params;
  const clone = JSON.parse(JSON.stringify(params));
  if (clone.properties) {
    if (!allowReferencedCanvasRead) delete clone.properties.canvasId;
    delete clone.properties.operationId;
    delete clone.properties.writeBaselines;
    delete clone.properties.fieldBaselines;
    delete clone.properties.configurationBaseline;
  }
  if (Array.isArray(clone.required)) clone.required = clone.required.filter((name) => name !== 'canvasId' && name !== 'operationId');
  if (IMPORT_WRITES.has(descriptorId)) {
    const field = descriptorId === ASSET_IMPORT ? 'items' : 'images';
    if (descriptorId === ASSET_IMPORT) clone.properties.imagesOnly = { type: 'boolean', description: '省略 items 时设为 true 可仅导入图片。' };
    clone.properties[field].description = '省略时导入本轮全部' + (field === 'images' ? '图片' : '') + '附件，同名序列按文件名编号排序。仅导入部分或自定义顺序时显式传入。';
    clone.required = clone.required.filter(name => name !== field && name !== 'expectedRevision');
  }
  if (descriptorId === 'canvas.nodes.create') {
    clone.required = clone.required?.filter(name => name !== 'expectedRevision');
    if (clone.properties?.expectedRevision) clone.properties.expectedRevision.description = '指定坐标或写入其他画布时必填，使用该画布读取版本。自动排版由宿主管理。';
  }
  if (descriptorId === 'canvas.character.save') {
    clone.required = clone.required.filter(name => name !== 'expectedRevision');
    clone.properties.expectedRevision.description = '编辑已有角色卡或写入其他画布时使用读取版本。';
  }
  if (descriptorId === CANVAS_NODE_UPDATE) projectCanvasNodeUpdateSchema(clone);
  if (['canvas.nodes.create', CANVAS_NODES_UPDATE, CANVAS_NODES_CONFIGURE].includes(descriptorId) && clone.properties) {
    clone.properties.finishTurn = { type: 'boolean', description: '仅本次批量写入即可交付全部要求时设为 true。成功后直接展示回执并结束。' };
  }
  if (descriptorId === 'skill.get' || descriptorId === 'skill.file') {
    clone.additionalProperties = false;
    if (descriptorId === 'skill.get') delete clone.properties.path;
    else clone.required = [...new Set([...(clone.required || []), 'path'])];
  }
  if (descriptorId === 'canvas.search') {
    clone.properties ||= {};
    clone.properties.projectId = { type: 'string', description: '可选项目 ID；省略搜索本账号全部画布。不是画布 ID。' };
    delete clone.properties.canvasId;
  }
  if (descriptorId === 'canvas.get') {
    clone.properties ||= {};
    clone.properties.readView = JSON.parse(JSON.stringify(CANVAS_READ_VIEW_SCHEMA));
  }
  return clone;
}

function projectCanvasNodeUpdateSchema(schema) {
  if (!schema?.properties || typeof schema.properties !== 'object') return;
  const patch = schema.properties.patch;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return;
  patch.properties = {
    title: { ...ASSISTANT_CANVAS_NODE_UPDATE_PATCH.title },
    content: { ...ASSISTANT_CANVAS_NODE_UPDATE_PATCH.content },
  };
  patch.additionalProperties = false;
  if (Array.isArray(patch.required)) {
    patch.required = patch.required.filter((name) => name === 'title' || name === 'content');
  }
}

function assertAssistantNodeUpdateArgs(descriptor, params) {
  if (descriptor.id !== CANVAS_NODE_UPDATE) return;
  const patch = params?.patch;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return;
  if (!Object.hasOwn(patch, 'prompt')) return;
  throw new Error('unsupported_patch_field: canvas.node.update 不能提交 patch.prompt。改可编辑提示词请用 content，未改的字段不要提交');
}
