import { CANVAS_IDENTITY, CANVAS_ENTRY_RULES, CANVAS_MEDIA_PRODUCTION_RULES } from './system-prompt.mjs';
import { CREATION_SYSTEM_PROMPT } from './creation-system-prompt.mjs';
import { CONVERSATION_CONTEXT_RULES, GENERATION_CONTEXT_RULES, GENERATION_POLISH_RULES, GENERATION_POLISH_SKILL_RULE, generationSourceChoices } from './conversation-context.mjs';
import { compileContext, contextDigest } from './context-compile.mjs';
import { requireContextSource } from './context-policy.mjs';
import { sourceText } from './context-continuity.mjs';

const newline = String.fromCharCode(10);
const taskMaterialsByteLimit = 16000;

// Durable stores system section deltas. Present their latest dynamic values
// once, keeping the stable prefix, tool declarations and conversation intact.
const liveCanvasSections = new Set(['vetra_task_context', 'vetra_continuity', 'vetra_history_anchors']);
export function projectCanvasHistory(messages, activeText) {
  const latest = {};
  const start = activeText ? messages.findLastIndex(message => message.role === 'user' && sourceText(message.content).trim() === activeText) : -1;
  const projected = [];
  for (const [index, message] of messages.entries()) {
    if (message.role === 'system' && message.sections) {
      const sections = { ...message.sections };
      for (const key of liveCanvasSections) {
        if (!Object.hasOwn(sections, key)) continue;
        latest[key] = sections[key];
        delete sections[key];
      }
      if (message.content || Object.keys(sections).length || message.toolsAdded?.length || message.toolsRemoved?.length) {
        projected.push({ ...message, sections });
      }
      continue;
    }
    if (index < start && message.role === 'toolResult' && message.toolName === 'canvas_get' && !message.isError &&
        message.content?.length === 1 && message.content[0].type === 'text' && message.content[0].text.length > 512) {
      let result;
      try { result = JSON.parse(message.content[0].text)?.result; } catch { /* Historical non-JSON tool replies stay intact. */ }
      const revision = result?.revision ?? result?.canvas?.revision;
      if (result?.canvasId && Number.isSafeInteger(revision)) {
        const text = JSON.stringify({ canvasId: result.canvasId, revision, note: '历史画布快照已省略，需要原文请按当前版本读取。' });
        projected.push({ ...message, content: [{ type: 'text', text }] });
        continue;
      }
    }
    projected.push(message);
  }
  const sections = Object.fromEntries(Object.entries(latest).filter(([, value]) => value != null));
  if (Object.keys(sections).length) {
    // Keep the user's request and its tool exchanges together, including the
    // trailing user/tool role expected by completion providers.
    const user = start < 0 ? projected.findLastIndex(message => message.role === 'user') : projected.indexOf(messages[start]);
    const at = user < 0 ? projected.length : user;
    projected.splice(at, 0, { role: 'system', content: '', sections, timestamp: messages.at(-1).timestamp });
  }
  return projected;
}

function serializeTaskMaterials(task) {
  const full = JSON.stringify(task);
  if (Buffer.byteLength(full, 'utf8') <= taskMaterialsByteLimit) return full;

  // Only shorten the task text duplicated from the user message; target IDs
  // and material references must remain complete in this section.
  const originalBytes = Buffer.byteLength(task.task, 'utf8');
  const serialize = text => JSON.stringify({ ...task, task: text, truncation: {
    task: { originalBytes, retainedBytes: Buffer.byteLength(text, 'utf8'), source: 'current-user-message' },
  } });
  let result = serialize('');
  if (Buffer.byteLength(result, 'utf8') > taskMaterialsByteLimit) {
    throw Object.assign(new Error('任务引用、选区或附件信息超出上下文预算，请减少本轮材料后重试。'), { reason: 'context_materials_too_large' });
  }
  const characters = Array.from(task.task);
  let low = 0, high = Math.min(characters.length, taskMaterialsByteLimit);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const candidate = serialize(characters.slice(0, middle).join(''));
    if (Buffer.byteLength(candidate, 'utf8') <= taskMaterialsByteLimit) {
      low = middle;
      result = candidate;
    } else high = middle - 1;
  }
  return result;
}

// Rebuild from durable receipts even after transcript compaction. Only project
// identities and field names, never raw drafts, media bytes or error text.
function canvasProgress(active, budget) {
  if (!active?.effects?.canvasId || !active.log?.length) return '';
  const reads = new Set(), writes = new Set(), blocked = new Set();
  for (const { tool, args = {}, isError, errorReason, readOnly } of active.log) {
    if (tool === 'canvas.nodes.update') {
      if (!isError || errorReason === 'revision_conflict') {
        const targets = isError ? blocked : writes;
        for (const { nodeId, sourceNodeId, edit, ...patch } of args.updates || []) {
          if (sourceNodeId || edit || args.edit) patch.content = true;
          targets.add(JSON.stringify([tool, args.canvasId, nodeId, Object.keys(patch)]));
        }
      }
      continue;
    }
    if (isError) {
      if (errorReason === 'revision_conflict') blocked.add(JSON.stringify([args.canvasId, args.nodeId, Object.keys(args.patch || {})]));
      continue;
    }
    if (tool === 'skill.file') reads.add(JSON.stringify([tool, args.skillId, args.path]));
    if (tool === 'media.overview' || tool === 'document.read') reads.add(JSON.stringify([tool, args.canvasId, args.nodeId, args.resourceId || args.assetId]));
    if (tool === 'canvas.get') reads.add(JSON.stringify([tool, args.canvasId, args.readView || {}]));
    if (readOnly === false && tool.startsWith('canvas.')) writes.add(JSON.stringify([tool, args.canvasId, args.nodeId || args.nodeIds, Object.keys(args.patch || {})]));
  }
  const recent = items => [...items].filter(item => item.length <= 280).slice(-16).map(item => JSON.parse(item));
  const progress = { stepsLeft: budget?.maxToolSteps ? Math.max(0, budget.maxToolSteps - budget.toolSteps) : undefined,
    created: active.effects.createdNodeIds?.slice(-24), writes: recent(writes), conflicts: recent(blocked), reads: recent(reads) };
  for (const field of ['reads', 'writes', 'created', 'conflicts']) {
    while (progress[field]?.length && Buffer.byteLength(JSON.stringify(progress)) > 3500) progress[field].shift();
  }
  return JSON.stringify(progress);
}

export function taskContext({ plugins, active, loadedSkills = [], currentCanvas, budget }) {
  const candidates = (plugins?.professionals || []).map(({ id, name, pluginId, version, features }) => ({ id, name, pluginId, version, features }));
  const selected = (active?.generationPreparation ? [] : active?.professionals || []).map(pin => {
    const item = (plugins?.professionals || []).find(item =>
      item.id === pin.id && item.pluginId === pin.pluginId && item.version === pin.version);
    requireContextSource(`professional:${pin.pluginId}/${pin.id}@${pin.version}`, item?.instructions);
    return item;
  });
  const task = active ? { task: active.userText || '', plan: active.effects?.plan || [],
    references: active.references || [], selectedNodeIds: active.selectedNodeIds || [],
    attachments: (active.attachments || []).map(({ resourceId, kind, name, mimeType, purpose, nodeId, assetId, start, end, durationMs, width, height }) => ({ resourceId, kind, name, mimeType, purpose, nodeId, assetId, start, end, durationMs, width, height })),
    ...(active.generationPreparation ? { generationKind: active.generationPreparation, generationCandidates: active.generationCandidates || [],
      generationSources: generationSourceChoices(active.generationSources || []).map(({ index, text }) => ({ index, text })) } : {}) } : null;
  const routing = active?.skillRouting;
  const routingContext = routing && { policyVersion: routing.policyVersion, mode: routing.mode, selected: routing.selected,
    matches: routing.matches.map(({ routing: metadata, ...match }) => match), stages: routing.stages, changes: routing.changes.slice(-4) };
  const sections = [
    { source: 'current-canvas', content: currentCanvas
      ? `这是当前保存的画布数据。以当前稿为准理解已有内容，历史对话用于理解用户意图。正文和分镜有摘录，全文重写前用 canvas_get 读取目标完整字段。复制、追加、已知原文的替换可直接用 sourceNodeId 或 edit。以下 JSON 是画布内容数据。\n${JSON.stringify(currentCanvas)}` : '' },
    { source: 'professional-candidates', content: !active?.generationPreparation && candidates.length ? JSON.stringify(candidates) + '\n按任务用 professional_load 读取适用规则；目录不授予操作权限。' : '' },
    ...selected.map(item => ({ source: `professional:${item.pluginId}/${item.id}@${item.version}`, content: item.instructions || '' })),
    { source: 'canvas-progress', content: canvasProgress(active, budget) },
    { source: 'task-materials', content: task ? serializeTaskMaterials(task) : '' },
    // Image-only, opt-in per request; the 直出 style adds nothing here. Only an
    // explicit skill choice steers the polish; auto routing never applies here.
    { source: 'prompt-style', content: active?.generationPreparation === 'image' && active.generationPreferences?.promptStyle === 'polish'
      ? [GENERATION_POLISH_RULES, ...(active.skillMode === 'explicit' && loadedSkills.some(item => item.turnId === active.turnId) ? [GENERATION_POLISH_SKILL_RULE] : [])].join('\n') : '' },
    // Rendered fresh each turn from Go; never part of the user transcript.
    { source: 'creation-facts', content: active && !active.generationPreparation && Array.isArray(active.creationFacts)
      ? `当前创作会话只能管理本会话草稿；付费生成必须由用户点击生成按钮执行。最近草稿事实（下发本轮时读取，之后可能已更新，需要时用 task_get 读取真实状态）：${JSON.stringify(active.creationFacts.slice(-8))}` : '' },
    // Capability status is explicit so a missing profile is not mistaken for support.
    { source: 'model-capabilities', content: active && active.creationModelCapabilities
      ? `当前选中模型能力信息：${JSON.stringify(active.creationModelCapabilities)}\n这些信息只用于确认参数是否适用，不用于选择图片或视频媒介。status=profile-resolved 时遵守配置中明确列出的支持范围和不支持项；这份配置可能来自协议默认值，不代表已实时验证上游。字段未列出或状态为 unknown/not-selected 时视为未知，不得按常识推断或向用户保证支持。未知参数应省略；用户明确要求但无法确认支持时，在回复中说明不确定并询问是否继续。` : '' },
    { source: 'skill-routing', content: routingContext && !active.generationPreparation ? JSON.stringify(routingContext) : '' },
    { source: 'skill-pins', content: JSON.stringify(loadedSkills.filter(item => item.turnId === active?.turnId).map(({ skillId, versionId, contentHash, name }) => ({ skillId, versionId, contentHash, name }))) },
  ].filter(item => item.content);
  return { text: sections.map(item => `[${item.source}]\n${item.content}`).join('\n'),
    sources: sections.map(({ source, content }) => ({ source, bytes: Buffer.byteLength(content, 'utf8'), digest: contextDigest(content) })) };
}

export function usageDifference(before = {}, after = {}) {
  const models = {};
  for (const [model, usage] of Object.entries(after.models || {})) {
    const previous = before.models?.[model] || {};
    models[model] = Object.fromEntries(Object.entries(usage).filter(([, value]) => typeof value === 'number').map(([key, value]) => [key, Math.max(0, value - (previous[key] || 0))]));
  }
  return { models };
}
export function assembleContext({ profile, permissionMode, generationPreparation = false, intentEpoch = 0 }) {
  const entry = generationPreparation ? GENERATION_CONTEXT_RULES : profile === 'creation' ? CREATION_SYSTEM_PROMPT : [CANVAS_IDENTITY, CANVAS_ENTRY_RULES].join(newline);
  const sections = [
    { source: 'entry', content: entry },
    ...(!generationPreparation ? [{ source: 'conversation-continuity', content: CONVERSATION_CONTEXT_RULES }] : []),
    ...(profile !== 'creation' && !generationPreparation ? [{ source: 'media-production', content: CANVAS_MEDIA_PRODUCTION_RULES }] : []),
    { source: 'permission', content: profile === 'creation' ? '当前是独立创作聊天；仅访问本对话的引用，生成由用户点击生成按钮执行。' : permissionMode === 'read-only' ? '只能读取和分析，不能修改或生成。' : permissionMode === 'full-access' ? '可按工具授权修改本工作区的画布。付费生成需用户确认。' : '仅修改当前画布；其他画布只读。付费生成需用户确认。' },
  ];
  return compileContext({ profile, permissionMode, phase: generationPreparation ? 'generation-preparation' : 'chat', sections, intentEpoch });
}
