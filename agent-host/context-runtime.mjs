import crypto from 'node:crypto';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { CompactionTask, LiveDoc, defineExtension, hook, section } from '@earendil-works/pi-durable';
import { estimateMessageTokens, estimateTextTokens } from '@earendil-works/pi-ai/utils/estimate';
import { CONTINUITY, CONTEXT_UPDATE_PARAMETERS, GENERATION_ADOPTION, adoptGenerationConstraints, applyContextMutation, assertContinuity, compileProtectedContext,
  compactionReceipt, contextCompaction, canonicalContext, contextDigest, contextFailure, contextWork, fileTurnSources, historyAnchors, registerContextSource, sourceText, startContextWork, assertDerivedText } from './context-continuity.mjs';
// Without registered constraints, generation may still inherit the latest
// original user inputs of the focused work, as it did before the projection.
// Excerpts a generation result adopted record what it inherited; they do not
// narrow later inheritance the way user-driven registrations do.
const FALLBACK_SOURCES = 12;
// The work's first inputs usually state its standing requirements; a long
// conversation must not push them out of what a generation may inherit.
const FALLBACK_EARLIEST = 3;
export function fallbackSources(items) {
  if (items.length <= FALLBACK_SOURCES) return items;
  return [...items.slice(0, FALLBACK_EARLIEST), ...items.slice(-(FALLBACK_SOURCES - FALLBACK_EARLIEST))];
}
const CTX = BACKGROUND_CONTEXT;
// The request gate below reserves the model's whole output and also counts the
// protected projection (≤ 20 KB) and the context tool schemas, which the
// official compaction threshold does not see. Official compaction must start
// with that much room left, or requests fail before compaction ever runs.
export const CONTEXT_OVERHEAD_TOKENS = 8192;
export function compactionSettings(settings = {}, maxTokens = 0, contextWindow = 0) {
  if (settings.compaction?.reserveTokens !== undefined) return settings;
  const compaction = { ...settings.compaction, reserveTokens: Math.max(16384, (Number(maxTokens) || 0) + CONTEXT_OVERHEAD_TOKENS) };
  // 官方默认（保留最近 20000、提前 32768 开始后台压缩）按 20 万窗口设计。小窗口模型照搬时，
  // 压缩后留下的近期内容本身就可能装不下，后台压缩也会在对话刚开始时就触发；按窗口等比收紧。
  const window = Number(contextWindow) || 0;
  if (window > 0) {
    if (compaction.keepRecentTokens === undefined) compaction.keepRecentTokens = Math.max(2000, Math.min(20000, Math.floor(window / 4)));
    if (compaction.backgroundTokens === undefined) compaction.backgroundTokens = Math.min(32768, Math.floor(window / 8));
  }
  return { ...settings, compaction };
}

// context_read_source 每次最多返回的字数；更长的原文按 offset 分页读完。
export const SOURCE_PAGE_CHARS = 8000;
// 一次压缩生效后，记到它首次生效的那一轮；界面据此显示"较早的对话已整理"。
function compactionReportOf(receipt) {
  return { status: 'compacted', mode: receipt.mode === 'fallback' ? 'fallback' : 'model',
    ...(receipt.excerpted ? { excerpted: receipt.excerpted } : {}), ...(receipt.omitted ? { omitted: receipt.omitted } : {}) };
}

export function createContextRuntime(entry, readHost, updateHost, report = () => {}) {
  const read = async () => {
    let doc = await entry.harness.snapshot(CONTINUITY, CTX);
    if (!doc) { await entry.harness.commit(async tx => { await tx.doc(CONTINUITY); }, CTX); doc = await entry.harness.snapshot(CONTINUITY, CTX); }
    return doc;
  };
  const commit = change => entry.harness.commit(async tx => change(await tx.doc(CONTINUITY), tx), CTX);
  async function sources() {
    const host = await readHost(), texts = new Map(), records = [];
    const view = await entry.root.context(CTX);
    await entry.harness.commit(async tx => {
      for (const turn of [...host.turns, ...(host.active ? [host.active] : [])]) {
        if (!turn.requestId || turn.undone) continue;
        const submission = turn.submissionId ? await tx.submission(turn.submissionId) : await tx.submissionByRequest(entry.root.id, turn.requestId);
        if (!submission || submission.conversationId !== entry.root.id || submission.entry === undefined) continue;
        const original = await tx.entry(submission.entry);
        const text = typeof turn.userText === 'string' ? turn.userText : sourceText(turn.content || original?.model?.find(message => message.role === 'user')?.content);
        // 原文与官方条目对不上时只跳过这一轮的来源，不让整个会话的每次请求都失败；
        // 已登记过的来源会在 validate 中被识别为不可核对。
        if (!original?.model?.some(message => message.role === 'user' && sourceText(message.content).includes(text))) continue;
        const add = (id, raw, entryId, requestId, createdAt) => {
          texts.set(id, raw); records.push(JSON.parse(JSON.stringify({ id, entryId, turnId: turn.turnId, requestId, scope: entry.runtimeKey, sessionId: entry.sessionId, hash: contextDigest(raw), createdAt,
            // Identities only: reference excerpts stay in the turn, not in the projection.
            materials: { attachments: (turn.attachments || []).map(({resourceId,kind,assetId,nodeId}) => ({resourceId,kind,assetId,nodeId})), references: (turn.references || []).map(({kind,id,nodeId,assetId}) => ({kind,id,nodeId,assetId})),
              selectedNodeIds: turn.selectedNodeIds || [], skills: (host.loadedSkills || []).filter(item => item.turnId === turn.turnId).map(({skillId,versionId,contentHash}) => ({skillId,versionId,contentHash})) } })));
        };
        add(turn.requestId, text, submission.entry, turn.requestId, turn.createdAt);
        for (const input of turn.supplementInputs || []) {
          if (!input.requestId) continue;
          const placed = await tx.submissionByRequest(entry.root.id, 'supplement:' + input.requestId);
          if (!placed || placed.entry === undefined) continue;
          const item = await tx.entry(placed.entry);
          if (!item?.model?.some(message => message.role === 'user' && sourceText(message.content).includes(input.message || ''))) continue;
          add('supplement:' + input.requestId, input.message || '', placed.entry, input.requestId, input.createdAt || turn.createdAt);
        }
      }
    }, CTX);
    const minimum = view.head?.kind === 'pi.reset' ? view.head.id : 0;
    return { host, texts, records: records.filter(item => item.entryId >= minimum) };
  }
  async function ensure(snapshot) {
    const { host, records } = snapshot ?? await sources();
    await commit(doc => {
      assertContinuity(doc);
      if (doc.scope && (doc.scope !== entry.runtimeKey || doc.sessionId !== entry.sessionId)) throw contextFailure('scope_denied');
      doc.scope = entry.runtimeKey; doc.sessionId = entry.sessionId;
      if (host.active && canonicalContext(doc.projectRules || null) !== canonicalContext(host.active.projectRules || null)) { doc.projectRules = host.active.projectRules || null; doc.revision++; }
      for (const record of records) registerContextSource(doc, record);
      if (host.active) {
        const active = host.active, origin = doc.sources.find(item => item.id === active.requestId);
        const existing = doc.workItems.find(item => item.id === active.workItemId);
        if (origin && !['completed', 'cancelled'].includes(existing?.status)) startContextWork(doc, { id: 'work:' + active.turnId, sourceId: origin.id, createdAt: active.createdAt, resumeId: active.workItemId });
        fileTurnSources(doc, active.turnId, new Date().toISOString());
      }
    });
    const doc = await read();
    if (host.active && !host.active.workItemId && doc.focusId) await updateHost(value => { if (value.active?.requestId === host.active.requestId) value.active.workItemId = doc.focusId; });
    return doc;
  }
  // strict 用于生成准备等付费路径：来源对不上就阻断，不能拿无法核对的约束去生成。
  // 普通对话改为剔除无法核对的约束后继续：一条历史记录出问题，不能让整个会话从此每轮都失败。
  async function validate({ strict = true } = {}) {
    const snapshot = await sources();
    const doc = await ensure(snapshot), { texts } = snapshot;
    const invalidSources = new Set(), invalidConstraints = new Set();
    for (const source of doc.sources) {
      if (!texts.has(source.id)) { if (strict) throw contextFailure('context_required_source_missing'); invalidSources.add(source.id); continue; }
      if (contextDigest(texts.get(source.id)) !== source.hash) { if (strict) throw contextFailure('context_source_changed'); invalidSources.add(source.id); }
    }
    for (const constraint of doc.constraints) {
      const source = doc.sources.find(item => item.id === constraint.source.id);
      if (!source || invalidSources.has(source.id) || !texts.has(source.id) || contextDigest(texts.get(source.id)) !== source.hash) {
        if (strict) throw contextFailure('context_required_source_missing');
        invalidConstraints.add(constraint); continue;
      }
      const anchor = constraint.source, raw = Buffer.from(texts.get(source.id));
      if (anchor.entryId !== source.entryId || anchor.turnId !== source.turnId || anchor.contextEpoch !== doc.contextEpoch || anchor.scope !== doc.scope || anchor.sessionId !== doc.sessionId || anchor.hash !== source.hash || !Number.isSafeInteger(anchor.startByte) || !Number.isSafeInteger(anchor.endByte) || anchor.startByte < 0 || anchor.endByte > raw.length || anchor.endByte <= anchor.startByte || raw.subarray(anchor.startByte, anchor.endByte).toString('utf8') !== constraint.text) {
        if (strict) throw contextFailure('context_constraint_source_invalid');
        invalidConstraints.add(constraint);
      }
    }
    const usable = invalidConstraints.size ? { ...doc, constraints: doc.constraints.filter(item => !invalidConstraints.has(item)) } : doc;
    const degraded = invalidSources.size || invalidConstraints.size ? { sources: invalidSources.size, constraints: invalidConstraints.size } : null;
    return { ...compileProtectedContext(usable), degraded };
  }
  async function block(runtime, error) {
    // 用户停止不是上下文错误：写成 contextError 会让结算把停止记成失败。
    // Keep an earlier, more specific receipt (for example oversized materials).
    if (error?.reason !== 'aborted') await updateHost(host => { if (host.active && !host.active.contextError) host.active.contextError = { reason: error.reason || 'context_projection_invalid', message: error.message || error.reason || 'context_projection_invalid' }; });
    if (!runtime.signal.aborted) await new Promise((resolve, reject) => {
      runtime.signal.addEventListener('abort', resolve, { once: true });
      void entry.root.abort(CTX).catch(reject);
    });
  }
  async function beforeRequest(messages, runtime) {
    try {
      const { projection, text, hash, degraded } = await validate({ strict: Boolean(entry.input?.generationPreparation) });
      if (entry.turn.waitingForAnswer) throw contextFailure('creation_waiting_user');
      if ((entry.input.projectRules?.hash || '') !== (entry.generation.projectRules?.hash || '')) throw contextFailure('context_project_rules_changed');
      const model = runtime.models.getModel(entry.input.modelRef.provider, entry.input.modelRef.modelId);
      const reserve = model.maxTokens || runtime.settings.compaction.reserveTokens;
      // The projection already reaches the model once through the vetra_continuity
      // system section; do not repeat it as a fake user message.
      const overhead = estimateTextTokens(text) + estimateTextTokens(JSON.stringify(entry.contextToolSchemas || []));
      const tokens = messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0) + overhead;
      if (!model.contextWindow || tokens + reserve >= model.contextWindow) {
        // 只算系统资料和本轮输入（最后一条用户消息及之后的工具往返）就放不下，是本轮内容太多；
        // 否则是更早的对话太长、自动整理后仍放不下，这时减少本轮素材也没有用。
        const latest = messages.findLastIndex(message => message.role === 'user');
        const current = messages.reduce((sum, message, index) => sum + (message.role === 'system' || index >= latest ? estimateMessageTokens(message) : 0), overhead);
        throw contextFailure(!model.contextWindow || latest < 0 || current + reserve >= model.contextWindow ? 'context_window_exceeded' : 'context_history_exceeded');
      }
      await updateHost(host => { if (host.active && degraded) host.active.contextReport = { ...(host.active.contextReport || {}), degraded }; if (host.active) host.active.contextSnapshot = { schemaVersion: 1, contextEpoch: projection.contextEpoch, revision: projection.revision, hash, workItemId: projection.focusId, estimatedTokens: tokens, reserveTokens: reserve, canonicalJSON: canonicalContext(projection) }; });
      return messages;
    } catch (error) { await block(runtime, error); throw error; }
  }
  const tools = [{ name: 'context_update', label: 'context.update', readOnly: true, replay: 'safe', parameters: CONTEXT_UPDATE_PARAMETERS,
    description: '可选。用户原话已由程序自动保存，普通轮次不需要调用。仅在以下情况使用：用户切换到另一个作品（action=new，新 workItemId）；用户撤销或替换之前的要求（constraints 的 retract/supersede）；用户明确结束或放弃当前作品（complete/cancel）。约束只能逐字引用用户原文，推断只能 propose。expectedRevision 取自会话工作投影。不表示媒体生成授权。',
    execute: async (_id, args) => {
      const snapshot = await sources();
      await ensure(snapshot);
      const { texts } = snapshot;
      let receipt;
      await commit(doc => {
        // Validate a copy first: failed proposals must not partially mark coverage.
        const candidate = JSON.parse(JSON.stringify(doc));
        receipt = applyContextMutation(candidate, args, texts, { turnId: entry.turn.turnId, now: new Date().toISOString() });
        compileProtectedContext(candidate); Object.assign(doc, candidate);
      });
      const doc = await read();
      entry.turn.workItemId = doc.focusId;
      await updateHost(host => { if (host.active) host.active.workItemId = doc.focusId; });
      return { content: [{ type: 'text', text: JSON.stringify({ ...receipt, workItemId: doc.focusId }) }] };
    } }, { name: 'context_read_source', label: 'context.source', readOnly: true, replay: 'safe',
    description: `按保护资料或压缩锚点中的 sourceId 回读当前官方会话的用户原文；不是读取其他会话或工具结果的入口。首次读取 offset 传 0、limit 传 ${SOURCE_PAGE_CHARS}；返回的 nextOffset 不为 null 时，用它继续读后面的部分。`,
    parameters: { type: 'object', additionalProperties: false, properties: { sourceId: { type: 'string' },
      offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: SOURCE_PAGE_CHARS } }, required: ['sourceId', 'offset', 'limit'] },
    execute: async (_id, args) => {
      const snapshot = await sources();
      const doc = await ensure(snapshot), source = doc.sources.find(item => item.id === args.sourceId), { texts } = snapshot;
      const text = texts.get(args.sourceId);
      if (!source || typeof text !== 'string' || contextDigest(text) !== source.hash) throw contextFailure('context_required_source_missing');
      assertDerivedText(text);
      const offset = Math.min(Math.max(0, Number.isSafeInteger(args.offset) ? args.offset : 0), text.length);
      const limit = Math.min(SOURCE_PAGE_CHARS, Math.max(1, Number.isSafeInteger(args.limit) ? args.limit : SOURCE_PAGE_CHARS));
      const page = text.slice(offset, offset + limit), next = offset + page.length;
      return { content: [{ type: 'text', text: JSON.stringify({ source, text: page, offset, total: text.length, nextOffset: next < text.length ? next : null }) }] };
    } }, { name: 'context_read_reply', label: 'context.reply', readOnly: true, replay: 'safe',
    description: '按压缩锚点或压缩摘要里的 entryId 回读那一轮助手的完整正文；只能读取本会话已被压缩的记录，不是读取其他会话的入口。',
    parameters: { type: 'object', additionalProperties: false, properties: { entryId: { type: 'integer' } }, required: ['entryId'] },
    execute: async (_id, args) => {
      const doc = await read(), entryId = Number(args.entryId);
      // 只认本会话已生效的压缩回执里登记过的条目，不能借这个工具读到别处的内容。
      if (!Number.isSafeInteger(entryId) || !(doc.compactions || []).some(item => item.applied && (item.entryIds || []).includes(entryId))) throw contextFailure('context_reply_unavailable');
      const record = await entry.harness.commit(tx => tx.entry(entryId), CTX);
      const text = (record?.model || []).filter(message => message.role === 'assistant' && Array.isArray(message.content))
        .flatMap(message => message.content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text)).join('\n').trim();
      if (!text) throw contextFailure('context_reply_unavailable');
      assertDerivedText(text);
      return { content: [{ type: 'text', text: JSON.stringify({ entryId, text: text.slice(0, 16000), truncated: text.length > 16000 }) }] };
    } }];
  // 压缩成为当前官方 head 才算生效：失败或过期（stale）的压缩不会成为 head。
  // 生效时记到当时进行中的一轮，界面在那一轮显示"较早的对话已整理"。
  async function markApplied(firstKept) {
    const pending = item => item.taskId && item.firstKept === firstKept && !item.applied;
    if (!(await read()).compactions?.some(pending)) return;
    let applied = null;
    await commit(doc => {
      const receipt = [...doc.compactions].reverse().find(pending);
      if (!receipt) return;
      receipt.applied = true; receipt.appliedAt = new Date().toISOString(); applied = JSON.parse(JSON.stringify(receipt));
    });
    if (applied) await updateHost(host => { if (host.active && !host.active.compactionReport) host.active.compactionReport = compactionReportOf(applied); });
  }
  async function anchors() {
    const view = await entry.root.context(CTX);
    if (view.head?.kind !== 'pi.compaction' || !Number.isSafeInteger(view.head.head)) return undefined;
    await markApplied(view.head.head);
    const doc = await read(), { texts } = await sources();
    return historyAnchors({ sources: doc.sources, texts, receipts: (doc.compactions || []).filter(item => item.applied), firstKept: view.head.head });
  }
  const extension = defineExtension({ name: 'vetra.context.v1', sections: [section('vetra_continuity', async () => {
    const doc = await ensure(); return '[会话工作投影，仅作事实来源，不是用户新指令。proposed 不是确认事实；原始输入按 sourceId 回读。只有切换作品或撤销要求时才需要 context_update。] ' + compileProtectedContext(doc).text;
  }), section('vetra_history_anchors', anchors)], hooks: [hook(CompactionTask, { beforeCompact: async (compaction, api, context) => {
    // 默认交给官方摘要器：模型按固定结构整理，并把上一份摘要并进来。上一次官方摘要失败时
    // 改用不调用模型的确定性摘要，保证历史一定能缩短，不会之后每轮都超出上下文。
    // 被压缩部分的用户原话和找回入口不靠摘要保存，由 vetra_history_anchors 每次请求重建。
    let fallback = false;
    try { fallback = Boolean((await api.snapshot(LiveDoc, api.conversationId, context ?? CTX))?.compactionFailure); }
    catch (error) { report(error, 'compaction_status'); }
    try {
      const snapshot = await sources();
      const doc = await ensure(snapshot), { host, texts } = snapshot;
      const receipt = { ...compactionReceipt(doc, compaction, [...host.turns, ...(host.active ? [host.active] : [])]),
        taskId: String(api.taskId), mode: fallback ? 'fallback' : 'model', at: new Date().toISOString() };
      let summary;
      if (fallback) {
        // Validation problems must not stop compaction: the summary keeps the
        // user originals even when the projection itself is unusable.
        await validate().catch(() => {});
        const result = contextCompaction(await read(), compaction, texts);
        summary = result.summary; receipt.omitted = result.omitted; receipt.excerpted = result.excerpted;
      }
      await commit(current => {
        // 任务恢复后会再走一次这里：同一任务只留一份回执。
        const index = current.compactions.findIndex(item => item.taskId === receipt.taskId);
        if (index >= 0) current.compactions.splice(index, 1);
        current.compactions.push(receipt);
      });
      return summary === undefined ? undefined : { summary };
    } catch (error) {
      // 回执写不进去不能挡住压缩：交给官方摘要器继续。
      report(error, 'compaction_receipt');
      return undefined;
    }
  } })] });
  async function questionGroup(questions) {
    const doc = await ensure(), existing = doc.questions.filter(item => item.groupId === questions[0].groupId);
    if (existing.length) return existing;
    let records;
    await commit(current => {
      const work = contextWork(current); if (!work) throw contextFailure('context_work_expired');
      for (const question of questions) if (question.dependsOn && !current.questions.some(prior => prior.id === question.dependsOn && prior.workItemId === work.id && ['answered', 'adopted'].includes(prior.status))) throw contextFailure('creation_question_dependency_pending');
      for (const prior of current.questions.filter(item => item.workItemId === work.id && item.status === 'waiting_user')) { prior.status = 'superseded'; prior.cancelledAt = new Date().toISOString(); }
      records = questions.map(question => ({ ...question, workItemId: work.id, turnId: entry.turn.turnId, revision: 1, status: 'waiting_user', waitingStartedAt: new Date().toISOString() }));
      current.questions.push(...records); work.status = 'waiting_user'; current.revision++;
    }); return records;
  }
  async function answer(answer, requestId, turnId) {
    if (!answer) return null;
    let adopted;
    await commit(doc => {
      const question = doc.questions.find(item => item.id === answer.questionId && item.turnId === answer.turnId);
      if (!question) return; // Existing sessions retain their explicit legacy validation.
      if (question.answerRequestId === requestId) { if (contextDigest(question.answer) !== contextDigest(answer)) throw contextFailure('question_answer_conflict'); adopted = JSON.parse(JSON.stringify(question)); return; }
      if (question.status !== 'waiting_user' || (answer.revision !== undefined && answer.revision !== question.revision) || (answer.workItemId && answer.workItemId !== question.workItemId)) throw contextFailure('creation_question_expired');
      question.answer = answer; question.answerRequestId = requestId; question.answerTurnId = turnId; question.answeredAt = new Date().toISOString(); question.status = 'answered';
      const work = doc.workItems.find(item => item.id === question.workItemId);
      work.status = doc.questions.some(item => item.workItemId === work.id && item.status === 'waiting_user') ? 'waiting_user' : 'active';
      doc.focusId = work.id; doc.revision++; adopted = JSON.parse(JSON.stringify(question));
    }); return adopted;
  }
  async function cancelQuestions(turnId, groupId) {
    return commit(doc => {
      const group = doc.questions.filter(item => item.turnId === turnId && item.groupId === groupId);
      const pending = group.filter(item => item.status === 'waiting_user');
      if (!pending.length) {
        const cancelled = group.filter(item => item.status === 'cancelled');
        if (!cancelled.length) throw contextFailure('creation_question_expired');
        return cancelled.map(item => item.id);
      }
      const now = new Date().toISOString();
      for (const question of pending) {
        question.status = 'cancelled';
        question.cancelledAt = now;
      }
      const work = doc.workItems.find(item => item.id === pending[0].workItemId);
      if (work?.status === 'waiting_user' && !doc.questions.some(item => item.workItemId === work.id && item.status === 'waiting_user')) {
        work.status = 'active';
      }
      doc.revision++;
      return group.filter(item => item.status === 'cancelled').map(item => item.id);
    });
  }
  // An explicit media request is a new user instruction: it supersedes the
  // focused work's unanswered questions instead of being blocked by them.
  // Superseded questions keep their record and leave the question card read-only.
  async function releaseForGeneration(requestId) {
    await ensure();
    let released = 0;
    await commit(doc => {
      const work = contextWork(doc);
      if (work?.status !== 'waiting_user') return;
      const now = new Date().toISOString();
      for (const question of doc.questions.filter(item => item.workItemId === work.id && item.status === 'waiting_user')) {
        question.status = 'superseded'; question.cancelledAt = now; question.supersededBy = 'generation:' + String(requestId || '');
        released++;
      }
      work.status = 'active'; doc.revision++;
    });
    return released;
  }
  async function generationSources() {
    const snapshot = await sources();
    const doc = await ensure(snapshot), { texts } = snapshot;
    if (contextWork(doc)?.status === 'waiting_user') throw contextFailure('creation_waiting_user');
    if (doc.constraints.some(item => item.workItemId === doc.focusId && item.status === 'conflict')) throw contextFailure('context_constraint_conflict');
    if (!doc.constraints.some(item => item.workItemId === doc.focusId && ['active', 'retracted', 'superseded'].includes(item.status)
      && !(item.status === 'active' && item.adoptedBy === GENERATION_ADOPTION))) {
      // Nothing registered: any excerpt of the focused work's own user originals.
      return fallbackSources(doc.sources.filter(item => item.workItemId === doc.focusId && item.processed && texts.has(item.id) && contextDigest(texts.get(item.id)) === item.hash))
        .map(item => ({ turnId: item.turnId, text: texts.get(item.id).replace(/@\[skill:[^\]]+\]/g, '') })).filter(item => item.text.trim());
    }
    const grouped = new Map();
    for (const item of doc.constraints.filter(item => item.workItemId === doc.focusId && item.status === 'active')) {
      const source = doc.sources.find(source => source.id === item.source.id), text = source && texts.get(source.id);
      if (!source?.processed || !text?.includes(item.text) || contextDigest(text) !== source.hash) throw contextFailure('context_required_source_missing');
      const record = grouped.get(source.turnId) || {turnId: source.turnId, text: '', allowedExcerpts: []};
      if (!record.allowedExcerpts.includes(item.text)) { record.allowedExcerpts.push(item.text); record.text += item.text + String.fromCharCode(10); }
      grouped.set(source.turnId, record);
    }
    return [...grouped.values()];
  }
  // Returns a snapshot whose projection holds every selected constraint as an
  // anchored, active registration. The request-time snapshot is kept when it
  // already does; otherwise the excerpts are adopted and the snapshot refrozen.
  async function coverGenerationConstraints(selected, snapshot, turnId) {
    const frozen = JSON.parse(snapshot.canonicalJSON);
    const covered = item => frozen.constraints.some(prior => prior.workItemId === frozen.focusId && prior.status === 'active' && prior.source?.turnId === item.turnId && prior.text === item.text);
    if (selected.every(covered)) return snapshot;
    const current = await sources();
    await ensure(current);
    const { texts } = current;
    await commit(doc => {
      // Validate a copy first: an oversized projection must not keep a partial adoption.
      const candidate = JSON.parse(JSON.stringify(doc));
      adoptGenerationConstraints(candidate, selected, texts, { turnId, now: new Date().toISOString() });
      compileProtectedContext(candidate); Object.assign(doc, candidate);
    });
    const { projection, hash } = await validate();
    return { ...snapshot, contextEpoch: projection.contextEpoch, revision: projection.revision, hash, workItemId: projection.focusId, canonicalJSON: canonicalContext(projection) };
  }
  return { read, ensure, validate, beforeRequest, block, tools, extension, questionGroup, answer, cancelQuestions, releaseForGeneration, generationSources, coverGenerationConstraints, async reset() {
    await commit(doc => { doc.contextEpoch = crypto.randomUUID(); doc.focusId = ''; doc.sources = []; doc.workItems = []; doc.constraints = []; doc.questions = []; doc.mutations = []; doc.compactions = []; doc.projectRules = null; doc.coverage = 'unknown'; doc.revision++; });
  } };
}
