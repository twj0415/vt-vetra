// New conversations have one official Durable owner. Legacy JSONL sessions are
// deliberately never imported or run here. Go remains the business authority.
import fs from 'node:fs';
import {officialNativeHistory} from './native-history.mjs';
import { compactionSettings, createContextRuntime } from './context-runtime.mjs';
import { contextUsage } from './context-usage.mjs';
import { MODEL_SDK_TIMEOUT_MS } from './model-stream-idle.mjs';
import { createDurableContentView, durableContentParts, durableThinkingParts } from './durable-event-view.mjs';
import { hostAction, hostActionParts } from './host-actions.mjs';
import path from 'node:path';
import crypto from 'node:crypto';
import { BACKGROUND_CONTEXT, withAbortSignal } from '@earendil-works/chord/context';
import { Harness, createRegistry, defineDoc, defineExtension, defineTool, watchEvents,
  GenerationTask, hook, section } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { canvasKey } from './session-owner.mjs';
import { canvasReadSnapshot, newTurnAccumulator, resetTurnAccumulator, turnChange, sessionTitle } from './canvas-turn.mjs';
import { batchReceiptReply, canvasCommand, commandReply } from './canvas-command.mjs';
import { toolOutcome } from './tool-display.mjs';
import { assembleContext, projectCanvasHistory, taskContext, usageDifference } from './context-assembly.mjs';
import { requireContextSource } from './context-policy.mjs';
import { GENERATION_CONTEXT_NUDGE, generationCandidates, parseGenerationContext, projectPreparationHistory, resolveGenerationSubmission } from './conversation-context.mjs';
import { failedInputTexts, projectFailedInputs } from './failed-inputs.mjs';
import { sourceText } from './context-continuity.mjs';
import { CREATION_QUESTION_PARAMETERS, creationQuestionGroup, validateCreationAnswers } from './creation-question.mjs';
import { CREATION_PLAN_PARAMETERS, creationPlan } from './creation-plan.mjs';
import { GENERATION_PROPOSE_PARAMETERS, generationProposal } from './generation-proposal.mjs';
import { createCreationImagePartStore } from './creation-image-parts.mjs';
import { toolParameterMode as validateToolParameterMode, generationContextSamplingFailure } from './tool-parameter-mode.mjs';
import { SKILL_LOAD_PARAMETERS, createSkillCatalogSection, expandSkillContent, loadPinnedSkills, loadedSkillRecord,
  normalizeSkillCatalog, sameSkillPin, skillsToLoad } from './skill-resource.mjs';
import { newSkillRouting, assertSkillRoute, skillStage, SKILL_USE_PARAMETERS } from './skill-routing.mjs';
import { DEFAULT_PERMISSION_MODE, DEFAULT_THINKING_LEVEL, PERMISSION_MODES, THINKING_LEVELS, turnAgentConfig, skillRoutingMode } from './agent-config.mjs';

// On-disk format tag written into manifests and host state since 1.0.4; not the
// package version. Changing it rejects every existing session as mismatched.
export const DURABLE_VERSION = '1.0.4';
// A session document keeps only its current value once a base is written; without a
// checkpoint every delta stays in SQLite for the life of the conversation.
export const HOST_STATE_CHECKPOINT_DELTAS = 64;
const STATE = defineDoc({ kind: 'vetra.host', version: 1, scope: 'session',
  initial: () => ({ version: DURABLE_VERSION, canvasId: '', sessionId: '', active: null, turns: [], loadedSkills: [] }),
  checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= HOST_STATE_CHECKPOINT_DELTAS });
// Turn state only the host writes. A new admission never inherits these from
// the caller's input: a forged `result` would otherwise become the settled
// receipt, and a forged candidate would end preparation without the model.
const HOST_OWNED_TURN_KEYS = ['result', 'submissionId', 'status', 'completedAt', 'generationContext', 'generationContextCandidate',
  'generationContextRejections', 'supplementIds', 'supplementContents', 'contextError', 'contextSnapshot', 'contextReport',
  'compactionReport', 'workState', 'closedByAuthority', 'localCommand'];
export const GENERATION_CONTEXT_TOOL = 'generation_context_submit';
const GENERATION_CONTEXT_PARAMETERS = {
  type: 'object', additionalProperties: false,
  properties: {
    status: { type: 'string', enum: ['ready', 'needs_clarification', 'not_generation'] },
    operation: { type: 'string', enum: ['create', 'edit', 'reference', 'none'] },
    prompt: { type: 'string' },
    constraints: { type: 'array', items: { type: 'integer' } },
    references: { type: 'array', items: { type: 'object', additionalProperties: false,
      properties: { resourceId: { type: 'string' }, role: { type: 'string', enum: ['edit-target', 'identity', 'style', 'composition', 'first-frame', 'last-frame', 'motion', 'audio'] } }, required: ['resourceId', 'role'] } },
    question: { type: 'string' },
    reply: { type: 'string' },
  },
  required: ['status', 'operation', 'prompt', 'constraints', 'references', 'question', 'reply'],
};
// Strict schemas require every property, so the polish style gets its own schema.
const GENERATION_CONTEXT_POLISH_PARAMETERS = {
  ...GENERATION_CONTEXT_PARAMETERS,
  properties: { ...GENERATION_CONTEXT_PARAMETERS.properties, polishedPrompt: { type: 'string' } },
  required: [...GENERATION_CONTEXT_PARAMETERS.required, 'polishedPrompt'],
};
const promptStyleOf = input => input?.generationPreparation === 'image' && input?.generationPreferences?.promptStyle === 'polish' ? 'polish' : 'direct';
// Submissions per preparation turn, the first included; later ones are corrections.
const GENERATION_CONTEXT_ATTEMPTS = 3;
const GENERATION_CONTEXT_HINTS = {
  generation_context_invalid: 'status/prompt/references 等字段缺失或类型错误',
  generation_context_invalid_reference: 'references 中有不在资源清单内、角色无效或重复的 resourceId',
  generation_context_video_selection: '视频参考须包含本轮选中的全部媒体素材，按附件顺序引用。文生视频请使用 create 并清空 references。',
  generation_context_incompatible_reference: '参考素材类型与角色或本轮媒介不匹配（图片模式只能用图片，且不能用首尾帧）',
  generation_context_ambiguous_reference: 'edit-target、first-frame、last-frame 各最多一个',
  generation_context_invalid_operation: 'operation 与 references 不一致：create 不带参考；edit 恰好一个 edit-target 且仅限图片；reference 至少一个参考且不能有 edit-target',
  generation_context_invalid_constraints: 'constraints 只能填写 generationSources 中的片段编号，且不能重复；宿主会按编号恢复原文',
  generation_context_too_large: '合成后的提示词过长，请减少继承约束',
  generation_context_confirmed: '用户已确认这条消息就是生成要求，不能返回 not_generation，请按 ready 或 needs_clarification 提交',
};
function preparationInput(active) {
  return {
    rawPrompt: String(active.userText || '').replace(/@\[skill:[^\]]+\]/g, ''), sources: active.generationSources || [],
    historyRevision: active.generationContextRevision, promptStyle: promptStyleOf(active), confirmed: Boolean(active.generationConfirmation),
    videoIntent: active.generationPreferences?.options?.videoIntent, attachments: active.attachments,
  };
}
// The root agent's reasoning level; budgets follow pi-ai's DEFAULT_THINKING_BUDGETS.
export function agentThinkingLevel(env = process.env) {
  const value = String(env.VETRA_AGENT_THINKING || '').trim().toLowerCase();
  return THINKING_LEVELS.includes(value) ? value : DEFAULT_THINKING_LEVEL;
}
const CTX = BACKGROUND_CONTEXT;
const supplementMarker = (id) => `[VETRA_INPUT:${id}]`;
function supplementContent(id, content) {
  return [{ type: 'text', text: supplementMarker(id) }, ...(typeof content === 'string' ? [{ type: 'text', text: content }] : content)];
}
const idPattern = /^durable:([a-f0-9-]{36})$/;
const fail = (reason) => Object.assign(new Error(reason), { reason });
export const isDurableSessionId = (id) => idPattern.test(String(id || ''));
export function projectRetryTurns(turns) {
  const result = [], positions = new Map();
  for (const turn of turns) {
    const id = turn.logicalTurnId || turn.turnId;
    const index = positions.get(id);
    if (index === undefined) { positions.set(id, result.length); result.push(turn); }
    else result[index] = { ...turn, createdAt: result[index].createdAt };
  }
  return result;
}
/** questionAnswers is a grouped submission; questionAnswer stays the single-answer form. */
export function turnAnswers(input) {
  return Array.isArray(input?.questionAnswers) && input.questionAnswers.length ? input.questionAnswers : input?.questionAnswer ? [input.questionAnswer] : [];
}
export function durableRetryInput(turns, input) {
  const { retrySkillRouting, retryLoadedSkills, ...publicInput } = input;
  input = publicInput;
  if (!input.retryOfTurnId) return input;
  const original = turns.find(turn => turn.turnId === input.retryOfTurnId);
  if (!original || (!original.error && !original.cancelled)) throw fail('retry_turn_invalid');
  const logicalTurnId = original.logicalTurnId || original.turnId;
  const latest = turns.filter(turn => (turn.logicalTurnId || turn.turnId) === logicalTurnId).at(-1);
  if (latest.turnId !== original.turnId && latest.requestId !== (input.requestId || input.turnId)) throw fail('retry_turn_superseded');
  const frozen = original.retryInput || original.generationInput;
  if (!frozen?.content && (original.supplements?.length || original.supplementInputs?.length)) throw fail('retry_input_unavailable');
  // Older receipts can still retry their original user input; never invent a replacement prompt.
  return Object.fromEntries(Object.entries({ ...input, logicalTurnId, createdAt: original.createdAt,
    userText: original.userText, attachments: original.attachments || [], skills: original.skills || [],
    references: original.references || [], selectedNodeIds: original.selectedNodeIds || [], referenceLabels: original.referenceLabels,
    permissionMode: original.permissionMode, modelRef: original.modelRef, questionAnswer: original.questionAnswer, questionAnswers: original.questionAnswers, workItemId: original.workItemId,
    agentConfig: turnAgentConfig(original.agentConfig), skillMode: original.skillMode || 'default',
    generationPreparation: original.generationPreparation, generationPreferences: original.generationPreferences, generationConfirmation: original.generationConfirmation,
    retrySkillRouting: original.skillRouting, retryLoadedSkills: original.loadedSkills,
    supplements: original.supplements || [], supplementInputs: original.supplementInputs || [],
    ...(frozen?.content ? { content: frozen.content, generationCandidates: frozen.generationCandidates || [], generationSources: frozen.generationSources || [], generationContextRevision: frozen.generationContextRevision || '',
      ...(frozen.submittedContent ? { submittedContent: frozen.submittedContent } : {}) } : {}) }).filter(([, value]) => value !== undefined));
}
export function durableHistoryPage(turns, {limit = 40, beforeTurnId = ''} = {}) {
  turns = projectRetryTurns(turns);
  const size = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 40));
  const end = beforeTurnId ? turns.findIndex(turn => turn.turnId === beforeTurnId || turn.logicalTurnId === beforeTurnId) : turns.length;
  if (end < 0) throw fail('history_cursor_not_found');
  const start = Math.max(0, end - size);
  return {turns: turns.slice(start, end), hasMore: start > 0, nextBefore: start > 0 ? turns[start].logicalTurnId || turns[start].turnId : null};
}
export function durableToolReplay(tool) {
  return tool.replay === 'safe' ? 'safe' : 'unsafe';
}
function publicLoadedSkills(records = []) {
  return records.map(({ skillId, versionId, contentHash, name, version, source, turnId }) => ({
    skillId, versionId, contentHash, skillName: name, version, source, turnId,
  }));
}
export function publicDurableTurn(active, running = false) {
  if (!active) return null;
  const keys = ['permissionMode','agentConfig', 'skillMode', 'turnId', 'logicalTurnId', 'retryOfTurnId', 'requestId', 'submissionId', 'userText', 'selectedNodeIds', 'attachments', 'skills',
    'references', 'referenceLabels', 'supplements', 'supplementInputs', 'createdAt', 'attemptStartedAt', 'completedAt', 'reply', 'contentParts', 'toolCalls', 'change', 'proposals',
    'cancelled', 'error', 'errorReason', 'sessionId', 'status', 'generationProposals', 'generationClarification', 'generationConfirmation', 'questions', 'questionAnswer', 'questionAnswers', 'plan', 'loadedSkills', 'skillRouting', 'professionals', 'contextReport', 'generationPreparation', 'generationPreferences', 'generationContext', 'toolParameterMode', 'workItemId', 'contextSnapshot', 'workState', 'compactionReport', 'hostActions'];
  const result = Object.fromEntries([...keys, 'contextUsage'].filter((key) => active[key] !== undefined).map((key) => [key, active[key]]));
  const publicSnapshot = ({canonicalJSON, ...metadata}) => metadata;
  if (result.contextSnapshot) result.contextSnapshot = publicSnapshot(result.contextSnapshot);
  if (result.generationContext?.contextSnapshot) result.generationContext = {...result.generationContext, contextSnapshot: publicSnapshot(result.generationContext.contextSnapshot)};
  if (running) { delete result.toolCalls; result.status = 'running'; if (active.effects?.plan) result.plan = active.effects.plan; if (active.effects?.generationProposals?.length) result.generationProposals = active.effects.generationProposals; }
  return result;
}
// 只按 SDK 和宿主自己写定的前缀归类，不解析上游返回的原文。
const MODEL_FAILURE_PATTERNS = [
  [/^Tool arguments stopped making progress:/, 'model_output_stalled'],
  [/^(?:Model (?:response|stream idle) timeout:|Request timed out\.)/, 'turn_timeout'],
  // 安全策略拦截不是服务故障：OpenAI 兼容协议的 content_filter，Anthropic 的 refusal 与 sensitive。
  [/^(?:Provider finish_reason: content_filter\b|Provider stopped with: sensitive\b|The model refused to complete the request)/, 'model_content_filtered'],
  // 官方阻塞压缩失败时，这一轮不发请求直接结束；下一次压缩会改用确定性摘要。
  [/^Compaction (?:failed|was aborted)/, 'context_compaction_failed'],
];
export function modelFailureReason(message) {
  const text = String(message || '');
  return MODEL_FAILURE_PATTERNS.find(([pattern]) => pattern.test(text))?.[1] || null;
}
export function durableCompletion(settled, assistant, budgetFailure, stopped = false, { hasDelivery = false } = {}) {
  const cancelled = Boolean(stopped || settled.reason === 'aborted');
  // An unanswered official submission has no answer pointer. Its model error
  // lives in detail; do not fall back to an unrelated transcript assistant.
  const assistantError = assistant?.stopReason === 'error' ? assistant.errorMessage : '';
  const modelError = settled.status !== 'done' && settled.reason === 'model_error'
    ? settled.detail || assistantError : assistantError;
  const failureReason = modelFailureReason(modelError);
  const text = assistant?.content?.filter((block) => block.type === 'text').map((block) => block.text).join('') || '';
  if (cancelled) return { reply: text, cancelled, error: null, errorReason: null };
  if (budgetFailure?.reason === 'turn_tool_step_budget_exhausted') return {
    reply: text, cancelled: false, error: budgetFailure.message, errorReason: budgetFailure.reason,
  };
  if (settled.status !== 'done') return { reply: '', cancelled: false,
    error: String(budgetFailure?.message || settled.detail || settled.reason || 'agent_run_failed'),
    errorReason: budgetFailure?.reason || failureReason || settled.reason || 'agent_run_failed' };
  if (!assistant || ['error', 'aborted'].includes(assistant.stopReason)) return { reply: '', cancelled: false,
    error: assistant?.errorMessage || 'agent_answer_missing', errorReason: failureReason || 'provider_error' };
  if (assistant.stopReason === 'length') return { reply: text, cancelled: false,
    error: text.trim() ? '回复未完成' : '本次未返回内容', errorReason: 'model_output_limit' };
  if (!text.trim() && !hasDelivery) return { reply: '', cancelled: false,
    error: '本次未返回内容', errorReason: 'model_empty_response' };
  return { reply: text,
    cancelled: false, error: null, errorReason: null };
}

export function createDurableSessionStore({ sessionRoot, workspaceRoot, getModels, getModelRef,
  buildTools, authorizeTurn, readCanvas, completeTurn = async () => {}, runWithBudget = (_entry, fn) => fn(),
  extensions = () => [], settings = {}, skills = null, thinkingLevel = agentThinkingLevel(), toolParameterMode = 'strict', onReport = () => {} }) {
  validateToolParameterMode(toolParameterMode);
  if (!THINKING_LEVELS.includes(thinkingLevel)) throw fail('invalid_thinking_level');
  if (typeof authorizeTurn !== 'function') throw fail('durable_authorizer_required');
  const sessions = new Map();
  const locks = new Map();
  let closed = false;
  const directory = (key) => key.startsWith('creation:') ? path.join(sessionRoot, 'creation', canvasKey(key)) : path.join(sessionRoot, canvasKey(key));
  const workspaceDirectory = (key) => key.startsWith('creation:') ? path.join(workspaceRoot, 'creation', canvasKey(key)) : path.join(workspaceRoot, canvasKey(key));
  const durableDirectory = (canvasId) => path.join(directory(canvasId), 'durable');
  const currentPath = (canvasId) => path.join(directory(canvasId), 'current.json');
  const imagePartStore = entry => entry.profile === 'creation'
    ? createCreationImagePartStore({ directory: directory(entry.runtimeKey), runtimeKey: entry.runtimeKey })
    : { store: content => content, hydrate: content => content };
  async function lock(canvasId, fn) {
    const previous = locks.get(canvasId) || Promise.resolve();
    const next = previous.catch(() => {}).then(() => { if (closed) throw fail('session_store_closed'); return fn(); });
    locks.set(canvasId, next);
    try { return await next; } finally { if (locks.get(canvasId) === next) locks.delete(canvasId); }
  }
  function publish(entry) {
    const temporary = `${currentPath(entry.runtimeKey)}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify({ sessionId: entry.sessionId, kind: 'durable', version: DURABLE_VERSION }), { mode: 0o600 });
      fs.renameSync(temporary, currentPath(entry.runtimeKey));
    } catch (cause) {
      try { fs.rmSync(temporary, { force: true }); } catch (cleanup) { cause = new AggregateError([cause, cleanup], 'session_pointer_cleanup_failed'); }
      throw Object.assign(fail('session_pointer_failed'), { cause });
    }
  }
  async function install(entry) {
    try { publish(entry); }
    catch (error) {
      try { await entry.harness.close(CTX); }
      catch (cleanup) { error.cause = new AggregateError([error.cause, cleanup], 'session_candidate_cleanup_failed'); }
      throw error;
    }
    const previous = sessions.get(entry.runtimeKey);
    sessions.set(entry.runtimeKey, entry);
    if (previous) await previous.harness.close(CTX);
    return entry;
  }
  async function state(entry) { return await entry.harness.snapshot(STATE, CTX); }
  async function readContextUsage(entry) {
    try {
      const active = (await state(entry))?.active;
      const ref = active?.modelRef || await getModelRef(entry);
      const model = entry.models.getModel(ref.provider, ref.modelId);
      return contextUsage(await entry.root.context(CTX), model, entry.sessionId);
    } catch (error) {
      // Display telemetry cannot fail a turn or block historical conversation reads.
      onReport(error, { sessionId: entry.sessionId, phase: 'context_usage' });
      return null;
    }
  }
  async function authorization(entry, turnId, allowClosed = false) {
    const result = await authorizeTurn({ canvasId: entry.canvasId, runtimeKey: entry.runtimeKey, turnId, sessionId: entry.sessionId });
    const mode=result?.permissionMode || DEFAULT_PERMISSION_MODE;
    entry.generation.projectRules = result?.projectRules || null;
    if (!PERMISSION_MODES.includes(mode)) throw fail('invalid_permission_mode');
    if (entry.input?.turnId===turnId && (entry.input.permissionMode || DEFAULT_PERMISSION_MODE)!==mode) throw fail('permission_mode_frozen');
    const changed = JSON.stringify(entry.generation.plugins) !== JSON.stringify(result?.plugins);
    entry.generation.plugins = result?.plugins;
    if (entry.permissionMode!==mode || changed) {entry.permissionMode=mode;entry.generation.permissionMode=mode;if(entry.configurePermission) await entry.configurePermission(mode);}
    if (result?.open === false) {
      // Only an explicit identity-matching response can mean owned but closed.
      if ((result.runtimeKey || result.canvasId) !== entry.runtimeKey || result.turnId !== turnId) throw fail('scope_denied');
      if (!allowClosed) throw fail('turn_not_open');
    }
    return result;
  }
  async function update(entry, mutate) {
    return entry.harness.commit(async (tx) => mutate(await tx.doc(STATE)), CTX);
  }
  function generationContextTool(entry) {
    return {
      name: GENERATION_CONTEXT_TOOL,
      label: 'generation.context.submit',
      description: 'Submit the validated-shape result for the current read-only image or video generation preparation. Call exactly once; this tool cannot start generation.',
      parameters: GENERATION_CONTEXT_PARAMETERS,
      constrainedSampling: { type: 'json_schema', strict: 'prefer' },
      replay: 'unsafe',
      execute: async (_taskId, args) => {
        const active = (await state(entry)).active;
        if (!active?.generationPreparation || active.turnId !== entry.turn.turnId) throw fail('generation_context_tool_unavailable');
        if ((active.intentEpoch || 0) !== (entry.generation.intentEpoch || 0)) throw fail('generation_context_stale');
        if (active.generationContextCandidate) return { control: { terminate: true }, content: [{ type: 'text', text: '生成上下文已记录，本轮结束。' }] };
        // Validate here, not after the turn: a rejected shape goes back to the
        // model as a tool error so it can correct itself within this turn.
        let reason = '', resolvedArgs;
        try {
          resolvedArgs = resolveGenerationSubmission(args, active.generationSources || []);
          parseGenerationContext(JSON.stringify(resolvedArgs), active.generationCandidates || [], active.generationPreparation, preparationInput(active));
        }
        catch (error) { reason = error.message || 'generation_context_invalid'; }
        let attempts = 0;
        await update(entry, doc => {
          if (!doc.active || doc.active.turnId !== active.turnId || (doc.active.intentEpoch || 0) !== (active.intentEpoch || 0)) throw fail('generation_context_stale');
          if (reason) {
            attempts = (doc.active.generationContextRejections?.length || 0) + 1;
            doc.active.generationContextRejections = [...doc.active.generationContextRejections || [], { reason, at: new Date().toISOString() }];
            return;
          }
          // Store exact excerpts for settlement and recovery without resolving indexes again.
          doc.active.generationContextCandidate = { args: resolvedArgs, intentEpoch: active.intentEpoch || 0 };
        });
        if (!reason) return { control: { terminate: true }, content: [{ type: 'text', text: '生成上下文结果已记录，本轮结束。' }] };
        if (attempts >= GENERATION_CONTEXT_ATTEMPTS) return { control: { terminate: true }, content: [{ type: 'text', text: '多次提交均未通过校验，本轮已停止。' }] };
        throw Object.assign(new Error(`结果未通过校验：${GENERATION_CONTEXT_HINTS[reason] || reason}。请修正后再次调用 ${GENERATION_CONTEXT_TOOL}（剩余 ${GENERATION_CONTEXT_ATTEMPTS - attempts} 次）。`), { reason });
      },
    };
  }
  async function turnModel(entry, active, retryModel, config) {
    const agent = await entry.root.agent(CTX);
    // Only the backend-launched host chooses a NEW round's model. An unfinished
    // round retains its official model, including old rounds without this pin.
    const ref = active ? (active.modelRef || agent.model) : retryModel || await getModelRef(entry);
    if (!ref?.provider || !ref?.modelId) throw fail('model_not_configured');
    const modelRef = { provider: ref.provider, modelId: ref.modelId };
    if (!(await getModels(entry)).getModel(modelRef.provider, modelRef.modelId)) {
      throw fail(active ? 'model_unavailable_for_resume' : 'model_not_configured');
    }
    if (active) {
      if (agent.model?.provider !== modelRef.provider || agent.model?.modelId !== modelRef.modelId) throw fail('turn_model_frozen');
    } else {
      // Existing conversations pick up the host's current reasoning level on
      // their next new round, as they pick up the model.
      await entry.root.configure({ model: modelRef, thinkingLevel: turnAgentConfig(config, thinkingLevel).agentThinkingLevel }, CTX);
    }
    return modelRef;
  }
  function hydrate(entry, active) {
    entry.busy = Boolean(active);
    if (!active) return;
    Object.assign(entry.turn, active.effects);
    entry.turn.turnId = active.turnId;
    entry.input = active;
    entry.generation.canvasView = active.canvasView;
    entry.generation.selectedNodeIds = active.selectedNodeIds || [];
    entry.generation.placementText = [active.userText, ...(active.supplements || [])].join('\n');
    entry.generation.attachments = [...(active.attachments || []), ...(active.supplementInputs || []).flatMap(input => input.attachments || [])];
    entry.generation.permissionMode=active.permissionMode || 'canvas';
    entry.generation.aborted ||= Boolean(active.stopped);
    entry.generation.intentEpoch = active.intentEpoch || 0;
    entry.generation.modelEpoch = active.modelEpoch || 0;
    entry.turn.supplements = active.supplements || [];
  }
  async function persistEffects(entry) {
    await update(entry, (doc) => {
      if (doc.active && doc.active.turnId === entry.turn.turnId) {
        doc.active.effects = JSON.parse(JSON.stringify(entry.turn));
        doc.active.log = [...entry.log];
        doc.active.modelEpoch = entry.generation.modelEpoch;
      }
    });
  }
  // Revalidate and expand explicit selections once per turn, using the official
  // user-message skill block. Historical reads do not imply current adoption;
  // recovery reuses persisted input and supplements deduplicate within the turn.
  async function expandSelectedSkills(entry, doc, pins, content, turnId, preservePrompt = false, onReading = () => {}) {
  if (!Array.isArray(pins) || !pins.length) return { content, records: [] };
  if (!skills) throw fail('context_required_source_missing');
    const missing = skillsToLoad(pins, (doc?.loadedSkills || []).filter(record => record.turnId === turnId));
    if (!missing.length) return { content, records: [] };
    // 逐个告知正在读取哪个技能，界面才能先显示“正在读取技能”。
    const resources = await loadPinnedSkills({ pins: missing, readVersion: (pin, signal) => { onReading(pin.skillName || pin.skillId); return skills.readVersion(entry, pin, signal, turnId); } });
    // Preparation must keep the prompt first even when selected skills expand.
    const expanded = preservePrompt
      ? [...(typeof content === 'string' ? [{ type: 'text', text: content }] : content), ...expandSkillContent([], resources)]
      : expandSkillContent(content, resources);
    return { content: expanded, records: resources.map((resource) => loadedSkillRecord(resource, 'selected', turnId)) };
  }
  // Offer only tools that can succeed this turn; every extra tool is one more
  // thing a weaker model can call wrongly.
  function toolUsable(entry, name) {
    if (name === 'professional_load') return Boolean(entry.generation.plugins?.professionals?.length);
    if (name === 'skill_load' || name === 'skill_use') {
      const input = entry.input;
      if (!input) return true;
      let mode;
      try { mode = input.skillRouting?.mode || skillRoutingMode(input.skills || [], input.agentConfig, input.skillMode); } catch { return true; }
      return !['disabled', 'manual'].includes(mode);
    }
    return true;
  }
  function hostTools(entry, operations) {
    const questions = [{
      name: 'creation_question', label: 'creation.question', readOnly: true, replay: 'safe',
      description: '向当前用户展示必要的澄清问题。使用 questions 一次最多三个独立问题，有依赖逐个问。每题 options 可留空让用户自由回答，有选项时给 2 到 5 个，无需凑选项。用 reason 说明阻塞原因。有明确建议时，将对应选项的 recommended 设为 true，每题最多一个。label 只写选项名称，推荐理由可以写在该选项的 description。提问成功后结束本轮并等待用户提交。执行生成需要另行获得授权。',
      parameters: CREATION_QUESTION_PARAMETERS,
      execute: async (toolCallId, args) => {
        const questions = await entry.continuity.questionGroup(creationQuestionGroup(toolCallId, args));
        entry.turn.questions = questions;
        entry.turn.workItemId = questions[0].workItemId;
        entry.turn.waitingForAnswer = true;
        return { control: { terminate: true }, content: [{ type: 'text', text: '澄清问题已持久化，正在等待用户回答。' }] };
      },
    }, {
      name: 'creation_plan', label: 'creation.plan', readOnly: true, replay: 'safe',
      description: '展示并更新本轮复杂创作的真实执行计划，2 到 8 步，最多一个进行中。更新时保留步骤 id。仅在确有多步工作时使用。完成一步就把它标为 completed；回合结束时程序会把仍未完成的步骤如实展示为未完成。',
      parameters: CREATION_PLAN_PARAMETERS,
      execute: async (_toolCallId, args) => {
        entry.turn.plan = creationPlan(args);
        return { content: [{ type: 'text', text: '执行计划已更新。' }] };
      },
    }];
    if (entry.profile === 'canvas') {
      const batch = operations.find(tool => tool.name === 'canvas_nodes_update' && tool.replay === 'safe' && !tool.readOnly);
      if (batch) questions.push({
        name: 'canvas_nodes_update_resume', label: batch.label, readOnly: false, replay: 'safe',
        description: '仅当追加要求与刚才被拦截的整批节点修改完全相容时，传入回执中的 draftId 复用原参数。用户取消或调整原要求时放弃该草稿。',
        parameters: { type: 'object', additionalProperties: false, properties: { draftId: { type: 'string', minLength: 1 } }, required: ['draftId'] },
        execute: async (executionId, args, signal, callId) => {
          const draft = entry.turn.deferredUpdate;
          if (!draft || draft.id !== args.draftId || draft.turnId !== entry.turn.turnId || draft.canvasId !== entry.canvasId ||
              entry.generation.intentEpoch !== draft.epoch || entry.generation.modelEpoch !== draft.epoch) throw fail('canvas_draft_expired');
          // Only an official replay may reuse the same wire request after it has started.
          if (draft.executionId) {
            if (draft.executionId !== executionId) throw fail('canvas_draft_expired');
          } else if (draft.writeCount !== (entry.turn.writeRequests?.length || 0) ||
              draft.revision !== entry.turn.canvasBaselineRevisions?.[entry.canvasId]) throw fail('canvas_draft_expired');
          draft.executionId = executionId;
          return batch.execute(executionId, draft.args, signal, callId);
        },
      });
    }
    // Text mode cannot generate. A proposal is shown as a card that loads the
    // composer; the user still picks the mode and presses 生成.
    const propose = entry.profile === 'creation' ? [{
      name: 'generation_propose', label: 'generation.propose', readOnly: true, replay: 'safe',
      description: '用户要做图片或视频时，提交一份可直接生成的方案，界面显示为带“去生成”按钮的卡片。kind 为 image 或 video，prompt 为完整提示词，title 为一句话标题。GIF 动图属于图片：kind 用 image 并设 options.gif=true，不要改成视频方案。比例、清晰度、时长、GIF 帧参数只能放在 options 里，prompt 中不写比例、分辨率、8K/4K/高清等参数词；options 只填用户明确要求或用途确实决定的项，用户点击后才会应用到生成设置。只提交方案，不会生成、不产生费用；一轮最多 4 个。提交后在正文简短说明即可，不要重复粘贴提示词。',
      parameters: GENERATION_PROPOSE_PARAMETERS,
      execute: async (toolCallId, args) => {
        const proposal = generationProposal(toolCallId, args);
        const proposals = entry.turn.generationProposals ||= [];
        if (proposals.some(item => item.id === proposal.id)) return { content: [{ type: 'text', text: '方案已记录。' }] };
        if (proposals.length >= 4) throw fail('generation_proposal_limit');
        proposals.push(proposal);
        return { content: [{ type: 'text', text: '方案已展示给用户，用户可点击“去生成”带入对应模式。' }] };
      },
    }] : [];
    const professional = {
      name: 'professional_load', label: 'professional.load', readOnly: true, replay: 'safe',
      description: '按专业候选目录的 id 为当前任务读取专业规则；只选相关专业，操作仍受当前权限约束。',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
      execute: async (_toolCallId, args) => {
        const item = (entry.generation.plugins?.professionals || []).find(candidate => candidate.id === args.id);
        if (!item) throw fail('professional_unavailable');
    const source = requireContextSource('professional:' + item.id, item.instructions);
        await update(entry, doc => {
          if (!doc.active) throw fail('turn_not_open');
          const pins = doc.active.professionals || [];
          if (pins.some(pin => pin.id === item.id)) return;
          if (pins.length >= 4) throw fail('professional_selection_limit');
          doc.active.professionals = [...pins, { id: item.id, pluginId: item.pluginId, version: item.version }];
        });
    return { content: [{ type: 'text', text: source.content }] };
      },
    };
    if (!skills) return [...questions, ...propose, professional, ...entry.continuity.tools];
    const adoption = entry.profile === 'creation' ? [{
      name: 'skill_use', label: 'skill.use', readOnly: true, replay: 'safe',
      description: '记录本轮技能阶段实际采用的产出与交接，或受阻原因。仅是助手申报；不能代替生成回执。跨领域加载下一技能前先记录前一阶段。',
      parameters: SKILL_USE_PARAMETERS,
      execute: async (_toolCallId, args) => {
        let stage;
        await update(entry, doc => {
          if (doc.active?.turnId !== entry.turn.turnId) throw fail('turn_not_open');
          doc.active.skillRouting ||= newSkillRouting(doc.active.skills || [], doc.active.agentConfig, doc.active.skillMode);
          if (['disabled', 'manual'].includes(doc.active.skillRouting.mode)) throw fail('skill_loading_disabled');
          stage = skillStage(doc.active.skillRouting, doc.loadedSkills || [], args, entry.turn.turnId);
        });
        return { content: [{ type: 'text', text: JSON.stringify(stage) }] };
      },
    }] : [];
    return [...questions, ...propose, professional, ...entry.continuity.tools, ...adoption, {
      name: 'skill_load', label: 'skill.load', readOnly: true, replay: 'safe',
      description: '按可用技能目录里的 id 读取完整步骤；用 reason 说明与任务、交付物的匹配依据，仅用于当前适用任务。',
      parameters: SKILL_LOAD_PARAMETERS,
      execute: async (_toolCallId, args, signal) => {
        const id = String(args?.id || '').trim();
        const find = (items) => (items || []).find((item) => item.pin.skillId === id);
        const active = (await state(entry)).active;
        if (active?.turnId !== entry.turn.turnId) throw fail('turn_not_open');
        const routeMode = active.skillRouting?.mode || skillRoutingMode(active.skills || [], active.agentConfig, active.skillMode);
        if (['disabled', 'manual'].includes(routeMode)) throw fail('skill_loading_disabled: 本轮不加载技能，请由用户指定技能');
        const pin = (active.skillRouting?.selected || active.skills || []).find(pin => pin.skillId === id);
        if (routeMode === 'explicit' && !pin) throw fail('skill_selection_conflict: 不能静默替换用户指定的技能');
        const item = pin ? { pin, name: pin.skillName || id } : find(normalizeSkillCatalog(await skills.readCatalog(entry, signal, entry.turn.turnId)));
        if (!item) throw fail(entry.profile === 'creation'
          ? 'skill_unavailable: 该技能不在当前可用目录中，请检查安装、启用状态或由用户重新选择'
          : 'skill_not_common: 该技能不在常用目录中，请先加入常用或由用户主动引用');
        if (entry.profile === 'creation') {
          await update(entry, doc => {
            if (doc.active?.turnId !== entry.turn.turnId) throw fail('turn_not_open');
            doc.active.skillRouting ||= newSkillRouting(doc.active.skills || [], doc.active.agentConfig, doc.active.skillMode);
            assertSkillRoute(doc.active.skillRouting, item.pin);
            const matches = doc.active.skillRouting.matches;
            if (!matches.some(match => sameSkillPin(match.pin, item.pin))) {
              if (matches.length >= 8) throw fail('skill_route_limit');
              matches.push({ pin: item.pin, skillName: item.name, reason: String(args.reason || '按当前任务选择').slice(0, 600),
                routing: item.routing, status: 'matched' });
            }
          });
        }
        let resource;
        try {
          [resource] = await loadPinnedSkills({ pins: [item.pin], signal,
            readVersion: (pin, readSignal) => skills.readVersion(entry, pin, readSignal, entry.turn.turnId) });
        } catch (error) {
          if (entry.profile === 'creation') await update(entry, doc => {
            const match = doc.active?.skillRouting?.matches.find(match => sameSkillPin(match.pin, item.pin));
            if (match) { match.status = 'unavailable'; match.error = '技能读取失败，请检查版本、依赖或重新选择'; }
          });
          throw error;
        }
        await update(entry, (doc) => {
          const loaded = doc.loadedSkills || [];
          if (!loaded.some((record) => record.turnId === entry.turn.turnId && sameSkillPin(record, resource.pin))) doc.loadedSkills = [...loaded, loadedSkillRecord(resource, 'tool', entry.turn.turnId)];
          const match = doc.active?.skillRouting?.matches.find(match => sameSkillPin(match.pin, resource.pin));
          if (match) { match.status = 'loaded'; delete match.error; }
        });
        return { content: [{ type: 'text', text: expandSkillContent('仅在适用于当前任务时使用上面的技能；新任务以用户当前要求为准。', [resource]) }] };
      },
    }];
  }
  async function open(canvasId, sessionId) {
    if (!isDurableSessionId(sessionId)) throw fail('session_not_found');
    const uuid = idPattern.exec(sessionId)[1];
    const dir = durableDirectory(canvasId);
    const manifestPath = path.join(dir, `${uuid}.json`);
    if (!fs.existsSync(manifestPath)) throw fail('session_not_found');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (manifest.canvasId !== canvasId || manifest.sessionId !== sessionId || manifest.version !== DURABLE_VERSION) throw fail('durable_version_mismatch');
    const cwd = canvasId.startsWith('creation:') ? path.join(workspaceRoot, 'creation', canvasKey(canvasId)) : path.join(workspaceRoot, canvasKey(canvasId));
    fs.mkdirSync(cwd, { recursive: true });
    const entry = { kind: 'durable', runtimeKey: canvasId, canvasId: canvasId.startsWith('creation:') ? '' : canvasId, profile: canvasId.startsWith('creation:') ? 'creation' : 'canvas', sessionId, identity: { prefix: sessionId, source: 'durable-session-id' },
      log: [], generation: { durable: true, aborted: false, intentEpoch: 0, modelEpoch: 0 }, turn: newTurnAccumulator(), busy: false, persistence: 'restored',
      budgetDirectory: path.join(dir, `${uuid}.budget`), skillCatalog: {} };
    entry.continuity = createContextRuntime(entry, () => state(entry), mutate => update(entry, mutate),
      (error, phase) => onReport(error, { sessionId, runtimeKey: canvasId, phase }));
    fs.mkdirSync(entry.budgetDirectory, { recursive: true, mode: 0o700 });
    const registry = createRegistry();
    entry.generation.persistEffects = () => persistEffects(entry);
    entry.generation.permissionMode='full-access';
    entry.generation.profile=entry.profile;
    const availableTools = () => {
      const operations = buildTools(entry.canvasId, entry.log, entry.generation, entry.turn, sessionId);
      return [...operations, ...hostTools(entry, operations)];
    };
    const tools = [...availableTools(), generationContextTool(entry)].map((tool) => defineTool({
      name: tool.name, description: tool.description, parameters: tool.parameters,
      ...(tool.constrainedSampling ? { constrainedSampling: tool.constrainedSampling } : {}),
      ...(tool.prepareArguments ? { prepareArguments: tool.prepareArguments } : {}),
      replay: durableToolReplay(tool), executionMode: tool.executionMode || 'sequential',
      ...(['media.overview', 'media.inspect', 'media.check'].includes(tool.label) ? { outputLimits: { maxBytes: 64 * 1024 * 1024, maxLines: 100000 } } : {}),
      execute: async (args, api, context) => {
        // A question anywhere in the batch fences every other call, including
        // writes listed before it. Sequential execution alone is insufficient.
        if (entry.turn.questionRound && tool.name !== 'creation_question' || entry.turn.waitingForAnswer) return { control: { terminate: true }, output: [{ type: 'text', text: '等待澄清，本工具未执行。' }] };
        if (entry.turn.partialAnswer && tool.readOnly !== true) return { control: { terminate: true }, output: [{ type: 'text', text: '仍有问题未回答，本操作未执行。' }] };
        if (tool.readOnly !== true && await waitingForAnswer(entry)) return { control: { terminate: true }, output: [{ type: 'text', text: '当前工作仍等待回答，本操作未执行。' }] };
        if (entry.generation.aborted) throw fail('aborted');
        if (entry.generation.pendingInputError) throw fail(entry.generation.pendingInputError.reason);
        if (entry.generation.pendingInput?.state === 'pending') throw fail('supplement_preparation_pending');
        await authorization(entry, entry.turn.turnId);
        if ((entry.input.projectRules?.hash || '') !== (entry.generation.projectRules?.hash || '')) throw fail('context_project_rules_changed');
        try {
          if (tool.name === 'canvas_nodes_update' && entry.profile === 'canvas' && entry.generation.intentEpoch > 0 &&
              entry.generation.modelEpoch !== entry.generation.intentEpoch && (!args.canvasId || args.canvasId === entry.canvasId) &&
              !entry.generation.aborted && !entry.generation.pendingInputError && !entry.turn.deferredUpdate) {
            const id = String(api.taskId);
            entry.turn.deferredUpdate = { id, args, canvasId: entry.canvasId, turnId: entry.turn.turnId, epoch: entry.generation.intentEpoch,
              writeCount: entry.turn.writeRequests?.length || 0, revision: entry.turn.canvasBaselineRevisions?.[entry.canvasId] };
            return { isError: true, output: [{ type: 'text', text: `turn_intent_changed: 本批未写入。先核对追加要求，仍需全部原修改时可用 canvas_nodes_update_resume，draftId=${id}。` }] };
          }
          // Bridge tools return {content}; Durable's ToolExecutionResult names it output.
          const { content, ...result } = await runWithBudget(entry, () => tool.execute(String(api.taskId), args, context.abortSignal, api.callId));
          if (args.finishTurn === true && entry.turn.singleToolCall && entry.profile === 'canvas' && !result.isError && !entry.turn.plan?.length &&
              !entry.generation.aborted && !entry.generation.pendingInput && entry.generation.modelEpoch === entry.generation.intentEpoch &&
              !entry.log.some(call => call.isError || (call.readOnly === false && call.toolCallId !== api.callId))) {
            const reply = batchReceiptReply(tool.name, args, content, entry.canvasId);
            if (reply) {
              entry.turn.receiptReply = { id: api.callId, reply, epoch: entry.generation.intentEpoch };
              return { ...result, output: content, control: { terminate: true } };
            }
          }
          return { ...result, output: content };
        } catch (error) {
          if (error.reason !== 'turn_tool_step_budget_exhausted') throw error;
          return { isError: true, control: { terminate: true }, output: [{ type: 'text', text: error.message }] };
        } finally { await persistEffects(entry); }
      },
    }));
    entry.toolNames = tools.map((tool) => tool.name);
    const operationExtension=defineExtension({ name: 'vetra.operations.v1', tools, hooks: [hook(GenerationTask, {
      afterResponse: async message => {
        delete entry.turn.receiptReply;
        entry.turn.singleToolCall = message.content.filter(block => block.type === 'toolCall').length === 1;
        entry.turn.questionRound = message.content.some(block => block.type === 'toolCall' && block.name === 'creation_question');
        await persistEffects(entry);
      },
      // A preparation that answers in prose has no result to deliver. Ask once,
      // through the official continuation, for the result tool instead of
      // failing the turn with generation_context_missing.
      onYield: async () => {
        if (!entry.input?.generationPreparation || entry.generation.aborted) return undefined;
        let nudge = false;
        await update(entry, doc => {
          const active = doc.active, candidate = active?.generationContextCandidate;
          if (!active?.generationPreparation || active.turnId !== entry.turn.turnId || active.stopped || active.generationContextNudged
            || (candidate && candidate.intentEpoch === (active.intentEpoch || 0))) return;
          active.generationContextNudged = true; nudge = true;
        });
        return nudge ? { continue: [{ type: 'text', text: GENERATION_CONTEXT_NUDGE }] } : undefined;
      },
      beforeRequest: async (request, runtime) => {
        try {
        for (;;) {
          if (entry.generation.pendingInputError) throw fail(entry.generation.pendingInputError.reason);
          if (entry.generation.pendingInput?.state === 'pending') await entry.generation.pendingInput.promise;
          if (entry.generation.aborted) throw fail('aborted');
          await authorization(entry, entry.turn.turnId);
          const nativeDoc = await state(entry);
          const active = nativeDoc.active;
          // Durable keeps the previous section when rendering throws. Validate
        // again at dispatch so invalid materials cannot use stale context.
          try {
            taskContext({ plugins: entry.generation.plugins, active, loadedSkills: nativeDoc.loadedSkills });
          } catch (error) {
          if (['context_materials_too_large', 'context_required_source_missing', 'context_policy_invalid'].includes(error.reason)) {
              await update(entry, doc => {
                if (doc.active?.turnId === active?.turnId) doc.active.contextError = { reason: error.reason, message: error.message };
              });
              // Hooks also contain thrown errors. Signal official cancellation
              // before returning; awaiting abort() here would await this hook.
              if (!runtime.signal.aborted) await new Promise((resolve, reject) => {
                runtime.signal.addEventListener('abort', resolve, { once: true });
                void entry.root.abort(CTX).catch(reject);
              });
            }
            throw error;
          }
          entry.nativeHistory = await officialNativeHistory(entry,nativeDoc,CTX);
          if(entry.budget) {entry.budget.nativeHistory=entry.nativeHistory;entry.budget.sessionId=entry.sessionId;}
          if (entry.generation.pendingInput?.state === 'pending') continue;
          if (entry.generation.pendingInputError) throw fail(entry.generation.pendingInputError.reason);
          let messages = projectPreparationHistory(request.messages, entry.nativeHistory.preparations);
          const activeText = sourceText(active?.submittedContent ?? active?.content).trim();
          messages = projectFailedInputs(messages, { failedTexts: failedInputTexts(nativeDoc.turns), activeText });
          if (entry.profile === 'canvas') messages = projectCanvasHistory(messages, activeText);
          // A recovered generation may already have checkpointed its prepared
          // request before steering was queued. Overlay only missing durable user
          // inputs through the official request hook; the queue still owns their
          // transcript placement. This prevents replaying a stale prepared intent.
          for (const input of active?.supplementContents || []) {
            if (!JSON.stringify(messages).includes(supplementMarker(input.requestId))) {
              messages = [...messages, { role: 'user', content: supplementContent(input.requestId, input.content), timestamp: Date.now() }];
            }
          }
          entry.generation.modelEpoch = active?.intentEpoch || 0;
          await persistEffects(entry);
          if (entry.generation.pendingInput?.state === 'pending') continue;
          if ((active?.intentEpoch || 0) !== entry.generation.intentEpoch) continue;
          if (entry.generation.pendingInputError) throw fail(entry.generation.pendingInputError.reason);
          messages = await entry.continuity.beforeRequest(messages, runtime);
          return { messages };
        }
        } catch (error) {
          // 授权复核、会话库读取等失败不属于上下文问题，不能落成 context_projection_invalid。
          // Go 的失败已由 opsRequest 带上原因；这里只给其余无原因的本机异常一个如实的原因。
          await entry.continuity.block(runtime, error?.reason ? error
            : Object.assign(new Error('这一轮在发送前出错，已停止。'), { reason: 'turn_preparation_failed', cause: error }));
          throw error;
        }
      },
    })] });
    registry.install(operationExtension);
    registry.install(entry.continuity.extension);
    registry.install(defineExtension({ name: 'vetra.task-context.v1', sections: [section('vetra_task_context', async () => {
      const doc = await state(entry);
      const currentCanvas = doc.active && entry.profile === 'canvas' && readCanvas
        ? await readCanvas(entry.canvasId, doc.active.turnId, doc.active.selectedNodeIds, entry.turn, entry.generation.placementText) : undefined;
      const context = taskContext({ plugins: entry.generation.plugins, active: doc.active, loadedSkills: doc.loadedSkills, currentCanvas, budget: entry.budget });
      if (doc.active) await update(entry, current => {
        if (current.active?.turnId === doc.active.turnId) current.active.contextReport = { stage: 'planned', manifest: entry.contextManifest, sources: [...(entry.contextSources || []), ...context.sources] };
      });
      return context.text;
    })] }));
    entry.configurePermission=async mode=>{
      entry.generation.permissionMode=mode;
      const projected=availableTools().filter(t=>toolUsable(entry,t.name));
      const byName=new Map(projected.map(t=>[t.name,t]));
      const selected=entry.input?.generationPreparation
        ? tools.filter(t=>t.name===GENERATION_CONTEXT_TOOL).map(t=>({...t,
          ...(promptStyleOf(entry.input)==='polish'?{parameters:GENERATION_CONTEXT_POLISH_PARAMETERS}:{}),
          constrainedSampling:{type:'json_schema',strict:'prefer'}}))
        : tools.filter(t=>byName.has(t.name)).map(t=>({...t,parameters:byName.get(t.name).parameters}));
    entry.toolNames = selected.map((tool) => tool.name);
    const context = assembleContext({ profile: entry.profile, permissionMode: mode, generationPreparation: Boolean(entry.input?.generationPreparation), intentEpoch: entry.generation.intentEpoch, plugins: entry.generation.plugins });
    entry.contextSources = context.sources;
    entry.contextManifest = context.manifest;
    entry.permissionMode = mode;
      registry.install(defineExtension({...operationExtension,tools:selected}));
      if(entry.root) await entry.root.configure({tools:selected,instructions:context.instructions},CTX);
    };
    if (skills) registry.install(defineExtension({ name: 'vetra.skills.v1', sections: [createSkillCatalogSection({
      readCatalog: (signal) => entry.input?.generationPreparation || (entry.input?.skillRouting?.mode || skillRoutingMode(entry.input?.skills || [], entry.input?.agentConfig, entry.input?.skillMode)) !== 'auto'
        ? [] : skills.readCatalog(entry, signal, entry.turn.turnId), cache: entry.skillCatalog })] }));
    for (const extension of await extensions(entry)) registry.install(extension);
    const models = await getModels(entry), configuredRef = await getModelRef(entry);
    entry.models = models;
    const configuredModel = configuredRef?.provider && configuredRef?.modelId ? models.getModel(configuredRef.provider, configuredRef.modelId) : null;
    entry.harness = await Harness.open(await openNodeSqliteStorage(path.join(dir, `${uuid}.sqlite`)), {
      onReport: error => onReport(error, { sessionId, runtimeKey: canvasId, phase: 'harness' }),
      models, registry,
      // SDK 超时只作兜底：等待响应头的 95 秒上限由 model-stream-idle 先触发，日志才能记成超时而不是停止。
      settings: compactionSettings({ stream: { timeoutMs: MODEL_SDK_TIMEOUT_MS, maxRetries: 0 },
        retry: { maxRetries: entry.profile === 'canvas' ? 1 : 2 },
        toolExecution: entry.profile === 'canvas' ? 'parallel' : 'sequential', steeringMode: 'all', ...settings }, configuredModel?.maxTokens, configuredModel?.contextWindow),
    }, CTX);
    try {
      const initialContext = assembleContext({ profile: entry.profile, permissionMode: 'canvas' });
      entry.root = await entry.harness.root(CTX, { agent: { model: await getModelRef(entry), tools,
        instructions: initialContext.instructions, thinkingLevel, cwd } });
      let hostState = await state(entry);
      if (!hostState) {
        await update(entry, (doc) => { doc.canvasId = canvasId; doc.sessionId = sessionId; });
        hostState = await state(entry);
      }
      if (hostState.canvasId !== canvasId || hostState.sessionId !== sessionId || hostState.version !== DURABLE_VERSION) throw fail('durable_version_mismatch');
      hydrate(entry, hostState.active);
      await entry.configurePermission(hostState.active?.permissionMode || entry.permissionMode || 'canvas');
      entry.log.push(...(hostState.active?.log || []));
      return entry;
    } catch (error) { await entry.harness.close(CTX); throw error; }
  }
  // 新建候选：写清单、打开官方 Harness，但不发布指针、不写入 sessions。
  async function prepareSession(canvasId, handoffSourceId = '') {
    // A legacy source has one durable successor even if the process dies before
    // publishing current.json or the client receives no response.
    const stable = handoffSourceId || (canvasId.startsWith('creation:') ? 'creation' : '');
    const digest = stable && crypto.createHash('sha256').update(JSON.stringify([canvasId, stable])).digest('hex');
    const uuid = digest ? `${digest.slice(0,8)}-${digest.slice(8,12)}-${digest.slice(12,16)}-${digest.slice(16,20)}-${digest.slice(20,32)}` : crypto.randomUUID();
    const sessionId = `durable:${uuid}`;
    fs.mkdirSync(durableDirectory(canvasId), { recursive: true, mode: 0o700 });
    const file = path.join(durableDirectory(canvasId), `${idPattern.exec(sessionId)[1]}.json`);
    const created = !stable || !fs.existsSync(file);
    if (created) {
      const temporary = `${file}.${crypto.randomUUID()}.tmp`;
      try {
        fs.writeFileSync(temporary, JSON.stringify({ sessionId, canvasId, handoffSourceId, version: DURABLE_VERSION, createdAt: new Date().toISOString() }), { flag: 'wx', mode: 0o600 });
        fs.renameSync(temporary, file);
      } finally { fs.rmSync(temporary, { force: true }); }
    } else if (JSON.parse(fs.readFileSync(file, 'utf8')).handoffSourceId !== handoffSourceId) {
      throw fail('handoff_source_conflict');
    }
    const current = sessions.get(canvasId);
    if (current?.sessionId === sessionId) return current;
    const entry = await open(canvasId, sessionId);
    entry.persistence = created ? 'created' : 'restored';
    return entry;
  }
  async function createSession(canvasId) {
    return lock(canvasId, async () => {
      if (sessions.get(canvasId)?.busy) throw fail('session_busy');
      return install(await prepareSession(canvasId));
    });
  }
  // An initialized successor must never reset when an old client retries.
  async function handoffSession(canvasId, handoffNote = '', handoffSourceId = '') {
    return lock(canvasId, async () => {
      const current = sessions.get(canvasId);
      if (current?.busy) throw fail('session_busy');
      const entry = await prepareSession(canvasId, handoffSourceId);
      if (!(await state(entry)).handoffInitialized) {
        try {
          if (handoffNote) { await entry.root.reset(handoffNote, CTX); await entry.continuity.reset(); }
          await update(entry, (doc) => { doc.handoffInitialized = true; });
        }
        catch (error) {
          // 保留原始失败；清理本身失败只记诊断，不覆盖它。
          await entry.harness.close(CTX).catch(closeError => onReport(closeError, { sessionId: entry.sessionId, runtimeKey: canvasId, phase: 'handoff_cleanup' }));
          throw error;
        }
      }
      if (entry === current) { publish(entry); return entry; }
      return install(entry);
    });
  }
  async function activateSession(canvasId, sessionId) {
    return lock(canvasId, async () => {
      const previous = sessions.get(canvasId);
      if (previous?.sessionId === sessionId) { publish(previous); return previous; }
      if (previous?.busy) throw fail('session_busy');
      const entry = await open(canvasId, sessionId);
      return install(entry);
    });
  }
  async function ensureSession(canvasId, sessionId = '') {
    return lock(canvasId, async () => {
      const previous = sessions.get(canvasId);
      if (!sessionId && previous) return previous;
      if (!sessionId) {
        try { sessionId = JSON.parse(fs.readFileSync(currentPath(canvasId), 'utf8')).sessionId; }
        catch (error) { if (error.code !== 'ENOENT') throw fail('session_pointer_failed'); }
      }
      if (previous?.sessionId === sessionId) return previous;
      if (previous?.busy) throw fail('session_busy');
      return install(sessionId ? await open(canvasId, sessionId) : await prepareSession(canvasId));
    });
  }
  async function contextRevision(entry, doc) {
    const view = await entry.root.context(CTX);
    const continuity = await entry.continuity.read();
    return crypto.createHash('sha256').update(JSON.stringify({ turns: doc.turns, entries: view.entries, contributions: view.contributions, continuity })).digest('hex');
  }
  async function generationSnapshot(entry, attachments = [], outputs = [], requestId = '') {
    return lock(entry.runtimeKey, async () => {
      const doc = await state(entry);
      if (doc.active) throw fail('session_busy');
      const turns = projectRetryTurns(doc.turns).filter(turn => !turn.undone);
      // Released before the revision is taken, so the preparation binds to the
      // projection it will actually run against.
      const releasedQuestions = await entry.continuity.releaseForGeneration(requestId);
      const sources = await entry.continuity.generationSources();
      const projection = await entry.continuity.read();
      const eligible = new Set(projection.sources.filter(source => !source.workItemId || source.workItemId === projection.focusId).map(source => source.turnId));
      return { generationContextRevision: await contextRevision(entry, doc), generationCandidates: generationCandidates(turns.filter(turn => eligible.has(turn.turnId)), attachments, outputs), generationSources: sources,
        ...(releasedQuestions ? { releasedQuestions } : {}) };
    });
  }
  async function waitingForAnswer(entry) {
    const projection = await entry.continuity.read();
    return projection.workItems.some(item => item.id === projection.focusId && item.status === 'waiting_user');
  }
  function commandTool(entry, command, generation = entry.generation) {
    return buildTools(entry.canvasId, entry.log, generation, entry.turn, entry.sessionId)
      .find(tool => tool.name === command.name && tool.replay === 'safe' && tool.readOnly === false);
  }
  async function planCommand(entry, input) {
    if (entry.profile !== 'canvas' || input.canvasId !== entry.canvasId) return;
    const command = canvasCommand(input);
    if (command && commandTool(entry, command, { ...entry.generation, permissionMode: input.permissionMode }) && !await waitingForAnswer(entry)) return command;
  }
  async function preparationFailure(entry, requestId) {
    const doc = await state(entry);
    return doc.turns.find(turn => turn.requestId === requestId && turn.status === 'failed' && !turn.submissionId)?.errorReason;
  }
  async function creationReceipt(entry, turnId) {
    const doc = await state(entry);
    if (doc.active?.turnId === turnId || doc.turns.some(turn => turn.turnId === turnId)) return { accepted: true };
    const rejected = doc.rejectedRequests?.find(item => item.turnId === turnId);
    return { accepted: false, reason: rejected?.errorReason || 'turn_unconfirmed' };
  }
  async function submit(entry, input) {
    // 观察回调不是轮次数据：先拿出来，后面持久化和比对的 input 只含纯 JSON。
    const { onSkillReading, ...data } = input || {};
    input = data;
    return lock(entry.runtimeKey, async () => {
      const existing = await state(entry);
      input = await resolveRetryInput(entry, existing, input);
      const requestId = String(input.requestId || input.turnId || '').trim();
      const rejected = existing.rejectedRequests?.find(receipt => receipt.requestId === requestId);
      if (rejected) throw Object.assign(fail(rejected.errorReason), { admission: 'rejected' });
      if (!input.retryOfTurnId) {
        try { validateCreationAnswers(existing.turns, turnAnswers(input), requestId, (await entry.continuity.read()).questions); }
        catch (error) {
          // A rejected answer must not advance the conversation or consume its
          // question. Persist separately so a lost HTTP response can reconcile.
          if (requestId && input.turnId && !existing.active && !existing.turns.some(turn => turn.requestId === requestId)
            && ['creation_question_expired', 'invalid_creation_answer'].includes(error?.reason)) {
            await update(entry, doc => {
              (doc.rejectedRequests ||= []).push({ requestId, turnId: input.turnId, errorReason: error.reason, completedAt: new Date().toISOString() });
            });
            error.admission = 'rejected';
          }
          throw error;
        }
      }
      if (!requestId || !input.turnId || !input.content) throw fail('invalid_request');
      if (input.generationPreparation && (entry.profile !== 'creation' || !['image', 'video'].includes(input.generationPreparation) || turnAnswers(input).length)) throw fail('invalid_generation_preparation');
      if (existing.active && existing.active.requestId !== requestId) throw fail('session_busy');
      const finished = existing.turns.find((turn) => turn.requestId === requestId);
      if (finished) {
        if (!finished.submissionId) throw fail(finished.errorReason || 'attachment_read_failed');
        return entry.harness.submission(finished.submissionId, CTX);
      }
      if (existing.active && (existing.active.turnId !== input.turnId || existing.active.generationPreparation !== input.generationPreparation || JSON.stringify(existing.active.content) !== JSON.stringify(input.content))) throw fail('submission_request_conflict');
      if (!existing.active && input.generationPreparation && !input.retryOfTurnId && (!input.generationContextRevision || input.generationContextRevision !== await contextRevision(entry, existing))) throw fail('generation_context_changed');
      const auth=await authorization(entry, input.turnId);
      // A grouped submission answers each question in order; the last receipt
      // decides whether the work item still waits for the user.
      let adopted = null;
      if (!input.retryOfTurnId) for (const answer of turnAnswers(input)) adopted = await entry.continuity.answer(answer, requestId, input.turnId) || adopted;
      if (adopted) {
        const origin = existing.turns.find(turn => turn.turnId === turnAnswers(input)[0].turnId);
        input = { ...input, workItemId: adopted.workItemId,
          attachments: [...(origin?.attachments || []), ...(input.attachments || [])].filter((item, index, all) => all.findIndex(value => value.resourceId === item.resourceId) === index),
          skills: input.skillMode === 'disabled' ? [] : input.skills?.length ? input.skills : origin?.skills || [],
          selectedNodeIds: input.selectedNodeIds?.length ? input.selectedNodeIds : origin?.selectedNodeIds || [],
          references: input.references?.length ? input.references : origin?.references || [] };
      }
      const agentConfig = turnAgentConfig(existing.active ? existing.active.agentConfig : input.agentConfig, thinkingLevel);
      const skillMode = (existing.active ? existing.active.skillMode : input.skillMode) || 'default';
      skillRoutingMode(input.skills || [], agentConfig, skillMode);
      const modelRef = await turnModel(entry, existing.active, input.retryOfTurnId ? input.modelRef : null, agentConfig);
      input={...input,modelRef,agentConfig,skillMode,toolParameterMode:existing.active ? existing.active.toolParameterMode ?? 'strict' : toolParameterMode,permissionMode:auth?.permissionMode || 'canvas'};
      if (!existing.active) input.usageBefore = await entry.harness.usage(CTX);
      if (!existing.active) {
        entry.budget = null;
        resetTurnAccumulator(entry.turn, input.revisionBefore, input.turnId);
        entry.turn.waitingForAnswer = false; entry.turn.questionRound = false; entry.turn.generationProposals = [];
        entry.turn.partialAnswer = Boolean(adopted && (await entry.continuity.read()).questions.some(question => question.workItemId === adopted.workItemId && question.status === 'waiting_user'));
        entry.turn.canvasId=entry.canvasId;
        entry.turn.supplements = [];
        entry.log.length = 0;
        entry.generation = Object.assign(entry.generation, { aborted: false, intentEpoch: 0, modelEpoch: 0, pendingInput: null, pendingInputError: null });
        const expansion = input.retryOfTurnId && input.submittedContent
          ? { content: input.submittedContent, records: (input.retryLoadedSkills || []).map(({skillName, ...record}) => ({...record, name: skillName ?? record.name, turnId: input.turnId})) }
          : await expandSelectedSkills(entry, existing, input.skills, input.content, input.turnId, Boolean(input.generationPreparation),
            name => onSkillReading?.(hostAction('skill', name, 'running')));
        // Selected skills are expanded by the host, not by a model tool call; record them as visible steps.
        if (expansion.records.length) input = { ...input, hostActions: [...(input.hostActions || []), ...expansion.records.map(record => hostAction('skill', record.name))] };
        const command = await planCommand(entry, input);
        await update(entry, (doc) => {
          // content stays the client's own input (idempotency and history);
          // submittedContent is what the transcript receives, skills included.
          // A retry keeps the original createdAt for ordering; attemptStartedAt
          // is when this attempt began, so elapsed time restarts on retry.
          const attemptStartedAt = new Date().toISOString();
          doc.active = { ...input, logicalTurnId: input.logicalTurnId || input.turnId, requestId, createdAt: input.createdAt || attemptStartedAt, attemptStartedAt, stopped: false,
            effects: JSON.parse(JSON.stringify(entry.turn)), log: [], supplements: input.supplements || [], intentEpoch: 0, modelEpoch: 0,
            submittedContent: expansion.content };
          delete doc.active.retrySkillRouting;
          delete doc.active.retryLoadedSkills;
          for (const key of HOST_OWNED_TURN_KEYS) delete doc.active[key];
          if (command) doc.active.localCommand = command;
          if (entry.profile === 'creation') {
            doc.active.skillRouting = input.retrySkillRouting
              ? { ...JSON.parse(JSON.stringify(input.retrySkillRouting)), stages: [] } : newSkillRouting(input.skills || [], agentConfig, skillMode);
            if (!input.retrySkillRouting) doc.active.skillRouting.matches = expansion.records.map(record => ({
              pin: { skillId: record.skillId, versionId: record.versionId, contentHash: record.contentHash },
              skillName: record.name, reason: '用户指定', status: 'loaded',
            }));
          } else delete doc.active.skillRouting;
          if (expansion.records.length) doc.loadedSkills = [...(doc.loadedSkills || []), ...expansion.records];
        });
      }
      const admitted = (await state(entry)).active;
      hydrate(entry, admitted);
      await entry.configurePermission(input.permissionMode);
      const submission = await entry.root.submit(admitted.localCommand
        ? { type: 'write', requestId, entry: { kind: 'vetra.canvas.command', data: { turnId: admitted.turnId },
            model: [{ role: 'user', content: admitted.content, timestamp: Date.parse(admitted.attemptStartedAt) }] } }
        : { type: 'input', requestId, content: imagePartStore(entry).hydrate(admitted.submittedContent ?? admitted.content), whenBusy: 'reject' }, CTX);
      await update(entry, (doc) => { if (doc.active) doc.active.submissionId = submission.id; });
      return submission;
    });
  }
  // Preparation has no SDK submission yet, but the accepted business input
  // still needs a durable failed receipt instead of an endless observer wait.
  async function failPreparation(entry, input, reason, message = '参考素材读取失败，本轮未调用模型。') {
    return lock(entry.runtimeKey, async () => {
      const existing = await state(entry);
      input = await resolveRetryInput(entry, existing, input);
      const requestId = String(input.requestId || input.turnId || '').trim();
      const finished = existing.turns.find(turn => turn.requestId === requestId);
      if (finished) {
        await completeTurn({ canvasId: entry.canvasId, runtimeKey: entry.runtimeKey, turnId: input.turnId, sessionId: entry.sessionId });
        return publicDurableTurn(finished);
      }
      if (existing.active) throw fail('session_busy');
      await authorization(entry, input.turnId);
      const now = new Date().toISOString();
      const record = { ...publicDurableTurn({ ...input, logicalTurnId: input.logicalTurnId || input.turnId }), requestId, createdAt: input.createdAt || now, attemptStartedAt: now, completedAt: now,
        ...(input.modelRef ? { modelRef: input.modelRef } : {}),
        ...(input.content ? { retryInput: { content: input.content, submittedContent: input.submittedContent || input.content, generationCandidates: input.generationCandidates || [], generationSources: input.generationSources || [], generationContextRevision: input.generationContextRevision || '' } } : {}),
        sessionId: entry.sessionId, status: 'failed', reply: '', toolCalls: [], change: null, proposals: [],
        cancelled: false, error: message, errorReason: reason,
 ...(input.hostActions?.length ? { contentParts: hostActionParts(input.hostActions) } : {}) };
      // Append in place: the tracker stores one spliced record, not the whole history again.
      await update(entry, doc => { doc.turns.push(record); });
      await completeTurn({ canvasId: entry.canvasId, runtimeKey: entry.runtimeKey, turnId: input.turnId, sessionId: entry.sessionId });
      return publicDurableTurn(record);
    });
  }
  async function recover(entry) {
    const active = (await state(entry)).active;
    if (!active) return null;
    hydrate(entry, active);
    // Opening/reading never schedules pending work. Only validated recovery does.
    const auth = await authorization(entry, active.turnId, true);
    if (active.stopped) { await stop(entry); return null; }
    if (auth?.open === false) {
      const admitted = await entry.harness.commit((tx) => tx.submissionByRequest(entry.root.id, active.requestId), CTX);
      const submission = admitted ? await entry.harness.submission(admitted.id, CTX) : null;
      const settled = submission && await submission.status(CTX);
      if (!settled || !['done', 'unanswered'].includes(settled.status)) {
        // Go 已关闭这一轮（停止栅栏、超时清扫或结算已落地），宿主却还没收尾：停掉官方任务并按原流程结算，
        // 没有官方提交时就地记为中断。不能让这个会话从此一直读历史失败、一直处于忙碌。
        // 用户停止已在上面的 stopped 分支处理；走到这里说明不是用户停的，结算要记为中断而不是「已停止」。
        if (submission) {
          await update(entry, doc => { if (doc.active?.requestId === active.requestId) doc.active.closedByAuthority = true; });
          await fenceStop(entry); await entry.root.abort(CTX); return submission;
        }
        await settleLocal(entry, active, { ...publicDurableTurn(active), reply: '', contentParts: [], toolCalls: [...entry.log], cancelled: false,
          error: '这一轮已中断，没有完成。', errorReason: 'turn_interrupted', completedAt: new Date().toISOString(), status: 'failed', sessionId: entry.sessionId });
        return null;
      }
      // No submit/resume: a closed turn may only reconstruct committed history.
      const record = active.result || (active.localCommand
        ? await commandRecord(entry, { ...active, closedByAuthority: true }, settled)
        : await completionRecord(entry, active, settled));
      await settleLocal(entry, active, record);
      return submission;
    }
    if (active.result) {
      await completeRecord(entry, active, active.result);
      return entry.harness.submission(active.submissionId, CTX);
    }
    await turnModel(entry, active);
    // Re-admit persisted supplements by stable request ID before scheduling the
    // original submission. The official queue deduplicates already placed ones.
    for (const input of active.supplementContents || []) {
      await entry.root.submit({ type: 'input', requestId: `supplement:${input.requestId}`,
        content: supplementContent(input.requestId, input.content), whenBusy: 'steer' }, CTX);
    }
    return submit(entry, active);
  }
  async function supplement(entry, { requestId, content, input = {} }) {
    if (entry.completing || entry.generation.aborted || entry.input?.localCommand) throw fail('session_not_running');
    return lock(entry.runtimeKey, async () => {
      if (entry.completing || entry.generation.aborted) throw fail('session_not_running');
      const active = (await state(entry)).active;
      if (!active || active.stopped || !requestId || !content || (input.expectedTurnId && input.expectedTurnId !== active.turnId)) throw fail('session_not_running');
      if (active.generationPreparation) throw fail('generation_preparation_busy');
      await authorization(entry, active.turnId);
      if (entry.generation.aborted) throw fail('session_not_running');
      const previous = (active.supplementContents || []).find((input) => input.requestId === requestId);
      if (previous && JSON.stringify(previous.rawContent ?? previous.content) !== JSON.stringify(content)) throw fail('submission_request_conflict');
      if (previous) return entry.root.submit({ type: 'input', requestId: `supplement:${requestId}`, content: supplementContent(requestId, previous.content), whenBusy: 'steer' }, CTX);
      const override = input.skillMode || (input.skills?.length ? 'explicit' : 'default');
      const routingMode = skillRoutingMode(input.skills || [], active.agentConfig, override);
      const expansion = await expandSelectedSkills(entry, await state(entry), input.skills, content, active.turnId);
      if (entry.generation.aborted) throw fail('session_not_running');
      entry.generation.intentEpoch += 1;
      await update(entry, (doc) => {
        if (!doc.active || doc.active.stopped || entry.generation.aborted) throw fail('session_not_running');
        const ids = doc.active.supplementIds || [];
        if (!ids.includes(requestId)) {
          doc.active.supplementIds = [...ids, requestId];
          const message = String(input.message ?? (typeof content === 'string' ? content : ''));
          doc.active.supplements = [...doc.active.supplements, message];
          doc.active.supplementInputs = [...(doc.active.supplementInputs || []), { requestId, message,
            ...(input.referenceLabels?.length ? { referenceLabels: input.referenceLabels } : {}),
            attachments: input.attachments || [], skills: input.skills || [], skillMode: override }];
          doc.active.supplementContents = [...(doc.active.supplementContents || []),
            expansion.records.length ? { requestId, content: expansion.content, rawContent: content } : { requestId, content }];
          if (expansion.records.length) doc.loadedSkills = [...(doc.loadedSkills || []), ...expansion.records];
          doc.active.intentEpoch = entry.generation.intentEpoch;
          if (entry.profile === 'creation') {
            const route = doc.active.skillRouting ||= newSkillRouting(doc.active.skills || [], doc.active.agentConfig, doc.active.skillMode);
            const selected = input.skills || [];
            const mode = routingMode;
            route.changes.push({ requestId, mode, selected });
            route.mode = mode; route.selected = selected;
            for (const record of expansion.records) if (!route.matches.some(match => sameSkillPin(match.pin, record))) {
              route.matches.push({ pin: { skillId: record.skillId, versionId: record.versionId, contentHash: record.contentHash },
                skillName: record.name, reason: '用户补充指定', status: 'loaded' });
            }
          }
        }
      });
      entry.turn.supplements = (await state(entry)).active?.supplements || [];
      hydrate(entry, (await state(entry)).active);
      if (entry.generation.aborted) throw fail('session_not_running');
      const queued = await entry.root.submit({ type: 'input', requestId: `supplement:${requestId}`, content: supplementContent(requestId, expansion.content), whenBusy: 'steer' }, CTX);
      return queued;
    });
  }
  function beginPendingInput(entry) {
    if (entry.completing || entry.input?.localCommand) throw fail('session_not_running');
    if (entry.generation.pendingInput?.state === 'pending') throw fail('supplement_preparation_pending');
    if (entry.generation.pendingInputError || entry.generation.aborted) throw fail('session_not_running');
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    // The HTTP preparation may reject before the next official generation hook
    // awaits it. Keep rejection handled while retaining the rejecting promise.
    promise.catch(() => {});
    const pending = { state: 'pending', promise };
    pending.cancel = () => {
      if (pending.state !== 'pending') return;
      pending.state = 'cancelled'; resolve();
      if (entry.generation.pendingInput === pending) entry.generation.pendingInput = null;
    };
    entry.generation.pendingInput = pending;
    entry.generation.modelEpoch = -1;
    return {
      resolve() {
        if (pending.state !== 'pending') return;
        pending.state = 'resolved'; resolve();
        if (entry.generation.pendingInput === pending) entry.generation.pendingInput = null;
      },
      reject(error) {
        if (pending.state !== 'pending') return;
        const reason = error?.reason || 'supplement_preparation_failed';
        entry.generation.pendingInputError = { reason, message: String(error?.message || reason) };
        pending.state = 'rejected'; reject(fail(reason));
        // End any older in-flight response as well; it must not finish the
        // business turn successfully after the latest user input was rejected.
        void entry.root.abort(CTX).catch(abortError => onReport(abortError, { sessionId: entry.sessionId, runtimeKey: entry.runtimeKey, phase: 'abort_rejected_input' }));
      },
    };
  }
  // Display names only; ids that are not in this turn's catalog or pins stay unnamed.
  function skillNameLookup(entry, doc) {
    const names = new Map();
    for (const item of entry.skillCatalog?.items || []) names.set(item.pin.skillId, item.name);
    for (const pin of [...(doc?.active?.skills || []), ...(doc?.active?.skillRouting?.selected || [])]) if (pin.skillName) names.set(pin.skillId, pin.skillName);
    for (const record of doc?.loadedSkills || []) if (record.name) names.set(record.skillId, record.name);
    return id => names.get(id);
  }
  async function wait(entry, submission, { onEvent = () => {}, signal } = {}) {
    const context = signal ? withAbortSignal(signal, CTX) : CTX;
    const admitted = await submission.status(context);
    if (admitted.type === 'write') {
      const settled = await submission.wait(context);
      return lock(entry.runtimeKey, async () => {
        const doc = await state(entry);
        if (doc.active?.submissionId !== submission.id) return doc.turns.find(turn => turn.submissionId === submission.id) || null;
        const active = doc.active;
        const record = active.result || await commandRecord(entry, active, settled);
        await update(entry, value => { value.active.result = record; });
        return completeRecord(entry, active, record);
      });
    }
    const admittedDoc = await state(entry);
    const content = createDurableContentView({ after: admitted.entry, skillName: skillNameLookup(entry, admittedDoc), liveThinking: entry.profile !== 'canvas' });
    const hostParts = hostActionParts(admittedDoc.active?.submissionId === submission.id ? admittedDoc.active.hostActions : undefined);
    let lastContent;
    const publishEvent = async (event) => {
      await onEvent(event);
      if (['snapshot', 'message_end', 'compaction_end'].includes(event.type)) {
        await onEvent({ type: 'context_usage', usage: await readContextUsage(entry), sessionId: entry.sessionId });
      }
      const viewParts = content.update(event);
      const parts = viewParts === null ? null : [...hostParts, ...viewParts];
      if (parts === null) return;
      const serialized = JSON.stringify(parts);
      if (serialized === lastContent) return;
      lastContent = serialized;
      entry.publicContent = { submissionId: submission.id, parts };
      await onEvent({ type: 'assistant_content', parts });
    };
    const stream = await watchEvents(entry.harness, entry.root.id, context);
    try {
      await publishEvent({ type: 'snapshot', ...stream.snapshot, sessionId: entry.sessionId });
      stream.start(async (events) => { for (const event of events) await publishEvent(event); });
      const original = await submission.wait(context);
      for (;;) {
        // Never hold the canvas admission lock while waiting for image prep or
        // official generations: supplement() needs that lock to admit inputs.
        const pending = entry.generation.pendingInput;
        if (pending?.state === 'pending') await pending.promise.catch(() => {});
        const snapshot = await state(entry);
        if (!snapshot.active) return snapshot.turns.find((turn) => turn.submissionId === submission.id) || null;
        const ids = [...(snapshot.active.supplementIds || [])];
        let settled = original;
        for (const id of ids) {
          const admitted = await entry.harness.commit((tx) => tx.submissionByRequest(entry.root.id, `supplement:${id}`), CTX);
          if (!admitted) {
            // The host persists supplemental metadata before official admission.
            // A stop in that exact gap must not admit it during cancellation or
            // recovery. The fenced turn can settle using existing official work.
            if (snapshot.active.stopped || entry.generation.aborted) continue;
            throw fail('supplement_submission_missing');
          }
          const supplemental = await entry.harness.submission(admitted.id, CTX);
          settled = await supplemental.wait(context);
        }
        const result = await lock(entry.runtimeKey, async () => {
          const current = await state(entry);
          if (!current.active) return { done: true, record: current.turns.find((turn) => turn.submissionId === submission.id) || null };
          if (entry.generation.pendingInput?.state === 'pending' || JSON.stringify(current.active.supplementIds || []) !== JSON.stringify(ids)) return { done: false };
          entry.completing = true;
          try {
            const active = current.active;
            const record = active.result || await completionRecord(entry, active, settled);
            await update(entry, (doc) => { if (doc.active?.requestId === active.requestId) doc.active.result = record; });
            // Retain active.result until Go acknowledges. Recovery can retry
            // that completion without scheduling any more model work.
            return { done: true, record: await completeRecord(entry, active, record) };
          } finally { entry.completing = false; }
        });
        if (result.done) return result.record;
      }
    } finally { await stream.stop(); }
  }
  // Passive submissions have no model answer. Use the same authorization, Go
  // operation identity, write barriers, business settlement and undo as model calls.
  async function commandRecord(entry, active, settled) {
    const command = active.localCommand;
    const callId = `command-${active.turnId}`;
    let reply = '', error = null, errorReason = null;
    const stopped = active.stopped || entry.generation.aborted;
    if (active.closedByAuthority || settled.status !== 'done') {
      errorReason = 'turn_interrupted';
      error = '操作已中断，请核对画布。';
    } else if (!stopped) {
      try {
        await authorization(entry, active.turnId);
        if ((active.projectRules?.hash || '') !== (entry.generation.projectRules?.hash || '')) throw fail('context_project_rules_changed');
        const tool = commandTool(entry, command);
        if (!tool || await waitingForAnswer(entry)) throw fail('scope_denied');
        const output = await runWithBudget(entry, () => tool.execute(callId, command.args));
        const { result } = JSON.parse(output.content[0].text);
        if (result?.canvasId !== entry.canvasId) throw fail('canvas_receipt_missing');
        reply = commandReply(command, result);
      } catch (cause) {
        errorReason = cause.reason || 'ops_failed';
        error = toolOutcome(command.name, { isError: true, content: [{ type: 'text', text: `${errorReason}:` }] }) || '操作未能确认，请核对画布。';
      }
    }
    const cancelled = Boolean(stopped || entry.generation.aborted);
    const change = turnChange(entry.turn);
    const record = { ...publicDurableTurn(active), reply, error, errorReason, cancelled, change,
      toolCalls: [...entry.log], contentParts: [], proposals: [], status: error ? 'failed' : 'done',
      completedAt: new Date().toISOString(), sessionId: entry.sessionId };
    const outcome = reply || (cancelled ? '已停止' : error);
    const receipt = await entry.root.submit({ type: 'write', requestId: `receipt:${active.requestId}`,
      entry: { kind: 'vetra.canvas.receipt', data: { turnId: active.turnId }, model: [{ role: 'user', timestamp: Date.parse(active.attemptStartedAt),
        content: `[画布操作回执，仅作历史记录] ${outcome} ${JSON.stringify({ revision: change?.revisionAfter, created: change?.createdNodeIds, updated: change?.updatedNodeIds })}` }] } }, CTX);
    await receipt.wait(CTX);
    return record;
  }
  async function completionRecord(entry, active, settled) {
    // The official settlement points at its exact answer entry. Never take the
    // last assistant in transcript: it may belong to a previous successful turn.
    const answer = settled.answer ? await entry.harness.commit((tx) => tx.entry(settled.answer), CTX) : null;
    let assistant = answer?.model?.find((message) => message.role === 'assistant');
    if (active.stopped || settled.reason === 'aborted') {
      // Official abort converts its committed partial into an assistant entry.
      // Scope strictly after this submission's own user entry, never prior turns.
      const original = active.submissionId ? await entry.harness.submission(active.submissionId, CTX) : null;
      const originalStatus = original ? await original.status(CTX) : null;
      const lowerBound = originalStatus?.entry ?? settled.entry;
      if (lowerBound !== undefined) {
        const view = await entry.root.context(CTX);
        const partial = view.entries.filter((item) => item.id > lowerBound).flatMap((item) => item.model || [])
          .filter((message) => message.role === 'assistant' && message.stopReason === 'aborted').at(-1);
        if (partial) assistant = partial;
      }
    }
    const latest = await state(entry);
    const preparationError = entry.generation.pendingInputError ||
      (latest.active?.turnId === active.turnId ? latest.active.contextError : active.contextError);
    const change = turnChange(entry.turn);
    const hasDelivery = Boolean(change || entry.turn.questions?.length || entry.turn.proposals?.length || entry.turn.generationProposals?.length ||
      entry.log.some(call => call.isError === false && call.readOnly === false));
    const generationCandidate = latest.active?.turnId === active.turnId
      ? latest.active.generationContextCandidate : active.generationContextCandidate;
    const currentGenerationCandidate = generationCandidate && generationCandidate.intentEpoch === (latest.active?.intentEpoch ?? active.intentEpoch ?? 0)
      ? generationCandidate.args : null;
    const partialReply = assistant?.content?.filter(block => block.type === 'text').map(block => block.text).join('') || '';
    // Go 已先关闭这一轮（宿主崩溃、断线或回执丢失后的清扫），宿主恢复时才停掉官方任务：这是中断，不是用户停止。
    const closedByAuthority = (latest.active?.turnId === active.turnId ? latest.active : active).closedByAuthority;
    let completion = closedByAuthority ? { reply: partialReply, cancelled: false, error: '这一轮已中断，没有完成。', errorReason: 'turn_interrupted' }
      : preparationError ? { reply: partialReply, cancelled: false, error: preparationError.message, errorReason: preparationError.reason } : durableCompletion(settled, assistant, entry.budget?.failure, active.stopped, { hasDelivery: hasDelivery || Boolean(currentGenerationCandidate) });
    let generationContext;
    if (active.generationPreparation) {
      const samplingFailure = !preparationError && !entry.budget?.failure && !completion.cancelled && completion.error
        ? generationContextSamplingFailure(completion.error) : null;
      if (samplingFailure) {
        completion = { ...completion, reply: '', ...samplingFailure };
      } else if (!preparationError && !completion.error && !completion.cancelled && currentGenerationCandidate) {
        try {
          const parsed = parseGenerationContext(JSON.stringify(currentGenerationCandidate), active.generationCandidates || [], active.generationPreparation, preparationInput(active));
          const snapshot = latest.active?.contextSnapshot;
          // Go only accepts inherited excerpts registered in the frozen projection.
          if (snapshot) parsed.contextSnapshot = parsed.constraints?.length
            ? await entry.continuity.coverGenerationConstraints(parsed.constraints, snapshot, active.turnId) : snapshot;
          generationContext = parsed;
          completion = { ...completion, reply: generationContext.status === 'needs_clarification' ? generationContext.question : generationContext.status === 'not_generation' ? generationContext.reply : '' };
        } catch (error) {
          completion = { ...completion, reply: '', error: '生成上下文未通过校验，尚未发起媒体生成，请重试。', errorReason: error.reason || error.message };
        }
      } else if (!preparationError && !completion.cancelled && (latest.active?.generationContextRejections || active.generationContextRejections)?.length) {
        const rejected = (latest.active?.generationContextRejections || active.generationContextRejections).at(-1);
        completion = { ...completion, reply: '', error: '生成要求多次未通过校验，尚未发起媒体生成，请调整描述或素材后重试。', errorReason: rejected.reason };
      } else if (!preparationError && !completion.error && !completion.cancelled) {
        completion = { ...completion, reply: '', error: '模型未通过结构化结果通道提交生成上下文，尚未发起媒体生成。请重试。', errorReason: 'generation_context_missing' };
      } else completion = { ...completion, reply: '' };
    }
    const loadedSkills = publicLoadedSkills(latest.loadedSkills).filter(skill => skill.turnId === active.turnId);
    const contextReport = latest.active?.turnId === active.turnId ? latest.active.contextReport : active.contextReport;
    const content = await turnContent(entry, latest, [active], true);
    const receipt = entry.turn.receiptReply;
    if (receipt && !completion.cancelled && !completion.error && receipt.epoch === active.intentEpoch &&
        assistant?.content?.some(block => block.type === 'toolCall' && block.id === receipt.id)) {
      completion.reply = receipt.reply;
      content.set(active.turnId, [...(content.get(active.turnId) || []), { type: 'text', id: `receipt-${receipt.id}`, text: receipt.reply }]);
    }
    const blocks = value => typeof value === 'string' ? [{type: 'text', text: value}] : value || [];
    const supplementBlocks = (active.supplementContents || []).flatMap(item => blocks(item.content));
    const workItemId = latest.active?.workItemId || active.workItemId;
    const workState = (await entry.continuity.read()).workItems.find(item => item.id === workItemId)?.status;
    const retryContent = imagePartStore(entry).store([...blocks(active.content), ...supplementBlocks], active.turnId);
    const retrySubmittedContent = imagePartStore(entry).store([...blocks(active.submittedContent || active.content), ...supplementBlocks], active.turnId);
    const generationContent = active.generationPreparation ? imagePartStore(entry).store(blocks(active.content), active.turnId) : null;
    return { ...publicDurableTurn(active), ...completion, contextUsage: await readContextUsage(entry), completedAt: new Date().toISOString(),
      ...(latest.active?.skillRouting ? { skillRouting: latest.active.skillRouting } : {}),
      modelRef: active.modelRef,
      retryInput: { content: retryContent, submittedContent: retrySubmittedContent, generationCandidates: active.generationCandidates || [], generationSources: active.generationSources || [], generationContextRevision: active.generationContextRevision || '' },
      ...(active.generationPreparation ? { ...(generationContext ? { generationContext } : {}), generationInput: { content: generationContent, generationCandidates: active.generationCandidates || [], generationSources: active.generationSources || [], generationContextRevision: active.generationContextRevision || '' }, contentParts: [...(content.get(active.turnId) || []).filter(part => part.type === 'tool'), ...(completion.reply ? [{ type: 'text', id: 'generation-context', text: completion.reply }] : [])] } : content.has(active.turnId) ? { contentParts: content.get(active.turnId) } : {}),
      loadedSkills, contextReport: { ...(contextReport || {}), usage: usageDifference(active.usageBefore, await entry.harness.usage(CTX)) },
      toolCalls: [...entry.log], questions: entry.turn.questions || [], plan: entry.turn.plan || [], change, proposals: [...entry.turn.proposals], generationProposals: [...entry.turn.generationProposals || []],
      ...(workItemId ? { workItemId } : {}),
      ...(workState ? { workState } : {}),
      status: settled.status, sessionId: entry.sessionId };
  }
  async function completeRecord(entry, active, record) {
    const acknowledge = value => completeTurn({ canvasId: entry.canvasId, runtimeKey: entry.runtimeKey, turnId: active.turnId, sessionId: entry.sessionId,
      record: {...publicDurableTurn(value), ...(value.generationContext ? {generationContext: value.generationContext} : {})} });
    try { await acknowledge(record); }
    catch (error) {
      if (error?.reason !== 'generation_context_conflict' || !active.generationPreparation || !record.generationContext) throw error;
      // A rejected context cannot become valid by replaying it. Persist failure
      // before finalizing, so a lost acknowledgement retries without that context.
      record = { ...record, reply: '', contentParts: [], status: 'failed',
        error: '生成上下文未通过校验，尚未发起媒体生成，请重试。', errorReason: error.reason };
      delete record.generationContext;
      await update(entry, doc => { if (doc.active?.requestId === active.requestId) doc.active.result = record; });
      await acknowledge(record);
    }
    await settleLocal(entry, active, record);
    return record;
  }
  async function settleLocal(entry, active, record) {
    await update(entry, (doc) => {
      if (doc.active?.requestId === active.requestId) { doc.turns.push(record); doc.active = null; }
    });
    delete entry.turn[canvasReadSnapshot];
    entry.busy = false;
  }
  async function fenceStop(entry) {
    entry.generation.aborted = true;
    // A user stop owns cancellation; it must not wait for an unrelated image
    // decoder/network response, nor turn a late prep failure into a run error.
    entry.generation.pendingInput?.cancel?.();
    await update(entry, (doc) => { if (doc.active) doc.active.stopped = true; });
  }
  async function stop(entry) {
    await fenceStop(entry);
    await entry.root.abort(CTX);
    const active = (await state(entry)).active;
    if (active?.submissionId) {
      const submission = await entry.harness.submission(active.submissionId, CTX);
      if (submission) return wait(entry, submission);
    }
  }
  async function purgeCreationConversation(conversationId) {
    const id = String(conversationId || '').trim();
    if (!id || id.length > 80) throw fail('invalid_conversation_id');
    const runtimeKey = `creation:${id}`;
    return lock(runtimeKey, async () => {
      const entry = sessions.get(runtimeKey);
      if (entry?.busy) throw fail('conversation_busy');
      if (entry) {
        await entry.harness.close(CTX);
        sessions.delete(runtimeKey);
      }
      for (const target of [directory(runtimeKey), workspaceDirectory(runtimeKey)]) {
        fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
      return { purged: true };
    });
  }
  async function history(canvasId, sessionId, page) {
    // A directory scan can see a new manifest before its Harness is installed.
    // Opening a second writer then would allocate duplicate SQLite record IDs.
    return lock(canvasId, () => readHistory(canvasId, sessionId, page));
  }
  async function readHistory(canvasId, sessionId, page) {
    const cached = sessions.get(canvasId);
    const entry = cached?.sessionId === sessionId ? cached : await open(canvasId, sessionId);
    try {
      const value = await state(entry);
      const continuity = await entry.continuity.read();
      const projection = page ? durableHistoryPage(value.turns, page) : {turns: projectRetryTurns(value.turns)};
      const targets = [...projection.turns.filter(turn => turn.contentParts === undefined), ...(value.active ? [value.active] : [])];
      const content = targets.length ? await turnContent(entry, value, targets) : new Map();
      const historicalIds = await historicalToolCallIds(entry, projection.turns);
      const present = (turn, running = false) => {
        const result = publicDurableTurn(turn, running);
        if (!result) return result;
        if (result.questions?.length) result.questions = result.questions.map(question => continuity.questions.find(item => item.id === question.id && item.turnId === turn.turnId) || question);
        if (content.has(turn.turnId)) result.contentParts = content.get(turn.turnId);
        if (result.toolCalls && historicalIds.size) {
          const namesById = new Map(result.contentParts?.filter(part => part.type === 'tool').map(part => [part.toolCallId, part.toolName]));
          result.toolCalls = result.toolCalls.map(call => {
            if (namesById.has(call.toolCallId)) return call;
            const toolCallId = historicalIds.get(call.toolCallId);
            return namesById.get(toolCallId) === call.tool.replaceAll('.', '_') ? { ...call, toolCallId } : call;
          });
        }
        if (running && entry.publicContent?.submissionId === turn.submissionId) result.contentParts = turn.generationPreparation ? entry.publicContent.parts.filter(part => part.type === 'tool') : entry.publicContent.parts;
        return result;
      };
      return { sessionId, contextUsage: await readContextUsage(entry), ...projection, turns: projection.turns.map(turn => present(turn)),
        rejectedRequests: value.rejectedRequests || [],
        active: present(value.active, true), loadedSkills: publicLoadedSkills(value.loadedSkills) };
    }
    finally { if (entry !== cached) await entry.harness.close(CTX); }
  }
  async function historicalToolCallIds(entry, turns) {
    const ids = new Set(turns.flatMap(turn => (turn.toolCalls || []).map(call => call.toolCallId)
      .filter(id => typeof id === 'string' && /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id)))));
    if (!ids.size) return new Map();
    return entry.harness.commit(async tx => {
      const callIds = new Map();
      for (const id of ids) {
        const task = await tx.task(Number(id));
        if (task?.conversationId === entry.root.id && task.kind === 'pi.tool' && task.input?.kind === 'model' && task.input.callId) {
          callIds.set(id, task.input.callId);
        }
      }
      return callIds;
    }, CTX);
  }
  // 压缩只缩短模型看到的上下文，旧条目仍在存储里。展示按存储里的完整历史投影，
  // 否则压缩切在一轮中间时，这一轮前半段的回复和工具步骤会从记录里消失。
  async function storedEntries(entry, minEntryId) {
    const items = [];
    let cursor;
    do {
      const page = await entry.root.entries({ order: 'ascending', minEntryId }, 200, cursor, CTX);
      items.push(...page.items); cursor = page.next;
    } while (cursor);
    return items;
  }
  async function turnBoundaries(entry, doc) {
    const rounds = [];
    await entry.harness.commit(async tx => {
      for (const turn of [...doc.turns, ...(doc.active ? [doc.active] : [])]) {
        if (!turn.submissionId || !turn.requestId) continue;
        const submission = await tx.submission(turn.submissionId);
        if (!submission || submission.conversationId !== entry.root.id || submission.requestId !== turn.requestId || submission.entry === undefined) continue;
        rounds.push({ turn, after: submission.entry });
      }
    }, CTX);
    rounds.sort((a, b) => a.after - b.after);
    return rounds;
  }
  async function turnContent(entry, doc, targets, terminalOverride = false) {
    const rounds = await turnBoundaries(entry, doc);
    const ids = new Set(targets.map(turn => turn.turnId)), output = new Map();
    const first = rounds.find(round => ids.has(round.turn.turnId));
    const stored = first ? await storedEntries(entry, first.after + 1) : [];
    const skillName = skillNameLookup(entry, doc);
    rounds.forEach((round, index) => {
      if (!ids.has(round.turn.turnId)) return;
      const parts = [...hostActionParts(round.turn.hostActions), ...durableContentParts(stored, { after: round.after, skillName, liveThinking: entry.profile !== 'canvas',
        before: rounds[index + 1]?.after ?? Infinity, terminal: terminalOverride || round.turn !== doc.active || Boolean(round.turn.result) })];
      // 生成准备的正文是结构化结果，只保留执行步骤。
      output.set(round.turn.turnId, round.turn.generationPreparation ? parts.filter(part => part.type === 'tool') : parts);
    });
    return output;
  }
  async function thinking(canvasId, sessionId, turnId) {
    const cached = sessions.get(canvasId);
    // 读取旧会话不切换当前会话，也不打断正在执行的轮次。
    const entry = cached?.sessionId === sessionId ? cached : await open(canvasId, sessionId);
    try {
      const doc = await state(entry);
      const rounds = await turnBoundaries(entry, doc);
      const index = rounds.findIndex(round => round.turn.turnId === turnId);
      if (index < 0) throw fail('turn_not_found');
      const after = rounds[index].after, before = rounds[index + 1]?.after ?? Infinity;
      const entries = [];
      let cursor;
      do {
        const page = await entry.root.entries({ order: 'ascending', minEntryId: after + 1 }, 200, cursor, CTX);
        entries.push(...page.items.filter(item => item.id < before));
        if (page.items.some(item => item.id >= before)) break;
        cursor = page.next;
      } while (cursor);
      return durableThinkingParts(entries);
    } finally {
      if (entry !== cached) await entry.harness.close(CTX);
    }
  }
  async function status(entry) {
    const value = await state(entry);
    const inspection = await entry.harness.inspect(CTX);
    return { sessionId: entry.sessionId, kind: 'durable', active: publicDurableTurn(value.active, true),
      inspection: { scheduling: inspection.scheduling,
        tasks: inspection.tasks.map((task) => ({ id: task.record.id, state: task.state.kind })),
        submissions: inspection.submissions.map((submission) => ({ id: submission.id, status: submission.status })) } };
  }
  async function listCanvasSessions(canvasId) {
    const dir = durableDirectory(canvasId);
    if (!fs.existsSync(dir)) return [];
    const out = [];
    for (const name of fs.readdirSync(dir).filter((file) => /^[a-f0-9-]{36}\.json$/.test(file))) {
      const info = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      const value = await history(canvasId, info.sessionId);
      out.push({ sessionId: info.sessionId, kind: 'durable', title: sessionTitle(value.turns, value.loadedSkills),
        updatedAt: value.turns.at(-1)?.createdAt || info.createdAt, turnCount: value.turns.length });
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  async function disposeAll() {
    closed = true;
    await Promise.allSettled([...locks.values()]);
    const entries = [...sessions.values()]; sessions.clear();
    for (const entry of entries) await entry.harness.close(CTX);
    return entries.length;
  }
  async function checkpointClosedSession(canvasId, sessionId) {
    return lock(canvasId, async () => {
      if (sessions.has(canvasId)) return { compacted: false, reason: 'session_open' };
      const entry = await open(canvasId, sessionId);
      try {
        for (let index = 0; index < HOST_STATE_CHECKPOINT_DELTAS; index++) {
          await update(entry, doc => { doc.storageCompactionMarker = `${Date.now()}-${index}`; });
        }
        return { compacted: true };
      } finally {
        await entry.harness.close(CTX);
      }
    });
  }
  async function generationInput(entry, requestId) {
    const doc = await state(entry);
    const record = doc.active?.requestId === requestId ? doc.active : doc.turns.find(turn => turn.requestId === requestId);
    if (!record?.generationPreparation) return null;
    const frozen = record.generationInput || { content: record.content, generationCandidates: record.generationCandidates || [], generationSources: record.generationSources || [], generationContextRevision: record.generationContextRevision || '' };
    return { ...frozen, content: imagePartStore(entry).hydrate(frozen.content) };
  }
  async function resolveRetryInput(entry, existing, input) {
    try { return durableRetryInput(existing.turns, input); }
    catch (error) {
      if (!['retry_turn_invalid', 'retry_turn_superseded', 'retry_input_unavailable'].includes(error?.reason)) throw error;
      const requestId = String(input.requestId || input.turnId || '').trim();
      if (requestId && input.turnId && !existing.active && !existing.turns.some(turn => turn.requestId === requestId)) {
        await update(entry, doc => {
          if (!(doc.rejectedRequests || []).some(receipt => receipt.requestId === requestId))
            doc.rejectedRequests = [...doc.rejectedRequests || [], { requestId, turnId: input.turnId, errorReason: error.reason, completedAt: new Date().toISOString() }];
        });
      }
      error.admission = 'rejected';
      throw error;
    }
  }
  async function retryInput(entry, input) {
    return lock(entry.runtimeKey, async () => resolveRetryInput(entry, await state(entry), input));
  }
  async function cancelQuestions(runtimeKey, sessionId, turnId, groupId) {
    return lock(runtimeKey, async () => {
      const cached = sessions.get(runtimeKey);
      const entry = cached?.sessionId === sessionId ? cached : await open(runtimeKey, sessionId);
      try {
        const value = await state(entry);
        if (value.active || entry.busy) throw fail('session_busy');
        const turn = value.turns.find(item => item.turnId === turnId);
        if (!turn || turn.error || turn.cancelled || turn.undone || !turn.questions?.some(question => question.groupId === groupId)) {
          throw fail('creation_question_expired');
        }
        return { questionIds: await entry.continuity.cancelQuestions(turnId, groupId) };
      } finally {
        if (entry !== cached) await entry.harness.close(CTX);
      }
    });
  }
  return { sessions, createSession, handoffSession, activateSession, ensureSession, submit, planCommand, creationReceipt, preparationFailure, failPreparation, generationSnapshot, generationInput, retryInput, recover, supplement, beginPendingInput, fenceStop, wait,
    stop, cancelQuestions, history, thinking, status, listCanvasSessions, disposeAll, purgeCreationConversation, checkpointClosedSession };
}
