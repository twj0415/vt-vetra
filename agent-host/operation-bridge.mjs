// 操作桥：把已鉴权的共享 ops 能力变成官方 customTools。
// 画布 scope、operationId 与回合身份只在这里注入；业务规则仍在 Go 操作层。
// 内置助手对 canvas.node.update 做字段投影：模型只看到 title/content。
// 遗留 patch.prompt 仍留给 CLI/MCP；模型若编造该字段，在本桥拒绝，避免清空可见草稿。

import { collectTurnEffects, extendWriteChain, rebaseOntoWriteChain } from './canvas-turn.mjs';
import { toolOperationId } from './session-identity.mjs';
import { budgetError, spendToolStep } from './request-budget.mjs';
import { mediaToolResult } from './media-content.mjs';
import { canvasReadView, CANVAS_READ_VIEW_SCHEMA } from './canvas-read-view.mjs';

const CANVAS_NODE_UPDATE = 'canvas.node.update';
const STORYBOARD_ROW_UPDATE = 'canvas.script.row.update';

function markdownTitle(document) {
  if (typeof document !== 'string') return '';
  const firstLine = document.trimStart().split(/\r?\n/, 1)[0];
  const heading = /^#[ \t]+(.+)$/.exec(firstLine);
  return (heading?.[1] || '').replace(/(?:^|[ \t]+)#+[ \t]*$/, '').trim();
}

function prepareDocumentNodes(args) {
  if (!Array.isArray(args?.nodes)) return args;
  const nodes = args.nodes.map(node => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return null;
    if (node.type === 'markdown' && typeof node.title === 'string' && node.title.trim()) return node;
    if (node.title !== undefined || (node.type !== undefined && node.type !== 'markdown')) return null;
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
const REBASABLE_WRITES = new Set(['canvas.nodes.create', 'canvas.node.configure', 'canvas.edge.create', CANVAS_NODE_UPDATE, STORYBOARD_ROW_UPDATE,
  'canvas.node.bind_asset', 'canvas.node.move', 'canvas.node.delete', 'canvas.edge.delete', 'canvas.script.rows.append',
  'canvas.script.row.remove', 'canvas.timeline.update']);
const REVIEWABLE_WRITES = new Set([CANVAS_NODE_UPDATE, STORYBOARD_ROW_UPDATE]);
const NODE_FIELD_WRITES = new Set([CANVAS_NODE_UPDATE, 'canvas.node.configure']);

function rememberCanvasWriteBaselines(turn, result) {
  if (!result?.canvasId || !Number.isSafeInteger(result?.canvas?.revision)) return;
  turn.canvasWriteBaselines ||= {};
  turn.canvasWriteBaselines[result.canvasId] = result.writeBaselines || {};
  turn.canvasBaselineRevisions ||= {};
  turn.canvasBaselineRevisions[result.canvasId] = result.canvas.revision;
}

function rememberNodeFields(turn, canvasId, revision, nodes) {
  if (!canvasId || !Number.isSafeInteger(revision) || !nodes) return;
  turn.nodeFieldSnapshots ||= [];
  const index = turn.nodeFieldSnapshots.findIndex(item => item.canvasId === canvasId && item.revision === revision);
  const existing = index >= 0 ? turn.nodeFieldSnapshots.splice(index, 1)[0].nodes : {};
  turn.nodeFieldSnapshots.push({ canvasId, revision, nodes: { ...existing, ...nodes } });
  if (turn.nodeFieldSnapshots.length > 4) turn.nodeFieldSnapshots.shift();
}

function nodeFieldBaselines(turn, params, fields, rebased) {
  if (!fields.length) return undefined;
  for (const revision of new Set([rebased, params.expectedRevision])) {
    const snapshot = turn.nodeFieldSnapshots?.find(item => item.canvasId === params.canvasId && item.revision === revision);
    const source = snapshot?.nodes?.[params.nodeId];
    if (source && fields.every(field => Object.hasOwn(source, field))) {
      return Object.fromEntries(fields.map(field => [field, source[field]]));
    }
  }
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
      description: descriptor.summary + (descriptor.id === 'canvas.get'
        ? '。返回有界只读视图：revision 与真实节点/连线；readView 标明完整或部分。沿 nextOffset 分页，长字段按 nodeId/fieldPath/textOffset 读取，不把 preview 当完整原文；后续读取带 expectedRevision。'
        : descriptor.id === 'canvas.nodes.create'
          ? '。用于批量创建通用节点或指定坐标。每项都需要 title 和 type。整批 Markdown 文档优先用 canvas_documents_create。'
          : ''),
      parameters: scopedSchema(descriptor.params, mode !== 'canvas' || descriptor.id === 'canvas.get', descriptor.id),
      ...(descriptor.readOnly ? {} : { executionMode: 'sequential' }),
      execute: async (executionId, args, signal, toolCallId = executionId) => {
        assertToolGeneration(generation, descriptor, signal);
        const budget = turnBudgetContext.getStore();
        const step = spendToolStep(budget);
        if (!step.allowed) {
          if (budget) budget.failure = step;
          log.push({ toolCallId: toolCallId || null, tool: descriptor.id, args: args || {}, isError: true, error: step.message });
          throw budgetError(step);
        }
        const params = { ...(args || {}) };
        const readView = descriptor.id === 'canvas.get' ? params.readView : undefined;
        if (descriptor.id === 'canvas.get') delete params.readView;
        params.canvasId ||= canvasId;
        delete params.operationId;
        delete params.opId;
        delete params.fieldBaselines;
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
          if ((generation.permissionMode || 'canvas') === 'canvas' && descriptor.id !== 'canvas.get' && params.canvasId !== undefined && params.canvasId !== scopedCanvasId) {
            throw new Error(`scope_denied: 画布参数与当前会话不一致（${params.canvasId} ≠ ${canvasId}）`);
          }
          if (params.canvasId === undefined) params.canvasId = scopedCanvasId;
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
        const chainWrite = REBASABLE_WRITES.has(descriptor.id) && typeof params.canvasId === 'string' && Number.isSafeInteger(params.expectedRevision);
        const started = Date.now();
        try {
          assertAssistantNodeUpdateArgs(descriptor, params);
          if (chainWrite) {
            turn.writeRequests ||= [];
            const prior = turn.writeRequests.find(item => item.opId === opId);
            if (prior && (prior.opID !== descriptor.id || prior.canvasId !== params.canvasId || prior.expectedRevision !== params.expectedRevision)) {
              throw new Error('operation_id_reused_with_different_payload: 工具调用标识对应的操作已经改变');
            }
            const rebased = prior ? prior.sentRevision : rebaseOntoWriteChain(turn, params.canvasId, params.expectedRevision);
            const fields = NODE_FIELD_WRITES.has(descriptor.id) ? Object.keys(params.patch || {}) : [];
            const baselineRevision = turn.canvasBaselineRevisions?.[params.canvasId];
            const canvasBaselines = prior ? prior.writeBaselines : baselineRevision === params.expectedRevision ? turn.canvasWriteBaselines?.[params.canvasId] : undefined;
            if (!prior && baselineRevision === params.expectedRevision && turn.canvasWriteBaselines?.[params.canvasId] && !canvasBaselines) {
              throw Object.assign(new Error('revision_conflict: 画布基线不可用，请重新读取画布后继续。'), { reason: 'revision_conflict' });
            }
            if (!prior && fields.length && turn.writeRequests.some(item => item.canvasId === params.canvasId &&
                item.nodeId === params.nodeId && item.conflictFields?.some(field => fields.includes(field)))) {
              throw Object.assign(new Error('node_field_conflict_already_reported: 目标字段已有新值，本轮已停止写入该字段，请让用户确认。'), { reason: 'node_field_conflict_already_reported' });
            }
            const baselines = prior ? prior.fieldBaselines : nodeFieldBaselines(turn, params, fields, rebased);
            if (!prior && !baselines && REVIEWABLE_WRITES.has(descriptor.id) && params.canvasId === turn.canvasId) {
              const chain = turn.writeChains?.find(item => item.canvasId === params.canvasId);
              const expected = chain?.start === turn.revisionBefore ? chain.head : turn.revisionBefore;
              if (rebased !== expected) {
                throw Object.assign(new Error('revision_conflict: 画布在本轮开始后有其他改动，建议稿已保留。结束这项写入，请让用户查看建议稿。'), { reason: 'revision_conflict' });
              }
            }
            writeRequest = prior;
            if (!writeRequest) {
              writeRequest = { opId, opID: descriptor.id, canvasId: params.canvasId, expectedRevision: params.expectedRevision, sentRevision: rebased };
              if (baselines) writeRequest.fieldBaselines = baselines;
              if (canvasBaselines) writeRequest.writeBaselines = canvasBaselines;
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
          const data = await opsRequest('POST', `/ops/${descriptor.id}`, { opId, params: wireParams }, signal, turn.turnId);
          const rebaseNote = rebasedFrom === undefined ? {} : { rebasedFrom };
          log.push({ toolCallId: toolCallId || null, tool: descriptor.id, args: params, isError: false, readOnly: descriptor.readOnly, ms: Date.now() - started, replayed: !!data?.replayed, ...rebaseNote });
          const result = data?.result;
          if (descriptor.id === 'canvas.get') {
            rememberCanvasWriteBaselines(turn, result);
            if (result?.nodeFieldBaselines) {
              rememberNodeFields(turn, result.canvasId, result.canvas?.revision, result.nodeFieldBaselines);
              delete result.nodeFieldBaselines;
            }
            await generation.persistEffects?.();
          }
          if (result?.writeBaselines && typeof result.canvasId === 'string') {
            if (result.canvas) rememberCanvasWriteBaselines(turn, result);
            else {
              turn.canvasWriteBaselines ||= {};
              turn.canvasWriteBaselines[result.canvasId] = result.writeBaselines;
              turn.canvasBaselineRevisions ||= {};
              turn.canvasBaselineRevisions[result.canvasId] = result.revision;
            }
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
          if (descriptor.id !== 'canvas.task.bind' || !data?.replayed) {
            collectTurnEffects(turn, descriptor.id, data?.result, opId);
          }
          return mediaToolResult(descriptor.id === 'canvas.get' ? canvasReadView(data, readView) : data, descriptor.id, { ...mediaModel, originTurnId:turn.turnId,
            ...(generation.durable ? {nativePartStore} : {}) });
        } catch (error) {
          if (writeRequest && NODE_FIELD_WRITES.has(descriptor.id) && error.reason === 'revision_conflict' && Array.isArray(error.details?.fields)) {
            writeRequest.conflictFields = error.details.fields;
          }
          const errorReason = REVIEWABLE_WRITES.has(descriptor.id) && error.reason === 'stale_revision' ? 'revision_conflict' : error.reason;
          log.push({
            toolCallId: toolCallId || null, tool: descriptor.id, args: params, isError: true, error: error.message, ms: Date.now() - started,
            ...(errorReason ? { errorReason } : {}), ...(rebasedFrom === undefined ? {} : { rebasedFrom }),
          });
          throw error;
        }
      },
    }));
    const batchCreate = tools.find(tool => tool.name === 'canvas_nodes_create');
    const batchFields = batchCreate?.parameters?.properties;
    const nodeFields = batchFields?.nodes?.items?.properties;
    if (nodeFields?.title && nodeFields.type && nodeFields.prompt && batchFields.expectedRevision) {
      const { canvasId: targetCanvas, expectedRevision } = batchFields;
      const { title, type, prompt } = nodeFields;
      const canvasScope = targetCanvas ? { canvasId: targetCanvas } : {};
      tools.push({
        ...batchCreate,
        name: 'canvas_node_create',
        description: '创建一个自动排布的通用节点。title 填标题，type 选节点类型，prompt 填正文或媒体生成提示词。',
        parameters: {
          type: 'object',
          properties: { title, type, prompt, expectedRevision, ...canvasScope },
          required: ['title', 'type', 'expectedRevision'],
          additionalProperties: false,
        },
        constrainedSampling: { type: 'json_schema', strict: 'prefer' },
        execute: (executionId, args, signal, toolCallId) =>
          batchCreate.execute(executionId, {
            canvasId: args.canvasId,
            expectedRevision: args.expectedRevision,
            nodes: [{ title: args.title, type: args.type, prompt: args.prompt }],
          }, signal, toolCallId),
      });
      if (type.enum?.includes('markdown')) {
        const { minItems, maxItems } = batchFields.nodes;
        tools.push({
          ...batchCreate,
          name: 'canvas_documents_create',
          description: '在画布上一次创建一份或多份 Markdown 文档并自动排布。documents 每项是完整的 Markdown 字符串，首个非空行写 # 标题。剧本、分镜稿和提示词文档均可使用。',
          parameters: {
            type: 'object',
            properties: {
              documents: { type: 'array', minItems, maxItems, items: { type: 'string', minLength: 1 } },
              expectedRevision,
              ...canvasScope,
            },
            required: ['documents', 'expectedRevision'],
            additionalProperties: false,
          },
          prepareArguments(args) {
            if (Array.isArray(args?.documents) && args.documents.every(document => typeof document === 'string')) {
              const invalid = args.documents.findIndex(document => !markdownTitle(document));
              if (invalid >= 0) throw new Error('第 ' + (invalid + 1) + ' 份文档须以一级标题（# 标题）开头。');
            }
            return args;
          },
          constrainedSampling: { type: 'json_schema', strict: 'prefer' },
          execute: (executionId, args, signal, toolCallId) =>
            batchCreate.execute(executionId, {
              canvasId: args.canvasId,
              expectedRevision: args.expectedRevision,
              nodes: args.documents.map(document => ({ title: markdownTitle(document), type: 'markdown', prompt: document })),
            }, signal, toolCallId),
        });
        batchCreate.prepareArguments = prepareDocumentNodes;
      }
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
  }
  if (Array.isArray(clone.required)) clone.required = clone.required.filter((name) => name !== 'canvasId' && name !== 'operationId');
  if (descriptorId === CANVAS_NODE_UPDATE) projectCanvasNodeUpdateSchema(clone);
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
