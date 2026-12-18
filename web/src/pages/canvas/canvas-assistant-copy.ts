// 助手面板里所有用户可见文案的唯一来源：机器可读原因、操作名和改动摘要都在这里
// 翻译成用户语。组件只负责排版，不自己拼文案，避免同一种状态在两处写出两句话。
import type { AgentLifecycleEvent, AgentToolCall, AssistantCompactionReport, AssistantGenerationProposal, AssistantTurn, AssistantTurnChange, AssistantUndoFailure } from "@/services/api/agent-assistant";
import { seedancePortraitLabel } from "@/lib/seedance-portrait";
import { assistantActivityLabel } from "@/lib/assistant-activity-copy";
import { assistantFailureResolved, assistantToolTarget } from "@/lib/assistant-tool-resolution";

/**
 * 这一轮改了什么：只数真实落地的对象，不复述用户的选择数量。
 * 没有任何改动时返回 null，卡片整块不出现。
 */
export function assistantChangeSummary(change: AssistantTurnChange | null | undefined): string | null {
    if (!change) return null;
    const parts: string[] = [];
    const changes = change.canvasChanges?.length ? change.canvasChanges : [change];
    const canvasCount = new Set(change.canvasChanges?.map(item => item.canvasId)).size;
    let created = 0, updated = 0, deleted = 0;
    for (const item of changes) {
        const added = new Set(item.createdNodeIds);
        const removed = new Set(item.deletedNodeIds);
        for (const id of added) if (!removed.has(id)) created++;
        for (const id of removed) if (!added.has(id)) deleted++;
        for (const id of new Set(item.updatedNodeIds)) if (!added.has(id) && !removed.has(id)) updated++;
    }
    const edges = changes.reduce((total, item) => total + (item.createdEdgeIds?.length ?? 0), 0);
    const deletedEdges = changes.reduce((total, item) => total + (item.deletedEdgeIds?.length ?? 0), 0);
    if (canvasCount > 1) parts.push(`修改了 ${canvasCount} 个画布`);
    if (created > 0) parts.push(`新建 ${created} 个节点`);
    if (updated > 0) parts.push(`修改 ${updated} 个节点`);
    if (deleted > 0) parts.push(`删除 ${deleted} 个节点`);
    if (edges > 0) parts.push(`连接 ${edges} 条线`);
    if (deletedEdges > 0) parts.push(`删除 ${deletedEdges} 条线`);
    if (changes.some(item => item.timelineUpdated)) parts.push("修改时间线");
    if (changes.some(item => item.documentUpdated)) parts.push("修改画布内容");
    const transientNodes = change.revisionAfter > change.revisionBefore && change.createdNodeIds?.length && change.deletedNodeIds?.length;
    if (!parts.length && (canvasCount === 1 || transientNodes)) parts.push("修改画布内容");
    if (!parts.length) return null;
    return `${canvasCount > 1 ? "" : "已"}${parts.join("，")}`;
}

export function assistantChangedNodeIds(change: AssistantTurnChange | null | undefined, createdOnly = false): string[] {
    if (!change) return [];
    const ids = new Set(change.createdNodeIds);
    if (!createdOnly) {
        for (const id of change.updatedNodeIds ?? []) ids.add(id);
    }
    for (const id of change.deletedNodeIds ?? []) ids.delete(id);
    return [...ids];
}

export function assistantUndoFailureText(failure: AssistantUndoFailure): string {
    switch (failure) {
        case "canvas_changed":
            return "这之后画布又改过，不能直接撤销";
        case "already_undone":
            return "这一轮已经撤销过了";
        case "no_change":
            return "这一轮没有改动画布";
        default:
            return "撤销没有成功，请再试一次";
    }
}

/** 提议可能来自自建渠道，费用归属应根据实际模型服务判断。modelLabel 是设置里的模型展示名，缺省时才退回提议里的模型标识。 */
export function assistantProposalText(proposal: AssistantGenerationProposal, priceLines: string[] = [], modelLabel?: string): string {
    const count = proposal.nodeIds?.length ?? 0;
    const target = proposal.kind === "video" ? "视频" : "图片";
    // 提议生成的是目标节点自己的图片（镜头图、海报等），不一定是参考图，不能写成“参考图片”。
    return `生成 ${count} ${target === "视频" ? "段视频" : "张图片"} · ${modelLabel || seedancePortraitLabel(proposal.model) || proposal.model}\n${priceLines.length ? priceLines.join("\n") + "\n" : ""}确认后开始，按所选渠道计费。`;
}

/** 付费按钮写明数量，和创作页“确认生成 3 张”一致；没有目标节点的提议只写“生成”。 */
export function assistantProposalActionLabel(proposal: AssistantGenerationProposal): string {
    const count = proposal.nodeIds?.length ?? 0;
    return count > 0 ? `生成 ${count} ${proposal.kind === "video" ? "段" : "张"}` : "生成";
}

/** 官方压缩/重试进度：只说现在在做什么，不提内部事件名。 */
export function assistantLifecycleText(event: { phase: AgentLifecycleEvent["phase"] | "tool" | "tool_end"; toolName?: string } | string | null | undefined): string | null {
    const phase = typeof event === "string" ? event : event?.phase;
    switch (phase) {
        case "tool": {
            const tool = typeof event === "string" ? undefined : event?.toolName;
            if (tool === "media_overview" || tool === "media.overview") return "正在浏览素材，确认画面和声音。";
            if (tool === "media_inspect" || tool === "media.inspect") return "正在查看和听取选定片段。";
            if (tool === "media_check" || tool === "media.check") return "正在检查黑屏、音轨和文件信息。";
            return null;
        }
        case "compaction":
            return "正在整理对话内容，方便继续。";
        case "retry":
            return "模型暂时没响应，正在再试一次。";
        default:
            return null;
    }
}

/** 请求日志判定为账号、权限、额度或内容安全的问题：继续发消息也会得到同样的拒绝。 */
const NON_CONTINUABLE_FAILURE_CODES = ["auth", "permission", "quota_user", "quota_upstream", "quota_unknown", "quota_limit", "moderation_input", "moderation_reference", "moderation_output", "model_missing", "local_credential"];

/** 这里只提供继续对话入口，不重发原请求，也不保证后台任务已恢复。 */
export function assistantTurnCanContinue(reason: string | null | undefined, failureCode?: string | null): boolean {
    if (failureCode && NON_CONTINUABLE_FAILURE_CODES.includes(failureCode)) return false;
    return ["turn_timeout", "turn_interrupted", "turn_request_budget_exhausted", "turn_tool_step_budget_exhausted", "model_request_failed", "model_error", "provider_error", "ops_unreachable", "ops_timeout", "ops_failed", "context_compaction_failed"].includes(reason || "");
}

/** 较早的对话在这一轮被自动整理：只说结果，不提压缩、摘要这类实现用语。 */
export function assistantCompactionNote(report: AssistantCompactionReport | null | undefined): string | null {
    return report?.status === "compacted" ? "较早的对话已自动整理，助手仍能查看之前的原话和交付内容。" : null;
}

export const ASSISTANT_CONTINUE_PROMPT = "继续完成上一条要求。先检查当前画布和已经完成的操作，保留已有结果；不要重复创建节点或重新提交已开始的生成任务。";

export function assistantContinuation(turn: AssistantTurn) {
    const supplements = turn.supplementInputs || [];
    const messages = [turn.userText, ...supplements.map(item => item.message)].filter(Boolean);
    const original = messages.join("\n").replace(ASSISTANT_CONTINUE_PROMPT, "").trim();
    const attachments = [...(turn.attachments || []), ...supplements.flatMap(item => item.attachments || [])];
    const skills = [...(turn.skills || []), ...supplements.flatMap(item => item.skills || [])];
    return {
        text: [ASSISTANT_CONTINUE_PROMPT, original].filter(Boolean).join("\n"),
        attachments: attachments.filter((item, i) => attachments.findIndex(other => other.resourceId === item.resourceId && other.assetId === item.assetId && other.nodeId === item.nodeId && other.start === item.start && other.end === item.end && other.purpose === item.purpose) === i),
        skills: skills.filter((item, i) => skills.findIndex(other => other.skillId === item.skillId) === i),
        selectedNodeIds: [...(turn.selectedNodeIds || [])],
    };
}
export const ASSISTANT_UNDONE_INCOMPLETE_TEXT = "这一轮未完成，已经产生的画布改动已撤销。";

const REASONING_TAG_PREFIXES = ["</thinking>", "<thinking>", "</think>", "<think>"];

function stripDanglingReasoningTag(text: string) {
    const start = text.lastIndexOf("<");
    return start >= 0 && REASONING_TAG_PREFIXES.some((tag) => tag.startsWith(text.slice(start).toLowerCase()))
        ? text.slice(0, start) : text;
}

/**
 * 官方会话把推理放在独立的 thinking 块里，不进入回复。
 * 有的模型仍把 <thinking> 或 <think> 直接写进正文；那是草稿，不是给用户的话。
 * 代码示例里的同名标记保留。未闭合的思考区块隐藏到正文末尾，不猜测答案起点。
 */
export function assistantVisibleReply(text: string): string {
    const tokens = /`+|~{3,}|<\/?(?:think|thinking)>/gi;
    const reasoning: string[] = [];
    let output = "";
    let index = 0;
    for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
        if (!reasoning.length) output += text.slice(index, token.index);
        const marker = token[0];
        index = tokens.lastIndex;
        if (marker[0] === "`" || marker[0] === "~") {
            const delimiters = new RegExp(`${marker[0]}+`, "g");
            delimiters.lastIndex = index;
            let end = delimiters.exec(text);
            while (end && (marker.length >= 3 ? end[0].length < marker.length : end[0].length !== marker.length)) {
                end = delimiters.exec(text);
            }
            index = end ? delimiters.lastIndex : text.length;
            if (!reasoning.length) output += text.slice(token.index, index);
            tokens.lastIndex = index;
        } else if (marker[1] !== "/") {
            reasoning.push(marker.slice(1, -1).toLowerCase());
        } else if (reasoning.at(-1) === marker.slice(2, -1).toLowerCase()) {
            reasoning.pop();
        }
    }
    if (!reasoning.length) output += stripDanglingReasoningTag(text.slice(index));
    return output.trim();
}

/** 只收起公开的短进度说明。结束时最后一次工具调用后的内容全部作为正文。 */
export function canvasReplyContent(turn: Pick<AssistantTurn, "reply" | "contentParts" | "plan">, running = false) {
    const stageNotes = new Map<string, string>();
    const parts = turn.contentParts ?? [];
    const lastTool = parts.findLastIndex(part => part.type === "tool");
    const working = running && (lastTool >= 0 || turn.plan?.some(step => step.status === "in_progress"));
    const answers: string[] = [];
    parts.forEach((part, index) => {
        if (part.type !== "text") return;
        const text = assistantVisibleReply(part.text);
        if (!text) return;
        const shortUpdate = text.length <= 140 && !text.includes("\n")
            && (/^(?:我(?:会|将|先|来|正在)|接下来|正在|现在先|先看|先查|先确认)/u.test(text) || /[。！]\s*接下来我(?:会|将|先|来)/u.test(text));
        if ((index < lastTool || working) && shortUpdate) {
            stageNotes.set(part.id, text);
        } else {
            answers.push(text);
        }
    });
    if (answers.length) return { stageNotes, reply: answers.join("\n\n") };
    // text_delta 会串联多个阶段，避免把已经收起的说明再次拼回正文。
    const fallback = assistantVisibleReply(turn.reply);
    const notes = [...stageNotes.values()];
    const repeated = notes.includes(fallback) || notes.join("").replace(/\s/g, "") === fallback.replace(/\s/g, "");
    return { stageNotes, reply: repeated ? "" : fallback };
}

const canvasWritesWithoutTarget = new Set([
    "canvasnodescreate", "canvasnodecreate", "canvasdocumentscreate", "canvasstoryboardgroupcreate", "canvasnodebindasset", "canvasnodeconfigure",
    "canvasnodedelete", "canvasedgedelete", "canvastaskbind", "canvasdocumentcommit",
]);

/**
 * 这一轮里最后仍没做成的事：失败后又重试成功的步骤不再提示，
 * 同类失败合并成一句，避免把助手的中间重试当成错误摆给用户。
 * 措辞与过程区同源（assistant-activity-copy），同一个失败只有一种说法。
 */
export function assistantUnresolvedFailures(calls: AgentToolCall[] | undefined): string[] {
    const list = calls || [];
    const counts = new Map<string, number>();
    const seen = new Set<string>();
    list.forEach((call, index) => {
        if (!call.isError || assistantFailureResolved(list, index)) return;
        const operation = call.tool.replace(/[._-]/g, "").toLowerCase();
        const target = assistantToolTarget(call);
        if (!canvasWritesWithoutTarget.has(operation) && !target) return;
        if (target && seen.has(target)) return;
        if (target) seen.add(target);
        const mode = call.args?.mode;
        let label = assistantActivityLabel(call.tool, "failed");
        if (operation === "mediainspect") {
            if (call.errorReason === "media_input_unsupported" || call.error?.startsWith("media_input_unsupported:")) {
                label = mode === "audio" ? "当前模型连接无法听取音频，请切换到支持音频输入的连接" : "当前模型连接无法读取连续视频，请切换到支持视频输入的连接";
            } else if (mode === "audio") label = "有音频片段听取未完成";
            else if (mode === "video") label = "有视频片段查看未完成";
            else if (!mode || mode === "frames") label = "有素材的画面查看未完成";
        }
        counts.set(label, (counts.get(label) ?? 0) + 1);
    });
    return [...counts.entries()].map(([label, count]) => (count > 1 ? `${label}（${count} 处）` : label));
}
