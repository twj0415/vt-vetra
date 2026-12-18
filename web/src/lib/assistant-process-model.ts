// 助手执行流程的唯一模型：文本、图片、视频三种模式和画布助手共用。
// 输入一轮的事实（有序内容、旧形态工具记录、生成回执汇总），输出有序步骤和顶部一行。
// 画布完成时只统计计划步骤，工具调用和阶段说明留在展开详情中。
import type { AgentToolCall, AssistantContentPart, AssistantSkillRouting, CreationPlanStep } from "@/services/api/agent-assistant";
import { assistantActivityGroup, assistantActivityLabel, assistantActivityMany, isPlanTool, type AssistantActivityState } from "@/lib/assistant-activity-copy";
import { isCreationQuestion } from "@/lib/assistant-tool-resolution";
import { DEFAULT_NAMES } from "@/constants/default-names";

export type ProcessTool = { id: string; toolName: string; subject?: string; note?: string; state: AssistantActivityState };

/** 一行步骤。toolName 存在时按“动作 + 对象标签”展示，否则直接展示 label。 */
export type ProcessRow = {
    id: string; label: string; state: AssistantActivityState;
    toolName?: string; activityGroup?: string; subjects?: string[]; note?: string; count?: number;
};

/** 生成回执的整组汇总，来自作品卡观察到的同一份任务状态。 */
export type ProcessGeneration = {
    kind: "image" | "video";
    /** 已提交任务数；0 表示尚未提交。 */
    submitted: number;
    submitting?: boolean;
    /** 准备完成但没有开始生成（通常是提交被拒绝）。 */
    notStarted?: boolean;
    /** 作品卡还没回报时为空，不猜进度。 */
    batch?: { total: number; completed: number; retrieving?: number; failed: number; attention?: number; cancelled: number; active: boolean; startedAt?: string; endedAt?: string };
};

export type ProcessInput = {
    canvas?: boolean;
    /** 由画布从公开文本中识别的阶段说明。 */
    stageNotes?: ReadonlyMap<string, string>;
    parts?: AssistantContentPart[];
    tools?: ProcessTool[];
    plan?: CreationPlanStep[];
    skillRouting?: AssistantSkillRouting;
    loadedSkills?: string[];
    resolvedToolCallIds?: ReadonlySet<string>;
    /** 模型这一段仍在执行（流式进行中）。 */
    running: boolean;
    syncing?: boolean;
    waitingForAnswer?: boolean;
    outcome?: "failed" | "interrupted" | "stopped";
    startedAt?: string;
    completedAt?: string;
    generation?: ProcessGeneration;
};

export type ProcessPhase = "working" | "writing" | "delegated" | "done";

export type ProcessView = {
    rows: ProcessRow[];
    /** 画布保留创作计划，其他入口在没有操作时展示计划。 */
    plan?: Array<{ id: string; title: string; state: AssistantActivityState }>;
    state: AssistantActivityState;
    phase: ProcessPhase;
    label: string;
    /** 顶部第二段：生成进度或失败数等整体结论，不含做了哪些事。 */
    detail: string;
    /** 计时起止；end 为空表示仍在走秒。 */
    timing: { start?: string; end?: string; live: boolean };
    live: boolean;
    recovered: number;
};

const unitOf = (kind: "image" | "video") => kind === "video" ? "条" : "张";
const nounOf = (kind: "image" | "video") => kind === "video" ? "视频" : "图片";

function toolRows(tools: (ProcessTool | ProcessRow)[], running: boolean, canvas?: boolean): ProcessRow[] {
    const rows: Array<ProcessRow & { merge?: string[] }> = [];
    for (const tool of tools) {
        if ("label" in tool) {
            rows.push(tool);
            continue;
        }
        if (isPlanTool(tool.toolName) && tool.state !== "failed" && tool.state !== "interrupted") continue;
        // 已结束的轮次里仍显示运行中，说明回执没确认，如实标成中断。
        const state = !running && (tool.state === "running" || tool.state === "pending") ? "interrupted" : tool.state;
        const group = assistantActivityGroup(tool.toolName);
        const last = rows.at(-1);
        if (group && state === "completed" && last?.state === "completed" && last.activityGroup === group && last.merge
            && (!canvas || (last.toolName === tool.toolName && !tool.note && !last.note))) {
            last.count = (last.count || 1) + 1;
            if (tool.subject) last.merge.push(tool.subject);
            last.label = assistantActivityMany(group, last.count, last.merge, canvas ? tool.toolName : undefined) || last.label;
            last.subjects = canvas ? [] : [...last.merge];
            // 合并后说不清是哪一次的结果，不保留单次说明。
            last.note = undefined;
            continue;
        }
        rows.push({ id: tool.id, label: assistantActivityLabel(tool.toolName, state, tool.subject), state, activityGroup: group, toolName: tool.toolName,
            subjects: tool.subject ? [tool.subject] : [], note: state === "completed" || state === "failed" ? tool.note : undefined,
            ...(group ? { merge: tool.subject ? [tool.subject] : [] } : {}) });
    }
    return rows.map(({ merge: _merge, ...row }) => row);
}

/** 旧记录没有有序内容时，把工具调用回执转成步骤；画布和创作页共用。 */
export function processToolsFromCalls(calls: AgentToolCall[]): ProcessTool[] {
    return calls.map((call, index) => {
        const path = call.args?.path;
        const segments = call.tool === "skill.file" && typeof path === "string" ? path.split("/") : [];
        const subject = segments[0] === "references" && segments.every(part => part && part !== "." && part !== ".." && !/[:\\]/.test(part))
            ? segments.slice(-2).join("/").slice(0, 64)
            : undefined;
        return { id: call.toolCallId || `call-${index}`, toolName: call.tool, state: call.isError ? "failed" : "completed", subject };
    });
}

function observedRows(input: ProcessInput, live: boolean): { rows: ProcessRow[]; recovered: number } {
    const resolved = new Set(input.resolvedToolCallIds);
    const parts = input.parts;
    // 宿主内置的提问工具可能只在有序内容中记录结果。
    if (parts) {
        const lastQuestionSent = parts.findLastIndex(part => part.type === "tool" && part.state === "completed" && isCreationQuestion(part.toolName));
        for (const part of parts.slice(0, Math.max(0, lastQuestionSent))) {
            if (part.type === "tool" && part.state === "failed" && isCreationQuestion(part.toolName)) resolved.add(part.toolCallId);
        }
    }
    const retried = (state: AssistantActivityState, id: string) => state === "failed" && resolved.has(id);
    const tools: (ProcessTool | ProcessRow)[] = parts
        ? parts.flatMap<ProcessTool | ProcessRow>(part => {
            if (part.type === "tool" && !retried(part.state, part.toolCallId)) {
                return [{ id: part.id, toolName: part.toolName, subject: part.subject, note: part.note, state: part.state }];
            }
            const label = part.type === "text" && input.stageNotes?.get(part.id);
            return label ? [{ id: part.id, state: "completed", label }] : [];
        })
        : (input.tools || []).filter(tool => !retried(tool.state, tool.id));
    const recovered = parts
        ? parts.filter(part => part.type === "tool" && retried(part.state, part.toolCallId)).length
        : (input.tools || []).filter(tool => retried(tool.state, tool.id)).length;
    return { rows: toolRows(tools, live, input.canvas), recovered };
}

function skillRows(input: ProcessInput, observed: ProcessRow[]): ProcessRow[] {
    const unavailable = (input.skillRouting?.matches || []).filter(match => match.status === "unavailable")
        .map((match): ProcessRow => ({ id: `skill:${match.pin.skillId}`, state: "failed", label: `未能读取技能《${match.skillName || DEFAULT_NAMES.skill}》` }));
    // 用户指定的技能在发送时就已加载；没有对应步骤时补一行（旧宿主没有 host_skill_load）。
    const loaded = input.loadedSkills?.length && !observed.some(row => row.activityGroup === "skill")
        ? [{ id: "skills:loaded", state: "completed" as const, activityGroup: "skill", toolName: "host_skill_load", subjects: input.loadedSkills, label: `读取技能 ${input.loadedSkills.join("、")}` }] : [];
    return [...unavailable, ...loaded];
}

function generationRows(generation?: ProcessGeneration): ProcessRow[] {
    if (!generation) return [];
    const noun = nounOf(generation.kind), unit = unitOf(generation.kind);
    if (!generation.submitted) {
        if (generation.submitting) return [{ id: "generation:submit", label: `正在提交${noun}任务`, state: "running" }];
        if (generation.notStarted) return [{ id: "generation:submit", label: `未提交${noun}任务`, note: "这次没有开始生成，可以修改后重新发送", state: "failed" }];
        return [];
    }
    const submit: ProcessRow = { id: "generation:submit", label: `提交${noun}任务 · ${generation.submitted} ${unit}`, state: "completed" };
    const batch = generation.batch;
    // 生成失败的原因和处理入口在作品卡里；这一步只写整体结果，不标红，避免同一失败说两遍。
    const run: ProcessRow = !batch ? { id: "generation:run", label: `正在生成${noun}`, state: "running" }
        // 剩下的都已生成、只差取回原文件时，如实说“正在取回”，不再说“正在生成”。
        : batch.active ? { id: "generation:run", label: `${batch.retrieving && batch.completed + batch.retrieving >= batch.total ? "正在取回" : "正在生成"}${noun} · 已完成 ${batch.completed}/${batch.total}`, state: "running" }
        : { id: "generation:run", label: `生成${noun} · ${[`${batch.completed} ${unit}成功`, batch.failed ? `${batch.failed} ${unit}失败` : "", batch.attention ? `${batch.attention} ${unit}需处理` : "", batch.cancelled ? `${batch.cancelled} ${unit}已取消` : ""].filter(Boolean).join("，")}`, state: "completed" };
    return [submit, run];
}

function planRows(plan: CreationPlanStep[] | undefined, live: boolean, waiting: boolean) {
    return plan?.map(step => ({ id: step.id, title: step.title,
        state: (step.status === "completed" ? "completed" : step.status === "in_progress" ? live ? "running" : waiting ? "pending" : "interrupted" : "pending") as AssistantActivityState }));
}

/** 计划标题本身是动宾短语（“写分镜草稿”）；进行时只补“正在”，不重复。 */
export function progressiveTitle(title: string) {
    return title.startsWith("正在") ? title : `正在${title}`;
}

/** 失败时标题直接写出哪一步失败；有对象时带上对象名。 */
function failedLabel(row: ProcessRow) {
    return row.label;
}

export function buildProcessView(input: ProcessInput): ProcessView {
    const generation = input.generation;
    const batch = generation?.batch;
    // 已提交但作品卡还没回报、或整组仍在生成：这一轮还没结束，交给生成服务执行。
    const generating = Boolean(generation?.submitted && (!batch || batch.active));
    const delegated = !input.running && Boolean(generation?.submitting || generating);
    const modelLive = input.running || Boolean(input.syncing);
    const live = modelLive || delegated;
    const observed = observedRows(input, modelLive);
    const rows = [...skillRows(input, observed.rows), ...observed.rows, ...generationRows(generation)];
    const plan = rows.length && !input.canvas ? undefined : planRows(input.plan, modelLive, Boolean(input.waitingForAnswer));

    const failedRows = rows.filter(row => row.state === "failed");
    const interrupted = rows.filter(row => row.state === "interrupted").length + (plan?.filter(step => step.state === "interrupted").length || 0);
    const pendingPlan = plan?.filter(step => step.state === "pending").length || 0;
    const generationFailed = Boolean(batch && !batch.active && !batch.completed && batch.failed);
    const state: AssistantActivityState = live ? "running"
        : input.canvas && input.waitingForAnswer ? "pending"
        : input.canvas && input.outcome === "stopped" ? "interrupted"
        : input.outcome === "failed" || failedRows.length || generationFailed ? "failed"
        : input.outcome === "interrupted" || input.outcome === "stopped" || interrupted ? "interrupted"
        : input.waitingForAnswer || pendingPlan ? "pending" : "completed";

    const lastPart = input.parts?.findLast(part => part.type === "text" ? part.text.trim() && !input.stageNotes?.has(part.id) : part.type === "tool");
    const phase: ProcessPhase = !live ? "done" : delegated ? "delegated" : lastPart?.type === "text" ? "writing" : "working";
    const runningRow = [...rows].reverse().find(row => row.state === "running");
    // A streamed batch can still grow. Only the execution event confirms its size.
    const canvasAction = input.canvas && (runningRow ?? rows.at(-1));
    const activeWrite = canvasAction && canvasAction.activityGroup === "canvas" && (canvasAction.state === "pending" || canvasAction.state === "running");
    const runningStep = plan?.find(step => step.state === "running");
    const noun = generation ? nounOf(generation.kind) : "";
    const unit = generation ? unitOf(generation.kind) : "";

    // 标题只说能确认的事：执行中的那一步；正文在输出时“正在写回复”；其余时间模型在读内容、推理，统称“正在思考”。
    const label = input.syncing ? "正在确认进度"
        : input.waitingForAnswer ? "等待你的回答"
        : live && activeWrite ? canvasAction.label
        : live && input.canvas && runningStep ? progressiveTitle(runningStep.title)
        : live && input.canvas && !runningRow && phase === "working" ? "正在处理"
        : live ? runningRow ? runningRow.label : runningStep ? progressiveTitle(runningStep.title) : phase === "writing" ? "正在写回复" : "正在思考"
        : state === "failed" ? generationFailed ? `${noun}生成失败` : failedRows.length ? failedLabel(failedRows.at(-1)!) : "处理遇到问题"
        : state === "interrupted" ? input.outcome === "stopped" ? "已停止" : "处理已中断"
        : state === "pending" ? "等待继续"
        : input.canvas && plan?.length ? `已完成 ${plan.length} 个步骤`
        : batch && (batch.failed || batch.attention || batch.cancelled) ? "生成结束" : "已完成";

    // 第二段只放整体结论：多步失败的总数、部分失败的数量、计划未开始的步数。生成中的进度已在标题里。
    const detail = live ? ""
        : [
            state === "failed" && failedRows.length > 1 ? `共 ${failedRows.length} 步失败` : "",
            state === "completed" && batch && (batch.failed || batch.attention || batch.cancelled) ? [batch.failed ? `${batch.failed} ${unit}失败` : "", batch.attention ? `${batch.attention} ${unit}需处理` : "", batch.cancelled ? `${batch.cancelled} ${unit}已取消` : ""].filter(Boolean).join("，") : "",
            state === "interrupted" && interrupted > 1 ? `共 ${interrupted} 步${input.outcome === "stopped" ? "已停止" : "中断"}` : "",
            !input.waitingForAnswer && pendingPlan ? `${pendingPlan} 步未开始` : "",
        ].filter(Boolean).join(" · ");

    // 生成轮次算到最后一项作品完成；文本轮次算到回复结束。
    const end = live ? undefined : generation?.submitted && batch?.endedAt ? batch.endedAt : input.completedAt;
    return { rows, plan, state, phase, label, detail, timing: { start: input.startedAt, end, live }, live, recovered: observed.recovered };
}
