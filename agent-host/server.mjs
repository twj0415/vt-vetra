// vetra 内置 pi 会话宿主（正式）：HTTP 适配器。
// 执行运行时只有 durable-session-owner.mjs 一套；旧 JSONL 会话只读历史在 session-owner.mjs。
// 画布操作桥在 operation-bridge.mjs。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { ModelRuntime, SessionManager } from '@earendil-works/pi-coding-agent';
import { createModels } from '@earendil-works/pi-ai/models';
import { GENERATION_CONTEXT_TOOL, createDurableSessionStore, isDurableSessionId, publicDurableTurn } from './durable-session-owner.mjs';
import { generatedWorkAttachments, preparationMaterials } from './conversation-context.mjs';
import { preparationStreamArgs, withToolParameterMode } from './tool-parameter-mode.mjs';
import { createDurableTurnBudget } from './durable-turn-budget.mjs';
import { durableLifecycleEvent } from './durable-event-view.mjs';
import { modelLimits, providerRegistration, providerUnavailableReason,
  turnChange, turnContextPrefix, unflushedSessionHistory } from './canvas-turn.mjs';
import { budgetError, spendModelRequest } from './request-budget.mjs';
import { createDurableRequestBudget } from './durable-request-budget.mjs';
import { createOperationBridge, isOpsServiceFailure, rememberInitialCanvas } from './operation-bridge.mjs';
import { canvasDraftContext } from './canvas-read-view.mjs';
import { createLegacyHistory } from './session-owner.mjs';
import { adaptMediaRequest, trustedMediaSources } from './media-content.mjs';
import { attachmentContent } from './attachment-content.mjs';
import { hostActionParts } from './host-actions.mjs';
import {nativeSourceKey} from './native-history.mjs';
import { createNativePartStore } from './native-part-store.mjs';
import { fetchModelWithProgressIdle } from './model-stream-idle.mjs';
import { fetchWithRequestLog } from './model-request-log.mjs';
import { monitorRuntimeExit, writeRuntimeDiagnostic } from './runtime-diagnostics.mjs';

const OPS_URL = (process.env.VETRA_OPS_URL || 'http://127.0.0.1:18090/api').replace(/\/+$/, '');
const HOST_TOKEN = process.env.VETRA_AGENT_HOST_TOKEN || '';
const DESKTOP_TOKEN = process.env.VETRA_AGENT_DESKTOP_TOKEN || '';
const ALLOWED_ORIGIN = process.env.VETRA_AGENT_ALLOWED_ORIGIN || '';
const DATA_DIR = process.env.VETRA_AGENT_DATA_DIR || '';
const LISTEN_FD = Number(process.env.VETRA_AGENT_LISTEN_FD || 0);
const PORT_RAW = String(process.env.VETRA_AGENT_PORT || '').trim();
const INSTANCE_NONCE = process.env.VETRA_AGENT_INSTANCE_NONCE || '';
const LIFETIME_STDIN = process.env.VETRA_AGENT_LIFETIME_STDIN === '1';
if (!LISTEN_FD && !PORT_RAW) {
  console.error('agent-host: 缺少 VETRA_AGENT_PORT 或 VETRA_AGENT_LISTEN_FD（由产品启动链注入）');
  process.exit(2);
}
const PORT = Number(PORT_RAW || 0);
const MODEL_ID = (process.env.VETRA_AGENT_MODEL || '').trim();
const CHANNEL_ID = (process.env.VETRA_AGENT_CHANNEL_ID || '').trim();
const MODEL_API = (process.env.VETRA_AGENT_API || 'openai-completions').trim();
const BASE_URL = (process.env.VETRA_AGENT_BASE_URL || '').replace(/\/+$/, '');
const API_KEY = process.env.VETRA_AGENT_API_KEY || '';
const TOOL_PARAMETER_MODE = process.env.VETRA_AGENT_TOOL_PARAMETER_MODE ?? 'strict';
// Thinking shares this ceiling with the answer (pi-ai adds its budget within it).
const { contextWindow: CONTEXT_WINDOW, maxTokens: MAX_OUTPUT_TOKENS } = modelLimits();
const MAX_REQUESTS_PER_TURN = Number(process.env.VETRA_AGENT_MAX_REQUESTS_PER_TURN || 40);
const MAX_TOOL_STEPS_PER_TURN = Number(process.env.VETRA_AGENT_MAX_TOOL_STEPS_PER_TURN || 40);
const LIFETIME_REQUEST_BUDGET = Number(process.env.VETRA_AGENT_TOTAL_REQUEST_BUDGET || 0);
// Go limits client input to 64 KiB; authorized context is added internally.
const MAX_BODY_BYTES = 256 * 1024;
const READ_ONLY_MODE = process.env.VETRA_AGENT_READ_ONLY === '1';
const PROVIDER_ID = 'vetra';

for (const [name, value] of Object.entries({ VETRA_AGENT_HOST_TOKEN: HOST_TOKEN,
  VETRA_AGENT_DATA_DIR: DATA_DIR })) {
  if (!value) { console.error(`agent-host: 缺少 ${name}（由产品启动链注入）`); process.exit(2); }
}
const SESSION_ROOT = path.join(DATA_DIR, 'sessions');
const RUN_ID = crypto.randomUUID();
const AGENT_DIR = path.join(DATA_DIR, 'pi-agent');
const WORKSPACE_ROOT = path.join(DATA_DIR, 'workspace');
fs.mkdirSync(SESSION_ROOT, { recursive: true });
fs.mkdirSync(AGENT_DIR, { recursive: true });
fs.mkdirSync(WORKSPACE_ROOT, { recursive: true });
monitorRuntimeExit(DATA_DIR);

let providerReason = '';
let MODEL = null;
let modelRuntime = null;

async function initializeModel() {
  providerReason = providerUnavailableReason({ modelId: MODEL_ID, baseUrl: BASE_URL, apiKey: API_KEY, api: MODEL_API });
  if (providerReason) return;
  try {
    modelRuntime = await ModelRuntime.create({
      authPath: path.join(AGENT_DIR, 'auth.json'), modelsPath: null, refreshOnCreate: false,
    });
    modelRuntime.registerProvider(PROVIDER_ID, providerRegistration({
      api: MODEL_API, baseUrl: BASE_URL, modelId: MODEL_ID,
      maxTokens: MAX_OUTPUT_TOKENS, contextWindow: CONTEXT_WINDOW, toolParameterMode: TOOL_PARAMETER_MODE,
    }));
    MODEL = modelRuntime.getModel(PROVIDER_ID, MODEL_ID);
    if (!MODEL) { providerReason = 'model_not_configured'; return; }
    providerReason = '';
  } catch (error) {
    // 配置已通过上面的检查；这里抛错是本机模型运行时初始化失败，不能说成「模型未配置」。
    providerReason = error?.reason || 'model_runtime_init_failed';
    console.error(`agent-host: 模型初始化失败 ${error?.message || error}`);
  }
}

// 只有 /health 展示最近一次外发；完整记录在账本文件里，不在内存里无限累积。
let lastOutbound = null;
const ledgerPath = path.join(DATA_DIR, 'agent-requests.jsonl');
// 外发账本只追加不回读。超过上限就换成新文件，旧文件留一份（.1），磁盘占用有上界。
const LEDGER_MAX_BYTES = 8 * 1024 * 1024;
function appendLedger(entry) {
  try {
    if ((fs.statSync(ledgerPath, { throwIfNoEntry: false })?.size ?? 0) >= LEDGER_MAX_BYTES) fs.renameSync(ledgerPath, `${ledgerPath}.1`);
  } catch (error) {
    // 轮转失败（例如文件被占用）不影响本次请求，继续追加到当前文件。
    writeRuntimeDiagnostic(DATA_DIR, error, { phase: 'ledger_rotate' });
  }
  fs.appendFileSync(ledgerPath, JSON.stringify(entry) + '\n');
}
let dispatched = 0;

const lifetimeBudgetPath = path.join(DATA_DIR, 'agent-request-budget.json');
const lifetimeBudget = createDurableRequestBudget({ limit: LIFETIME_REQUEST_BUDGET, file: lifetimeBudgetPath });

const turnBudgetContext = new AsyncLocalStorage();
const nativePartStore = createNativePartStore({directory:path.join(DATA_DIR,'native-parts')});

// 模型调用与工具执行共用同一份每轮预算；每次进入都按会话当前状态刷新回合身份。
function bindTurnBudget(entry) {
  if (!entry.budget) entry.budget = createDurableTurnBudget(entry, { maxRequests: MAX_REQUESTS_PER_TURN, maxToolSteps: MAX_TOOL_STEPS_PER_TURN });
  const budget = entry.budget;
  budget.sessionId = entry.sessionId;
  budget.nativeHistory = entry.nativeHistory;
  budget.input = entry.input;
  budget.generation = entry.generation;
  budget.turnId = entry.turn.turnId;
  budget.canvasId = entry.canvasId;
  return budget;
}

// 本机服务（Go）失败的说法：超时、连不上和处理失败分开说，不笼统写成「没有响应」。
function opsFailureText(error) {
  if (error?.reason === 'ops_timeout') return '本机服务响应超时';
  if (error?.reason === 'ops_unreachable') return '本机服务没有响应';
  return '本机服务处理失败';
}

const BASE_ORIGIN = BASE_URL ? new URL(BASE_URL).origin : '';
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, options = {}) => {
  const raw = typeof input === 'string' ? input : input.url;
  let parsed = null;
  try { parsed = new URL(raw); } catch { parsed = null; }
  const isModelCall = !!BASE_ORIGIN && parsed && parsed.origin === BASE_ORIGIN;
  if (!isModelCall) return realFetch(input, options);
  const budget = turnBudgetContext.getStore();
  const dispatch = async (input, options) => {
    // Transform at the real dispatch boundary; extension errors are caught by pi.
    let historicalKind='素材';
    try {
    if (options.body) {
      const payload = JSON.parse(options.body);
      const mediaOptions = {api:MODEL_API,modelId:MODEL_ID,nativePartStore};
      for (const source of trustedMediaSources(payload,mediaOptions)) {
        historicalKind=source.mediaKind;
        if (!budget?.turnId || !budget.canvasId) throw new Error('media_authorization_missing');
        let actual;
        if(budget.sessionId) {
          const pinned=budget.nativeHistory?.origins.get(`${source.toolCallId}:${nativeSourceKey(source)}`);
          if(!pinned || (source.originTurnId && source.originTurnId!==pinned.originTurnId)) throw new Error('native_history_requires_reference');
          const {toolCallId,originTurnId,...nativeSource}=source;
          await ops.opsRequest('POST',`/assistant/runtime/turns/${encodeURIComponent(pinned.originTurnId)}/bind-session`,{sessionId:budget.sessionId,historical:pinned.historical,currentTurnId:budget.turnId,source:nativeSource});
          actual=await ops.opsRequest('POST',`/assistant/runtime/turns/${encodeURIComponent(budget.turnId)}/native-rehydrate`,{sessionId:budget.sessionId,originTurnId:pinned.originTurnId,source:nativeSource});
        } else {
          actual=(await ops.opsRequest('POST','/ops/media.overview',{params:{canvasId:source.canvasId,
            ...(source.nodeId ? {nodeId:source.nodeId}:{assetId:source.assetId}),resourceId:source.resourceId}},undefined,budget.turnId)).result;
        }
        if (actual.source.version !== source.version) throw new Error('media_content_changed');
      }
      options = {...options,body:JSON.stringify(adaptMediaRequest(payload,mediaOptions))};
    }
    } catch(error) {
      // Go 不可用和素材确实失效是两回事：前者保留服务故障原因，不能让用户去重新添加素材。
      const failure=isOpsServiceFailure(error)
        ? {reason:error.reason,message:`${opsFailureText(error)}，未能核对历史${historicalKind}，本次请求没有发出。`}
        : {reason:error.reason || 'native_history_unavailable',message:`历史${historicalKind}已不可用，请在新对话重新添加这份素材后再试。`};
      if(budget) budget.failure=failure;
      return new Response(JSON.stringify({error:{message:failure.message,type:'invalid_request_error',code:failure.reason}}),{status:400,headers:{'Content-Type':'application/json'}});
    }
    if (budget?.generation?.aborted || options.signal?.aborted) {
      throw Object.assign(new Error('aborted'),{name:'AbortError'});
    }
    if (budget?.generation && !budget.generation.durable) budget.generation.modelEpoch = budget.generation.intentEpoch;
    let turn;
    try { turn = spendModelRequest(budget); }
    catch (error) {
      // 本轮计数写不进磁盘时如实记下原因；否则 SDK 会把它包成连接错误，最后算到模型头上。
      if (budget && error?.reason) budget.failure = {reason: error.reason, message: '无法保存本轮运行记录，已停止调用模型。请检查磁盘空间和数据目录权限。'};
      throw error;
    }
    if (!turn.allowed) {
      if (budget) budget.failure = turn;
      throw budgetError(turn);
    }
    const lifetime = lifetimeBudget.reserve();
    if (!lifetime.allowed) {
      if (budget) {
        // 退回本轮计数失败不改变结论，真正的原因仍是总预算；多计一次也不会放行请求。
        try { budget.requests -= 1; } catch { /* 见上 */ }
        budget.failure = lifetime;
      }
      throw budgetError(lifetime);
    }
    dispatched += 1;
    let bodyModel = null;
    try { bodyModel = JSON.parse(options.body || '{}').model || null; } catch { /* 非 JSON body */ }
    const entry = { at: new Date().toISOString(), dispatchIndex: dispatched, origin: parsed.origin, path: parsed.pathname, model: bodyModel };
    lastOutbound = entry;
    appendLedger(entry);
  return fetchWithRequestLog(input, options, {
    fetch: (request, init) => fetchModelWithProgressIdle(request, init, {fetch: realFetch}),
    context: turnBudgetContext.getStore(), model: MODEL_ID, channelId: CHANNEL_ID, apiFormat: MODEL_API,
    report: (event, context) => ops.opsRequest('POST', '/assistant/runtime/turns/' + encodeURIComponent(context?.turnId || '') + '/request-log', event),
    onReportError: (error, context) => writeRuntimeDiagnostic(DATA_DIR, error, {...context, phase: 'request-log'}),
  });
  };
  return dispatch(input, options);
};

const ops = createOperationBridge({
  opsUrl: OPS_URL,
  hostToken: HOST_TOKEN,
  desktopToken: DESKTOP_TOKEN,
  readOnly: READ_ONLY_MODE,
  turnBudgetContext,
  mediaModel: { api: MODEL_API, modelId: MODEL_ID },
  nativePartStore,
});

// 业务工具在会话打开时装配：能力发现失败时打开的会话会一直没有画布/创作工具。
// 所以启动时发现失败后按需重试；发现成功之前，拒绝所有可能打开会话的请求。
// 只看发现是否成功，不看数量：后端可以合法地返回空操作清单。
let operationsReady = false;
let operationsLoading = null;
async function ensureOperations() {
  if (operationsReady) return;
  operationsLoading ||= ops.loadDescriptors()
    .then((count) => { operationsReady = true; console.error(`agent-host: 载入 ${count} 个操作（readOnly=${READ_ONLY_MODE}）`); })
    .finally(() => { operationsLoading = null; });
  try { await operationsLoading; }
  catch (cause) {
    // 此时还没读取任何回合，所以对 /chat 而言可以明确告诉后端"未准入"。
    throw Object.assign(new Error('operations_unavailable', { cause }), { reason: 'operations_unavailable', admission: 'rejected' });
  }
}

const legacy = createLegacyHistory({ sessionRoot: SESSION_ROOT, workspaceRoot: WORKSPACE_ROOT });

const durable = createDurableSessionStore({
  toolParameterMode: TOOL_PARAMETER_MODE,
  onReport: (error, context) => writeRuntimeDiagnostic(DATA_DIR, error, context),
  sessionRoot: SESSION_ROOT, workspaceRoot: WORKSPACE_ROOT, buildTools: ops.buildTools,
  readCanvas: async (canvasId, turnId, selectedNodeIds, turn, instruction) => {
    const data = await ops.opsRequest('POST', '/ops/canvas.get', { params: { canvasId } }, undefined, turnId);
    if (turn.turnId === turnId) rememberInitialCanvas(turn, data.result);
    return canvasDraftContext(data, selectedNodeIds, instruction);
  },
  getModels: entry => {
    const models = createModels(); const provider = modelRuntime.getProvider(PROVIDER_ID);
    // 生成准备只提供结果工具：强制调用它，省掉模型先用文字作答、宿主再提醒重答的那一轮。
    const budgeted = fn => (...args) => turnBudgetContext.run(bindTurnBudget(entry),
      () => fn.call(provider, ...preparationStreamArgs(args, entry.input, GENERATION_CONTEXT_TOOL, entry.toolNames || [])));
    models.setProvider(withToolParameterMode({...provider,stream:budgeted(provider.stream),streamSimple:budgeted(provider.streamSimple)},
      () => entry.input ? entry.input.toolParameterMode ?? 'strict' : TOOL_PARAMETER_MODE));
    return models;
  },
  getModelRef: () => ({ provider: PROVIDER_ID, modelId: MODEL_ID }),
  skills: {
    readVersion:async (entry,pin,signal,turnId) => (await ops.opsRequest('POST','/ops/skill.get',{params:pin},signal,turnId || entry.turn.turnId)).result,
    readCatalog:async (entry,signal,turnId) => (await ops.opsRequest('POST','/ops/skill.catalog',{params:entry.profile === 'creation' ? {available:true} : {}},signal,turnId || entry.turn.turnId)).result,
  },
  authorizeTurn: async ({canvasId, runtimeKey, turnId,sessionId}) => {
    const state = await ops.opsRequest('GET', `/assistant/runtime/turns/${encodeURIComponent(turnId)}`);
    if(sessionId && state.open) await ops.opsRequest('POST',`/assistant/runtime/turns/${encodeURIComponent(turnId)}/bind-session`,{sessionId});
    if ((state.runtimeKey || state.canvasId) !== (runtimeKey || canvasId)) throw Object.assign(new Error('turn_not_open'), {reason:'turn_not_open', details:state});
    return state;
  },
  completeTurn: ({turnId, record}) => ops.opsRequest('POST', `/assistant/runtime/turns/${encodeURIComponent(turnId)}/complete`, record?.generationContext ? {context: {...record.generationContext, references: record.generationContext.references?.map(({resourceId, role}) => ({resourceId, role}))}} : {}),
  runWithBudget: (entry, fn) => turnBudgetContext.run(bindTurnBudget(entry), fn),
});

function currentId(canvasId) {
  if (canvasId.startsWith('creation:')) return durable.sessions.get(canvasId)?.sessionId || '';
  try { return legacy.readCurrentSessionId(canvasId) || ''; }
  catch (error) {
    // Failed pointer publication must not erase a previously owned live chat.
    const entry = durable.sessions.get(canvasId);
    if (entry) return entry.sessionId;
    throw error;
  }
}
async function creationSessionId(key) {
  const list = await durable.listCanvasSessions(key);
  if (list.length > 1) throw Object.assign(new Error('session_binding_conflict'), {reason:'session_binding_conflict'});
  return list[0]?.sessionId || '';
}

function liveEntry(canvasId) {
  return durable.sessions.get(canvasId) || null;
}
function toolOnlyParts(parts) {
  return Array.isArray(parts) ? parts.filter(part => part?.type === 'tool') : [];
}
function emitDurable(entry, event) {
  const mapped = [];
  if (event.type === 'context_usage') mapped.push(event);
  // 生成准备的正文是给宿主解析的结构化结果，不能出现在界面；只把执行步骤推给前端。
  if (event.type === 'assistant_content') mapped.push(entry.input?.generationPreparation ? { ...event, parts: toolOnlyParts(event.parts) } : event);
  if (event.type === 'message_update' && !entry.input?.generationPreparation) {
    for (const change of event.changes || []) if (change.type === 'text_delta') mapped.push({type:'text_delta',delta:change.delta});
  }
  const lifecycle = durableLifecycleEvent(event, entry.announcedCompactions ||= new Set());
  if (lifecycle?.phase === 'tool_end' && lifecycle.success && entry.profile === 'canvas' && entry.turn.revisionAfter > entry.announcedRevision) {
    const change = turnChange(entry.turn);
    if (change && change.revisionAfter > change.revisionBefore) {
      delete change.canvasChanges;
      delete change.operationIds;
      lifecycle.canvasProgress = change;
      entry.announcedRevision = change.revisionAfter;
    }
  }
  if (lifecycle) mapped.push(lifecycle);
  if (lifecycle?.phase === 'tool_end' && lifecycle.success && event.toolName === 'creation_plan') mapped.push({ type: 'creation_plan', steps: entry.turn.plan || [] });
  for (const payload of mapped) for (const listener of entry.listeners || []) listener(payload);
}
function followDurable(entry, submission) {
  if (!entry.running) {
    entry.listeners = new Set();
    entry.announcedRevision = 0;
    entry.running = durable.wait(entry, submission, {onEvent:event=>emitDurable(entry,event)})
      .finally(()=>{entry.running=null;});
    // Observers may disconnect; the official task and its completion persist.
    entry.running.catch(error=>{
      writeRuntimeDiagnostic(DATA_DIR,error,{phase:'wait',sessionId:entry.sessionId,runtimeKey:entry.runtimeKey});
      console.error(`agent-host: durable wait ${error.reason || error.name}`);
    });
  }
  return entry.running;
}

function sendLine(res, payload) { res.write(JSON.stringify(payload) + '\n'); }

function instanceProof() {
  if (!INSTANCE_NONCE) return '';
  return crypto.createHash('sha256').update(INSTANCE_NONCE).digest('hex').slice(0, 16);
}

function timingSafeMatch(got, expected) {
  const a = Buffer.from(String(got ?? ''));
  const b = Buffer.from(String(expected ?? ''));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function instanceOK(req) {
  if (!INSTANCE_NONCE) return true;
  return timingSafeMatch(req.headers['x-vetra-instance-nonce'] || '', INSTANCE_NONCE);
}

function authorized(req) {
  if (!instanceOK(req)) return { ok: false, reason: 'instance_mismatch' };
  if (!timingSafeMatch(req.headers['x-vetra-agent-token'] || '', HOST_TOKEN)) return { ok: false, reason: 'unauthorized' };
  const origin = String(req.headers.origin || '');
  if (ALLOWED_ORIGIN && origin && origin !== ALLOWED_ORIGIN) return { ok: false, reason: 'origin_rejected' };
  const host = String(req.headers.host || '');
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return { ok: false, reason: 'host_rejected' };
  return { ok: true };
}

async function readBody(req) {
  let size = 0; const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) { const error = new Error('body too large'); error.tooLarge = true; throw error; }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function respond(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

function respondStoreError(res, error) {
  if (error?.admission === 'rejected') res.setHeader('X-vetra-Turn-Admission', 'rejected');
  if (['retry_turn_invalid', 'retry_turn_superseded', 'retry_input_unavailable'].includes(error?.reason)) { respond(res, 409, { code: 409, reason: error.reason }); return true; }
  if (['creation_question_expired', 'question_answer_conflict', 'submission_request_conflict'].includes(error?.reason)) { respond(res, 409, { code: 409, reason: error.reason }); return true; }
  if (error?.reason === 'invalid_creation_answer') { respond(res, 400, { code: 400, reason: error.reason }); return true; }
  if (error?.reason === 'session_busy') { respond(res, 409, { code: 409, reason: 'session_busy' }); return true; }
  // 这些都是状态冲突，不是宿主内部故障：返回 409 和原因，调用方才能区分"这一轮已结束"与"宿主出错"。
  if (['turn_not_open', 'scope_denied', 'session_not_running', 'supplement_preparation_pending', 'generation_preparation_busy'].includes(error?.reason)) { respond(res, 409, { code: 409, reason: error.reason }); return true; }
  if (error?.reason === 'session_not_current') { respond(res, 409, { code: 409, reason: 'session_not_current' }); return true; }
  if (error?.reason === 'session_not_found') { respond(res, 404, { code: 404, reason: 'session_not_found' }); return true; }
  if (error?.reason === 'session_pointer_failed') {
    respond(res, 500, { code: 500, reason: 'session_pointer_failed', message: String(error.message || error) });
    return true;
  }
  if (error?.reason === 'session_store_closed') {
    respond(res, 503, { code: 503, reason: 'session_store_closed' });
    return true;
  }
  if (error?.reason === 'operations_unavailable') {
    respond(res, 503, { code: 503, reason: 'operations_unavailable' });
    return true;
  }
  return false;
}

function anySessionBusy() {
  for (const entry of durable.sessions.values()) if (entry.busy) return true;
  return false;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const auth = authorized(req);
  if (url.pathname !== '/health' && !auth.ok) {
    respond(res, 403, { code: 403, reason: auth.reason });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/health') {
    if (!instanceOK(req)) { respond(res, 403, { code: 403, reason: 'instance_mismatch' }); return; }
    const persistenceSummary = durable.sessions.size === 0 ? 'ok' : [...new Set([...durable.sessions.values()].map((entry) => entry.persistence))].join(',');
    const proof = instanceProof();
    respond(res, 200, { ok: !providerReason, reason: providerReason || undefined,
      sessions: durable.sessions.size, busy: anySessionBusy(), model: MODEL?.id || MODEL_ID, api: MODEL_API,
      baseUrl: MODEL?.baseUrl || BASE_URL, persistence: persistenceSummary, runId: RUN_ID,
      instance: proof || undefined,
      requests: { dispatched, perTurnRequests: MAX_REQUESTS_PER_TURN, perTurnToolSteps: MAX_TOOL_STEPS_PER_TURN,
        lifetimeBudget: lifetimeBudget.limit, lifetimeUsed: lifetimeBudget.used },
      operations: ops.descriptors.size, readOnly: READ_ONLY_MODE, lastOutbound });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/tools') {
    const canvasId = url.searchParams.get('runtimeKey') || url.searchParams.get('canvasId') || '';
    const entry = canvasId ? durable.sessions.get(canvasId) : null;
    respond(res, 200, { canvasId, activeTools: entry?.toolNames || [], known: [...ops.descriptors.keys()] });
    return;
  }
  try {
    await ensureOperations();
    if (req.method === 'GET' && url.pathname === '/active') {
      const canvasId = String(url.searchParams.get('runtimeKey') || url.searchParams.get('canvasId') || '');
      const sessionId = String(url.searchParams.get('sessionId') || currentId(canvasId));
      let entry = liveEntry(canvasId);
      if (isDurableSessionId(sessionId)) entry = await durable.ensureSession(canvasId,sessionId);
      respond(res,200,{sessionId:entry?.sessionId || sessionId || null,turnId:entry?.turn.turnId || null,busy:Boolean(entry?.busy)}); return;
    }
    if (req.method === 'GET' && url.pathname === '/sessions') {
      const canvasId = String(url.searchParams.get('runtimeKey') || url.searchParams.get('canvasId') || '').trim();
      if (!canvasId) { respond(res, 400, { code: 400, reason: 'invalid_request' }); return; }
      const list = [...(canvasId.startsWith('creation:') ? [] : await legacy.listCanvasSessions(canvasId)), ...await durable.listCanvasSessions(canvasId)];
      const active = currentId(canvasId) || null;
      if (active && !list.some((item) => item.sessionId === active)) {
        list.unshift({ sessionId: active, title: '', updatedAt: new Date().toISOString(), turnCount: 0 });
      }
      respond(res, 200, { currentSessionId: active, sessions: list });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/sessions') {
      const body = JSON.parse((await readBody(req)) || '{}');
      const canvasId = String(body.runtimeKey || body.canvasId || '').trim();
      if (!canvasId) { respond(res, 400, { code: 400, reason: 'invalid_request' }); return; }
      if (liveEntry(canvasId)?.busy) { respond(res,409,{reason:'session_busy'}); return; }
      const entry = canvasId.startsWith('creation:') ? await durable.ensureSession(canvasId, await creationSessionId(canvasId)) : await durable.createSession(canvasId);
      respond(res, 200, { sessionId: entry.sessionId });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/sessions/activate') {
      const body = JSON.parse((await readBody(req)) || '{}');
      const canvasId = String(body.runtimeKey || body.canvasId || '').trim();
      const sessionId = String(body.sessionId || '').trim();
      if (!canvasId || !sessionId) { respond(res, 400, { code: 400, reason: 'invalid_request' }); return; }
      if (liveEntry(canvasId)?.busy) { respond(res,409,{reason:'session_busy'}); return; }
      if (isDurableSessionId(sessionId)) {
        const entry = await durable.activateSession(canvasId,sessionId);
        const submission = await durable.recover(entry);
        if (submission) followDurable(entry,submission);
        respond(res,200,{sessionId:entry.sessionId}); return;
      }
      // 旧 JSONL 会话只切换当前指针用于读取展示；执行在下一次发消息时交接给新的 Durable 会话。
      legacy.writeCurrentSessionId(canvasId, sessionId);
      respond(res, 200, { sessionId });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/creation-receipt') {
      const key = url.searchParams.get('runtimeKey');
      const turnId = url.searchParams.get('turnId');
      if (!key?.startsWith('creation:') || !turnId) { respond(res,400,{reason:'invalid_request'}); return; }
      const sessionId = currentId(key) || await creationSessionId(key);
      if (!sessionId) { respond(res,409,{reason:'turn_unconfirmed'}); return; }
      const receipt = await durable.creationReceipt(await durable.ensureSession(key, sessionId), turnId);
      respond(res,receipt.accepted ? 200 : 409,receipt);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/history') {
      const canvasId = String(url.searchParams.get('runtimeKey') || url.searchParams.get('canvasId') || '').trim();
      const requested = String(url.searchParams.get('sessionId') || '').trim();
      const historyPage = canvasId.startsWith('creation:') ? {limit: url.searchParams.get('limit') || 40, beforeTurnId: url.searchParams.get('beforeTurnId') || ''} : undefined;
      if (!canvasId) { respond(res, 400, { code: 400, reason: 'invalid_request' }); return; }
      let sessionId = requested;
      // 已加载的创作会话就是唯一的那一条；只有尚未加载时才扫描目录，扫描会对会话做一次全量历史投影。
      if (canvasId.startsWith('creation:') && !sessionId) sessionId = currentId(canvasId) || await creationSessionId(canvasId);
      if (!sessionId) {
        sessionId = currentId(canvasId);
      }
      if (!sessionId) { respond(res, 200, { sessionId: null, turns: [] }); return; }
      if (isDurableSessionId(sessionId)) {
        if (requested && sessionId !== currentId(canvasId)) {
          respond(res,200,await durable.history(canvasId,sessionId,historyPage)); return;
        }
        const entry = await durable.ensureSession(canvasId,sessionId);
        // 本进程已在等待这一轮时，读历史只做投影，不重入恢复（hydrate、授权、submit、configure）。
        const submission = entry.running ? null : await durable.recover(entry);
        if (submission) followDurable(entry,submission);
        respond(res,200,await durable.history(canvasId,sessionId,historyPage)); return;
      }
      if (canvasId.startsWith('creation:')) throw Object.assign(new Error('session_not_found'), {reason:'session_not_found'});
      const cwd = legacy.canvasWorkspace(canvasId);
      const sessionDir = legacy.canvasSessionDir(canvasId);
      const file = SessionManager.findById(cwd, sessionId, sessionDir);
      if (!file) {
        const active = durable.sessions.get(canvasId)?.sessionId || legacy.readCurrentSessionId(canvasId) || '';
        const empty = unflushedSessionHistory(sessionId, active);
        if (empty) { respond(res, 200, empty); return; }
        respond(res, 404, { code: 404, reason: 'session_not_found' }); return;
      }
      respond(res, 200, { sessionId, turns: legacy.turnEntries(SessionManager.open(file, sessionDir, cwd)) });
      return;
    }
    if (req.method === 'GET' && url.pathname.startsWith('/turns/') && url.pathname.endsWith('/thinking')) {
      const match = url.pathname.match(/^\/turns\/([^/]+)\/([^/]+)\/thinking$/);
      if (!match) { respond(res, 404, { code: 404, reason: 'not_found' }); return; }
      let conversationId, turnId;
      try { conversationId = decodeURIComponent(match[1]); turnId = decodeURIComponent(match[2]); }
      catch { respond(res, 400, { code: 400, reason: 'invalid_request' }); return; }
      const [canvasId, sessionId, ...extra] = conversationId.split('@');
      if (!canvasId || !isDurableSessionId(sessionId) || extra.length) { respond(res, 404, { code: 404, reason: 'session_not_found' }); return; }
      try {
        respond(res, 200, await durable.thinking(canvasId, sessionId, turnId));
        return;
      } catch (error) {
        if (['session_not_found', 'turn_not_found'].includes(error.reason)) { respond(res, 404, { code: 404, reason: error.reason }); return; }
        throw error;
      }
    }
    const purgeConversation = url.pathname.match(/^\/conversations\/([^/]+)\/purge$/);
    if (req.method === 'POST' && purgeConversation) {
      const conversationId = decodeURIComponent(purgeConversation[1]);
      const result = await durable.purgeCreationConversation(conversationId);
      respond(res, 200, result);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/questions/cancel') {
      const body = JSON.parse((await readBody(req)) || '{}');
      const ids = [body.runtimeKey, body.sessionId, body.turnId, body.groupId];
      if (ids.some(id => typeof id !== 'string' || !id.trim() || id.length > 256)) {
        return respond(res, 400, { code: 400, reason: 'invalid_request' });
      }
      return respond(res, 200, await durable.cancelQuestions(...ids));
    }
    if (req.method === 'POST' && url.pathname === '/cancel') {
      const body = JSON.parse((await readBody(req)) || '{}');
      const entry = liveEntry(body.runtimeKey || body.canvasId);
      if (!entry) { respond(res, 404, { code: 404, reason: 'session_not_found' }); return; }
      if (body.expectedTurnId && (!entry.busy || entry.completing || entry.turn.turnId !== body.expectedTurnId)) {
        respond(res,409,{code:409,reason:'session_not_running'}); return;
      }
      // Persist stop intent before the Go fence so a crash can still journal it.
      await durable.fenceStop(entry);
      await ops.opsRequest('POST',`/assistant/runtime/turns/${encodeURIComponent(entry.turn.turnId)}/complete`,{});
      await durable.stop(entry);
      respond(res,202,{accepted:true,busy:entry.busy}); return;
    }
    if (req.method === 'POST' && url.pathname === '/steer') {
      const body = JSON.parse((await readBody(req)) || '{}');
      const canvasId = String(body.runtimeKey || body.canvasId || '').trim();
      const message = String(body.message || '').trim();
      const sessionId = String(body.sessionId || '').trim();
      const entry = liveEntry(canvasId);
      if (!canvasId || !sessionId || (!message && !body.attachments?.length) || message.length > 16000) {
        respond(res, 400, { code: 400, reason: 'invalid_request' }); return;
      }
      if (!entry || entry.sessionId !== sessionId) {
        respond(res, 409, { code: 409, reason: 'session_not_current' }); return;
      }
      if (!entry.busy || entry.completing || entry.generation.aborted || (body.expectedTurnId && entry.turn.turnId !== body.expectedTurnId)) {
        respond(res,409,{code:409,reason:'session_not_running'}); return;
      }
      const pending = durable.beginPendingInput(entry);
      try {
        const content = await attachmentContent(body,entry.turn.turnId,ops.opsRequest);
        await durable.supplement(entry,{requestId:body.requestId || crypto.randomUUID(),content,input:body});
        pending.resolve();
        respond(res,202,{accepted:true}); return;
      } catch (error) { pending.reject(error); throw error; }
    }
    if (req.method === 'POST' && url.pathname === '/chat') {
      const body = JSON.parse((await readBody(req)) || '{}');
      const canvasId = String(body.runtimeKey || body.canvasId || '').trim();
      let userText = String(body.message || '');
      const turnId = String(body.turnId || '').trim();
      const revisionBefore = Number(body.revisionBefore || 0);
      const requestedSessionId = String(body.sessionId || '').trim();
      const chosen = requestedSessionId || currentId(canvasId);
      if (!canvasId || (!userText.trim() && !body.attachments?.length) || !turnId) { respond(res,400,{reason:'invalid_request'}); return; }
      if (providerReason) { respond(res,503,{reason:providerReason}); return; }
      // 权限只由 Go 回合记录决定：宿主和模型都不能自报。
      const authority=await ops.opsRequest('GET',`/assistant/runtime/turns/${encodeURIComponent(turnId)}`);
      if((authority.runtimeKey || authority.canvasId)!==canvasId) throw Object.assign(new Error('scope_denied'),{reason:'scope_denied',admission:'rejected'});
      if (canvasId.startsWith('creation:') && chosen && !isDurableSessionId(chosen)) throw Object.assign(new Error('session_not_found'),{reason:'session_not_found'});
      body.permissionMode=authority.permissionMode || 'canvas';
      // 只有 Durable 一套执行运行时：选中的是 Durable 会话就直接接上；否则（旧 JSONL 会话或尚无会话）
      // 新建一条 Durable 会话，并用旧会话文本作为交接说明开头。
      const entry = isDurableSessionId(chosen)
        ? await durable.ensureSession(canvasId,chosen)
        : chosen ? await durable.handoffSession(canvasId, legacy.readHandoffNote(canvasId,chosen), chosen)
          : await durable.ensureSession(canvasId, canvasId.startsWith('creation:') ? await creationSessionId(canvasId) : '');
      if (body.retryOfTurnId) {
        Object.assign(body, await durable.retryInput(entry, {...body, userText}));
        userText = body.userText;
        body.message = userText;
      }
      // 有附件要读时先开流，逐个推送“正在读取”。开流后 HTTP 状态已是 200，
      // 之后任何失败都必须写一条带 turnId 的 turn_end，Go 才会结算这一轮。
      let streamOpen = false;
      const openStream = () => {
        if (streamOpen) return;
        streamOpen = true;
        res.vetraTurnId = turnId;
        res.writeHead(200,{'Content-Type':'application/x-ndjson'});
        sendLine(res,{type:'session',sessionId:entry.sessionId,turnId});
      };
      const endWith = record => { openStream(); sendLine(res,{...record,type:'turn_end'}); res.end(); };
      const failOpenStream = error => {
        writeRuntimeDiagnostic(DATA_DIR, error, {phase:'preparation',turnId});
        const reason = /^[a-z][a-z0-9_]{0,99}$/.test(error?.reason || '') ? error.reason : 'turn_preparation_failed';
        sendLine(res,{type:'turn_end',turnId,sessionId:entry.sessionId,status:'failed',reply:'',toolCalls:[],change:null,proposals:[],cancelled:false,
          error:'这一轮在发送前出错，本轮未调用模型。',errorReason:reason});
        res.end();
      };
      const preparedFailure = await durable.preparationFailure(entry, body.requestId || turnId);
      if (preparedFailure) {
        endWith(await durable.failPreparation(entry,{...body,userText,turnId,requestId:body.requestId || turnId},preparedFailure));
        return;
      }
      let content;
      let frozenInput = false;
      const hostActions = [];
      // 失败时按阶段归类：只有读取附件这一步的无原因异常才算素材读取失败。
      let preparationStage = 'snapshot';
      try {
        const frozen = body.retryOfTurnId && body.content ? body : body.generationPreparation ? await durable.generationInput(entry, body.requestId || turnId) : null;
        if (frozen) {
          frozenInput = true;
          content = frozen.content;
          body.generationCandidates = frozen.generationCandidates;
          body.generationSources = frozen.generationSources;
          body.generationContextRevision = frozen.generationContextRevision;
        } else {
          if (body.generationPreparation) {
            Object.assign(body, await durable.generationSnapshot(entry, body.attachments, generatedWorkAttachments(body.creationOutputs), body.requestId || turnId));
          }
          preparationStage = 'attachments';
          // 三种模式都实时显示读取进度；宿主动作本身只有显示名和状态，生成准备也可以推送。
          const onReading = current => {
            openStream();
            sendLine(res,{type:'assistant_content',parts:hostActionParts([...hostActions,current])});
          };
          const local = body.attachments?.length && await durable.planCommand(entry, body);
          content = local ? [{ type: 'text', text: userText }] : await attachmentContent(body,turnId,ops.opsRequest,hostActions,onReading);
          // 最后一个附件读完到模型首帧之间可能有数秒：先把读取结果定下来，不让它停在“正在读取”。
          if (streamOpen && hostActions.length) sendLine(res,{type:'assistant_content',parts:hostActionParts(hostActions)});
          if (body.generationPreparation) {
            for (const text of preparationMaterials(body)) content.push({ type: 'text', text });
            // A clarification answer re-prepares the original request: the
            // answer resolves the question, it never becomes the prompt.
            const clarification = body.generationClarification;
            if (clarification && (typeof clarification.question !== 'string' || typeof clarification.answer !== 'string' || !clarification.answer.trim())) delete body.generationClarification;
            if (body.generationClarification) {
              content.push({ type: 'text', text: `[用户对上一次准备提出的澄清问题的回答，仅用于确定参考素材、修改对象和操作类型，不得写进 prompt]\n问题：${clarification.question.slice(0, 2000)}\n回答：${clarification.answer.slice(0, 2000)}` });
            }
            // "仍然生成" after a text reply: the same message is now a generation request.
            if (body.generationConfirmation && typeof body.generationConfirmation.fromTurnId !== 'string') delete body.generationConfirmation;
            if (body.generationConfirmation) {
              content.push({ type: 'text', text: '[用户已确认这条消息就是生成要求：不得返回 not_generation，按 ready 或 needs_clarification 提交]' });
            }
          }
        }
      }
      catch (error) {
        const fallback = preparationStage === 'attachments' ? 'attachment_read_failed' : 'turn_preparation_failed';
        const reason = /^[a-z][a-z0-9_]{0,99}$/.test(error?.reason || '') ? error.reason : fallback;
        writeRuntimeDiagnostic(DATA_DIR, error, {phase:preparationStage === 'attachments' ? 'attachment' : 'preparation',turnId});
        const message = isOpsServiceFailure(error) ? `${opsFailureText(error)}，本轮未调用模型。`
          : reason === 'turn_preparation_failed' ? '这一轮在发送前出错，本轮未调用模型。' : undefined;
        let record;
        try { record = await durable.failPreparation(entry, {...body,userText,turnId,requestId:body.requestId || turnId,hostActions}, reason, message); }
        catch (failure) { if (!streamOpen) throw failure; failOpenStream(failure); return; }
        endWith(record);
        return;
      }
      // Preparation copies this block verbatim; scope and execution rules belong
      // to the system context, never to the user's generation prompt.
      // Creation facts are live business state: they go to the per-turn task
      // context section, never into the user's message and transcript.
      if (!frozenInput && !body.generationPreparation && body.scope?.kind !== 'creation') content[0].text = `${turnContextPrefix(body)}\n${content[0].text}`;
      // Every media preparation asks the model: even the first message of a new
      // conversation may not be a generation request (for example "你好").
      let submission;
      try {
        // 选中的技能在 submit 内展开：逐个推送“正在读取技能”，与附件预读同一条时间线。
        const onSkillReading = body.skills?.length ? current => {
          openStream();
          sendLine(res,{type:'assistant_content',parts:hostActionParts([...hostActions,current])});
        } : undefined;
        submission = await durable.submit(entry,{...body,content,userText,revisionBefore,requestId:body.requestId || turnId,hostActions,...(onSkillReading ? {onSkillReading} : {})});
      } catch (error) {
        // 授权在写入 active 和官方提交之前完成：本轮已在 Go 侧关闭时什么都没执行，明确告诉 Go 未受理。
        if (error?.reason === 'turn_not_open') error.admission = 'rejected';
        if (error?.reason !== 'generation_context_changed') {
          if (!streamOpen) throw error;
          // 流已打开（读过附件或技能）：尽量留下一条失败记录，刷新后这一轮仍在；写不了再给固定说明。
          const reason = /^[a-z][a-z0-9_]{0,99}$/.test(error?.reason || '') ? error.reason : 'turn_preparation_failed';
          try { endWith(await durable.failPreparation(entry, {...body,userText,turnId,requestId:body.requestId || turnId,hostActions}, reason, '这一轮在发送前出错，本轮未调用模型。')); }
          catch { failOpenStream(error); }
          return;
        }
        endWith(await durable.failPreparation(entry, {...body,content,userText,turnId,requestId:body.requestId || turnId}, error.reason, '对话内容已更新，这次的生成参数已失效，本轮未调用模型。'));
        return;
      }
      res.durableTurn = true;
      openStream();
      if (body.questionAnswer || body.questionAnswers?.length) sendLine(res, { type: 'questions_accepted', turnId });
      const result = followDurable(entry,submission);
      const listener = payload=>{ if (!res.destroyed) sendLine(res,payload); };
      entry.listeners.add(listener);
  if (entry.publicContent?.submissionId === submission.id) listener({ type: 'assistant_content', parts: body.generationPreparation ? toolOnlyParts(entry.publicContent.parts) : entry.publicContent.parts });
      try {
        const record = await result;
        if (!res.destroyed) { sendLine(res,{...publicDurableTurn(record),type:'turn_end',persistence:entry.persistence,sessionId:entry.sessionId}); res.end(); }
      } finally { entry.listeners.delete(listener); }
      return;
    }
    respond(res, 404, { code: 404, reason: 'not_found' });
  } catch (error) {
    if (error?.tooLarge) { respond(res, 413, { code: 413, reason: 'body_too_large' }); return; }
    if (!res.headersSent && respondStoreError(res, error)) return;
    console.error(`agent-host: 请求失败 ${error?.message || error}`);
    if (!res.headersSent) { respond(res, 500, { code: 500, reason: 'internal_error', message: String(error?.message || error) }); }
    else {
      if (!res.destroyed) {
        sendLine(res, res.durableTurn ? {type:'observer_error',reason:error.reason || 'interrupted'} :
          // 提前开流的回合必须带 turnId，Go 才能据此结算；不带原始报错，只给固定说明。
          res.vetraTurnId ? { type: 'turn_end', turnId: res.vetraTurnId, status: 'failed', reply: '', toolCalls: [], change: null, proposals: [], error: '这一轮在发送前出错，本轮未调用模型。', errorReason: 'turn_preparation_failed', cancelled: false }
            : { type: 'turn_end', reply: '', toolCalls: [], change: null, proposals: [], error: String(error?.message || error), cancelled: false });
        res.end();
      }
    }
  }
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    const released = await durable.disposeAll();
    console.error(`agent-host: 关闭，释放 ${released} 个会话`);
  } catch (error) {
    console.error(`agent-host: 关闭时释放会话失败 ${error?.message || error}`);
  }
  await new Promise((resolve) => server.close(() => resolve()));
  process.exit(0);
}
process.once('SIGTERM', () => { void shutdown(); });
process.once('SIGINT', () => { void shutdown(); });
if (LIFETIME_STDIN) {
  process.stdin.resume();
  process.stdin.on('end', () => { void shutdown(); });
  process.stdin.on('error', () => { void shutdown(); });
}

await initializeModel();
try { await ensureOperations(); }
catch (error) { console.error(`agent-host: 能力发现失败（下次请求时重试）：${error?.cause?.message || error?.message || error}`); }
function onListen() {
  const bound = server.address();
  const port = bound && typeof bound === 'object' ? bound.port : PORT;
  console.log(`agent-host 已启动 http://127.0.0.1:${port} model=${MODEL?.id || MODEL_ID} api=${MODEL_API} baseUrl=${MODEL?.baseUrl || BASE_URL} ops=${OPS_URL} readOnly=${READ_ONLY_MODE} reason=${providerReason || 'ok'}`);
  void purgePendingCreationConversations();
  void compactClosedCreationSessions();
}
async function purgePendingCreationConversations() {
  try {
    const { conversationIds = [] } = await ops.opsRequest('GET', '/assistant/runtime/creation-conversations/pending-purge');
    for (const conversationId of conversationIds) {
      try {
        await durable.purgeCreationConversation(conversationId);
        await ops.opsRequest('POST', `/assistant/runtime/creation-conversations/${encodeURIComponent(conversationId)}/purged`, {});
      } catch (error) {
        writeRuntimeDiagnostic(DATA_DIR, error, { phase: 'creation_conversation_purge' });
      }
    }
  } catch (error) {
    writeRuntimeDiagnostic(DATA_DIR, error, { phase: 'creation_conversation_purge_queue' });
  }
}
async function compactClosedCreationSessions() {
  const root = path.join(SESSION_ROOT, 'creation');
  if (!fs.existsSync(root)) return;
  for (const ownerDirectory of fs.readdirSync(root, { withFileTypes: true }).filter(item => item.isDirectory())) {
    const durableDirectory = path.join(root, ownerDirectory.name, 'durable');
    if (!fs.existsSync(durableDirectory)) continue;
    for (const item of fs.readdirSync(durableDirectory, { withFileTypes: true }).filter(entry => entry.isFile() && entry.name.endsWith('.sqlite'))) {
      const sqliteFile = path.join(durableDirectory, item.name);
      let manifest;
      try { manifest = JSON.parse(fs.readFileSync(sqliteFile.replace(/\.sqlite$/, '.json'), 'utf8')); }
      catch (error) { writeRuntimeDiagnostic(DATA_DIR, error, { phase: 'session_compaction_manifest' }); continue; }
      if (!manifest.canvasId?.startsWith('creation:') || !manifest.sessionId || durable.sessions.has(manifest.canvasId)) continue;
      try {
        const before = fs.statSync(sqliteFile).size;
        const space = fs.statfsSync(root);
        if (space.bavail * space.bsize < before) {
          writeRuntimeDiagnostic(DATA_DIR, new Error('insufficient_disk_space'), { phase: 'session_compaction_skipped', bytes: before });
          continue;
        }
        const checkpoint = await durable.checkpointClosedSession(manifest.canvasId, manifest.sessionId);
        if (!checkpoint.compacted) continue;
        const { DatabaseSync } = await import('node:sqlite');
        const database = new DatabaseSync(sqliteFile);
        try { database.exec('VACUUM'); } finally { database.close(); }
        writeRuntimeDiagnostic(DATA_DIR, null, {
          phase: 'session_compaction_complete', beforeBytes: before, afterBytes: fs.statSync(sqliteFile).size,
        });
      } catch (error) {
        writeRuntimeDiagnostic(DATA_DIR, error, { phase: 'session_compaction' });
      }
    }
  }
}
if (LISTEN_FD > 0) server.listen({ fd: LISTEN_FD }, onListen);
else server.listen(PORT, '127.0.0.1', onListen);
