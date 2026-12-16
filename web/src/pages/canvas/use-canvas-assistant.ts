import { Grid } from "antd";
import type { CanvasBounds } from "@/lib/canvas/canvas-viewport";
import { useAssistantFeedback } from "@/components/assistant/assistant-status-banner";
import { useCallback, useEffect, useRef, useState, useMemo, useSyncExternalStore } from "react";

import { ApiError } from "@/services/api/request";
import { scopedLocalStorage, getActiveUserScope, getActiveUserScopeEpoch, subscribeUserScope } from "@/lib/user-scope";
import { captureUserScope, userScopeMatches, assertUserScope } from "@/lib/user-scope-guard";
import { useAssistantHostStatus } from "@/hooks/use-assistant-host-status";
import {
    ASSISTANT_TURN_INCOMPLETE_TEXT,
    activateAssistantSession,
    agentAssistantFailureText,
    AgentTurnFailedError,
    AgentChatNotAdmittedError,
    cancelAgentChat,
    cancelAssistantQuestions,
    createAssistantSession,
    getAssistantHistory,
    listAssistantSessions,
    streamAgentChat,
    steerAgentChat,
    undoAssistantTurn,
    type AgentChatReference,
    type AssistantAttachment,
    type AssistantSkillSelection,
    type AssistantSessionSummary,
    type AssistantTurn,
    type CreationQuestionAnswer,
    type AssistantContentPart,
    type AssistantContextUsage,
    type AssistantUndoFailure,
} from "@/services/api/agent-assistant";
import { normalizePermissionMode, type AssistantPermissionMode } from "@/constants/assistant";
import { assistantChangeSummary, assistantChangedNodeIds, assistantCompactionNote, assistantLifecycleText } from "./canvas-assistant-copy";
import { isAssistantConnectionFailure, prepareAssistantSend } from "./assistant-readiness";
import { findRecoveredAssistantTurn, type PendingAssistantRecovery } from "./canvas-assistant-recovery";
import { getErrorMessage } from "@/lib/errors";
import { markAssistantQuestionsAnswered, markAssistantQuestionsCancelled, preserveAssistantQuestionCancellations } from "@/lib/assistant-question-answers";
import { STORAGE_KEYS } from "@/constants/storage-keys";
import { ASSISTANT_DEFAULT_WIDTH, ASSISTANT_MIN_WIDTH } from "@/lib/canvas/canvas-assistant-window";

export { ASSISTANT_DEFAULT_WIDTH, ASSISTANT_MIN_WIDTH };
export const ASSISTANT_MAX_WIDTH = 560;
/** 停靠宽度以下改成覆盖式抽屉：与版本记录侧栏共用同一个折返宽度。 */
export const ASSISTANT_DOCK_MIN_SHELL_WIDTH = 1050;

const PROPOSAL_MEMORY = 200;

/** 已决定过的提议只记一个键：同意用 proposalId，谢绝加后缀，两种结果不会互相冒充。 */
export function dismissedProposalKey(proposalId: string) {
    return `${proposalId}:skipped`;
}

export function clampAssistantWidth(width: number) {
    if (!Number.isFinite(width)) return ASSISTANT_DEFAULT_WIDTH;
    return Math.min(ASSISTANT_MAX_WIDTH, Math.max(ASSISTANT_MIN_WIDTH, Math.round(width)));
}

export type AssistantTurnStatus = {
    undoing?: boolean;
    undone?: boolean;
    undoFailure?: AssistantUndoFailure;
};

type CanvasRun = {
    progress: Pick<AssistantTurn, "plan" | "loadedSkills" | "skillRouting" | "referenceLabels" | "questionAnswer" | "questionAnswers"> & { summary?: string };
    contextUsage: AssistantContextUsage | null;
    sessionId: string | null;
    sessions: AssistantSessionSummary[];
    turns: AssistantTurn[];
    historyLoaded: boolean;
    historyError: string | null;
    historyHostUnavailable: boolean;
    historyRetryable: boolean;
    historyRequest: number;
    sessionBusy: boolean;
    dispatched: boolean;
    backgroundActive: boolean;
    recovery: PendingAssistantRecovery | null;
    pendingUserText: string | null;
    pendingSelectedNodeIds: string[];
    pendingAttachments: AssistantAttachment[];
    pendingSkills: AssistantSkillSelection[];
    pendingPermissionMode: AssistantPermissionMode | null;
    pendingStartedAt: string | undefined;
    /** 进行中这一轮的渲染 key；结束后记到 renderKeys，最终轮次沿用它，不重新挂载。 */
    pendingKey: string;
    renderKeys: Record<string, string>;
    streamed: string;
    contentParts?: AssistantContentPart[];
    streaming: boolean;
    lifecycleNotice: string | null;
    supplementBusy: boolean;
    supplements: { text: string; status: "sending" | "accepted" | "unconfirmed"; attachments?: AssistantAttachment[]; skills?: AssistantSkillSelection[]; referenceLabels?: AssistantTurn["referenceLabels"] }[];
    controller: AbortController | null;
    error: string | null;
    lastSent: { text: string; selectedNodeIds: string[]; references: AgentChatReference[]; attachments?: AssistantAttachment[]; skills?: AssistantSkillSelection[]; permissionMode: AssistantPermissionMode } | null;
    turnStatus: Record<string, AssistantTurnStatus>;
};

const createRun = (): CanvasRun => ({
    progress: {},
    contextUsage: null,
    sessionId: null,
    sessions: [],
    turns: [],
    historyLoaded: false,
    historyError: null,
    historyHostUnavailable: false,
    historyRetryable: false,
    historyRequest: 0,
    sessionBusy: false,
    dispatched: false,
    backgroundActive: false,
    recovery: null,
    pendingUserText: null,
    pendingSelectedNodeIds: [],
    pendingAttachments: [],
    pendingSkills: [],
    pendingPermissionMode: null,
    pendingStartedAt: undefined,
    pendingKey: "",
    renderKeys: {},
    streamed: "",
    streaming: false,
    lifecycleNotice: null,
    supplementBusy: false,
    supplements: [],
    controller: null,
    error: null,
    lastSent: null,
    turnStatus: {},
});

type Options = {
    canvasId: string;
    captureView?: () => { bounds: CanvasBounds; stillCurrent: () => boolean };
    persistCanvasEdits?: () => Promise<void>;
    /** 回合落地后画布要立刻拉取最新内容，并把改动过的节点高亮出来。 */
    onCanvasChanged?: (canvasId: string, changedNodeIds: string[], createdNodeIds?: string[], stillCurrent?: () => boolean) => void;
};

function readStoredProposals(): Set<string> {
    try {
        const raw = scopedLocalStorage.getItem(STORAGE_KEYS.assistantProposals);
        const parsed = raw ? (JSON.parse(raw) as unknown) : null;
        return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : []);
    } catch {
        return new Set();
    }
}

/**
 * 画布内助手的全部状态。
 *
 * 每个画布各持一条运行记录：发送时冻结画布归属，异步结果只写回当时那条记录，
 * 切画布不会把回复落到别的画布上。已结束的回合来自服务端历史，刷新页面不丢。
 */
export function useCanvasAssistant({ canvasId, captureView, persistCanvasEdits, onCanvasChanged }: Options) {
    const [open, setOpenState] = useState(() => scopedLocalStorage.getItem(STORAGE_KEYS.assistantOpen) !== "0");
    const [width, setWidthState] = useState(() => clampAssistantWidth(Number(scopedLocalStorage.getItem(STORAGE_KEYS.assistantWidth)) || ASSISTANT_DEFAULT_WIDTH));
    const { status, setStatus, busy: statusBusy, refresh: refreshHost, notice, selectedModel, modelBlocked } = useAssistantHostStatus(open);
    const [handledProposals, setHandledProposals] = useState<Set<string>>(readStoredProposals);
    const [, forceRender] = useState(0);

    const accountIdentity = useSyncExternalStore(subscribeUserScope, () => JSON.stringify([getActiveUserScope(), getActiveUserScopeEpoch()]), () => "");
    const expectedScope = useMemo(() => captureUserScope(), [accountIdentity]);
    const [permissionPreference, setPermissionPreference] = useState(() => ({ accountIdentity, mode: normalizePermissionMode(scopedLocalStorage.getItem(STORAGE_KEYS.assistantPermission)) }));
    const preferredPermissionMode = permissionPreference.accountIdentity === accountIdentity ? permissionPreference.mode : normalizePermissionMode(scopedLocalStorage.getItem(STORAGE_KEYS.assistantPermission));
    const runPrefix = `${accountIdentity}:`;
    const { feedback, notify, clearFeedback } = useAssistantFeedback(runPrefix + canvasId);
    const runsRef = useRef<Map<string, CanvasRun>>(new Map());
    const activeCanvasRef = useRef(canvasId);
    activeCanvasRef.current = canvasId;
    const onCanvasChangedRef = useRef(onCanvasChanged);
    onCanvasChangedRef.current = onCanvasChanged;
    const notifyCanvasChanges = useCallback((id: string, turn: AssistantTurn, stillCurrent?: () => boolean) => {
        const changes = turn.change?.canvasChanges;
        const notify = (target: string, change: AssistantTurn["change"]) => {
            onCanvasChangedRef.current?.(target, assistantChangedNodeIds(change), assistantChangedNodeIds(change, true), target === id ? stillCurrent : undefined);
        };
        if (!changes?.length) return notify(id, turn.change);
        for (const change of changes) notify(change.canvasId, change);
    }, []);
    const showCompaction = useCallback((id: string, report: AssistantTurn["compactionReport"]) => {
        const note = assistantCompactionNote(report);
        if (note && activeCanvasRef.current === id) notify(note, "info");
    }, [notify]);

    const runFor = useCallback((id: string): CanvasRun => {
        const key = runPrefix + id;
        const existing = runsRef.current.get(key);
        if (existing) return existing;
        const created = createRun();
        runsRef.current.set(key, created);
        return created;
    }, [runPrefix]);

    const rerenderIfActive = useCallback((id: string) => {
        if (userScopeMatches(expectedScope) && activeCanvasRef.current === id) forceRender((value) => value + 1);
    }, [expectedScope]);

    // 流式文字只通知助手面板，并按帧合并：这个 hook 挂在整个画布页上，逐 token 重渲染整页会卡。
    const streamListeners = useRef(new Set<() => void>());
    const streamVersion = useRef(0);
    const streamFrame = useRef(0);
    const notifyStream = useCallback((id: string) => {
        if (!userScopeMatches(expectedScope) || activeCanvasRef.current !== id || streamFrame.current) return;
        streamFrame.current = requestAnimationFrame(() => {
            streamFrame.current = 0;
            streamVersion.current += 1;
            for (const listener of streamListeners.current) listener();
        });
    }, [expectedScope]);
    useEffect(() => () => { if (streamFrame.current) cancelAnimationFrame(streamFrame.current); streamFrame.current = 0; }, []);
    const subscribeStream = useCallback((listener: () => void) => {
        streamListeners.current.add(listener);
        return () => { streamListeners.current.delete(listener); };
    }, []);
    const getStreamVersion = useCallback(() => streamVersion.current, []);
    const readStream = useCallback(() => {
        const run = runFor(activeCanvasRef.current);
        return { streamed: run.streamed, contentParts: run.contentParts, progress: run.progress, lifecycleNotice: run.lifecycleNotice, contextUsage: run.contextUsage };
    }, [runFor]);
    const pendingSequence = useRef(0);

    const setPermissionMode = useCallback((mode: AssistantPermissionMode) => {
        if (!userScopeMatches(expectedScope)) return;
        const run = runFor(activeCanvasRef.current);
        if (run.streaming || run.recovery || run.sessionBusy) return;
        const selected = normalizePermissionMode(mode);
        scopedLocalStorage.setItem(STORAGE_KEYS.assistantPermission, selected);
        setPermissionPreference({ accountIdentity, mode: selected });
    }, [accountIdentity, expectedScope, runFor]);

    useEffect(() => {
        setHandledProposals(readStoredProposals());
        setOpenState(scopedLocalStorage.getItem(STORAGE_KEYS.assistantOpen) !== "0");
        setWidthState(clampAssistantWidth(Number(scopedLocalStorage.getItem(STORAGE_KEYS.assistantWidth)) || ASSISTANT_DEFAULT_WIDTH));
        return () => {
            for (const [key, run] of runsRef.current) {
                if (!key.startsWith(runPrefix)) continue;
                ++run.historyRequest;
                // Detach the old browser observer; durable work is stopped only by explicit Stop.
                run.controller?.abort();
                runsRef.current.delete(key);
            }
        };
    }, [runPrefix]);

    const setOpen = useCallback((next: boolean) => {
        if (!userScopeMatches(expectedScope)) return;
        setOpenState(next);
        scopedLocalStorage.setItem(STORAGE_KEYS.assistantOpen, next ? "1" : "0");
    }, [expectedScope]);

    const setWidth = useCallback((next: number) => {
        if (!userScopeMatches(expectedScope)) return;
        const clamped = clampAssistantWidth(next);
        setWidthState(clamped);
        scopedLocalStorage.setItem(STORAGE_KEYS.assistantWidth, String(clamped));
    }, [expectedScope]);

    const loadHistory = useCallback(async (targetCanvas: string, sessionId?: string) => {
        if (!userScopeMatches(expectedScope)) return false;
        const run = runFor(targetCanvas);
        const request = ++run.historyRequest;
        try {
            const [sessionList, history] = await Promise.all([
                listAssistantSessions(targetCanvas),
                getAssistantHistory(targetCanvas, sessionId),
            ]);
            if (!userScopeMatches(expectedScope) || request !== run.historyRequest) return false;
            const nextSession = sessionId || history.sessionId || sessionList.currentSessionId || null;
            const known = new Set(history.turns.map((turn) => turn.turnId));
            const previous = new Map(nextSession === run.sessionId ? run.turns.map(turn => [turn.turnId, turn]) : []);
            const recent = [...previous.values()].filter(turn => !known.has(turn.turnId));
            const recovered = findRecoveredAssistantTurn(run.recovery, history);
            if (recovered) {
                if (!recovered.undone) notifyCanvasChanges(targetCanvas, recovered);
                showCompaction(targetCanvas, recovered.compactionReport);
                if (run.pendingKey) run.renderKeys[recovered.turnId] = run.pendingKey;
                run.pendingUserText = null;
                run.pendingSelectedNodeIds = [];
                run.pendingAttachments = [];
                run.pendingSkills = [];
                run.pendingPermissionMode = null;
                run.streamed = "";
                run.contentParts = undefined;
                run.error = null;
                run.recovery = null;
                run.backgroundActive = false;
                run.lifecycleNotice = null;
                run.supplements = [];
                if (!run.controller) run.streaming = false;
            }
            if (history.active) {
                const active = history.active;
                run.backgroundActive = true;
                run.streaming = true;
                run.dispatched = true;
                run.pendingUserText = active.userText;
                run.pendingSelectedNodeIds = active.selectedNodeIds || [];
                run.pendingAttachments = active.attachments || [];
                run.pendingSkills = active.skills || [];
                run.pendingPermissionMode = normalizePermissionMode(active.permissionMode);
                run.pendingStartedAt = active.attemptStartedAt || active.createdAt;
                run.progress = { plan: active.plan, loadedSkills: active.loadedSkills, skillRouting: active.skillRouting, referenceLabels: active.referenceLabels,
                    questionAnswer: active.questionAnswer, questionAnswers: active.questionAnswers };
                // 页面刷新后接上的进行中轮次：直接用它的 turnId 作 key，结束后自然对上。
                if (!run.pendingKey || !run.controller) run.pendingKey = active.turnId;
                run.streamed = active.reply || run.streamed;
                run.contentParts = active.contentParts ?? run.contentParts;
                run.supplements = active.supplementInputs?.length ? active.supplementInputs.map(input => ({ text: input.message, attachments: input.attachments, skills: input.skills, referenceLabels: input.referenceLabels, status: "accepted" })) : (active.supplements || []).map(text => ({ text, status: "accepted" }));
                run.recovery = { sessionId: nextSession, turnId: active.turnId, knownTurnIds: history.turns.map(turn => turn.turnId), text: active.userText, selectedNodeIds: active.selectedNodeIds || [] };
                run.lifecycleNotice = "这次创作仍在继续，正在读取最新结果。";
                run.error = null;
            }
            run.sessions = sessionList.sessions;
            run.sessionId = nextSession;
            run.contextUsage = history.contextUsage || null;
            run.turns = [...history.turns.map(turn => preserveAssistantQuestionCancellations(turn, previous.get(turn.turnId))), ...recent];
            if (history.active) run.turns = markAssistantQuestionsAnswered(run.turns, history.active);
            for (const turn of history.turns) {
                if (turn.undone) run.turnStatus[turn.turnId] = { undone: true };
            }
            run.historyLoaded = true;
            run.historyError = null;
            run.historyHostUnavailable = false;
            run.historyRetryable = false;
            return true;
        } catch (error) {
            if (userScopeMatches(expectedScope) && request === run.historyRequest) {
                run.historyRetryable = isAssistantConnectionFailure(error);
                run.historyHostUnavailable = error instanceof ApiError && (error.reason === "host_unreachable" || error.reason === "model_not_configured");
                run.historyError = run.turns.length || run.pendingUserText || run.pendingAttachments.length || run.streamed
                    ? "没能读取对话，已有内容仍然保留。请重新读取。" : "没能读取对话。请重新读取。";
            }
            return false;
        } finally {
            rerenderIfActive(targetCanvas);
        }
    }, [rerenderIfActive, runFor, expectedScope, showCompaction, notifyCanvasChanges]);

    // 打开面板或切画布时补齐这条画布的历史；已经载入过就不重复拉。
    useEffect(() => {
        if (!open) return;
        let reading = false;
        const timer = setInterval(() => {
            const run = runFor(canvasId);
            if (reading || run.controller || (!run.backgroundActive && !run.recovery && !run.historyRetryable)) return;
            reading = true;
            void loadHistory(canvasId).finally(() => { reading = false; });
        }, 2000);
        return () => clearInterval(timer);
    }, [canvasId, loadHistory, open, runFor]);

    useEffect(() => {
        if (!open) return;
        const run = runFor(canvasId);
        if (run.historyLoaded || run.streaming || run.sessionBusy) return;
        void loadHistory(canvasId);
    }, [canvasId, loadHistory, open, runFor, status?.available]);

    const send = useCallback(async (text: string, selectedNodeIds: string[], references: AgentChatReference[] = [], input: { attachments?: AssistantAttachment[]; skills?: AssistantSkillSelection[]; permissionMode?: AssistantPermissionMode; questionAnswer?: CreationQuestionAnswer; questionAnswers?: CreationQuestionAnswer[]; clientRequestId?: string } = {}) => {
        if (!userScopeMatches(expectedScope)) return;
        const message = text.trim();
        if (!message && !input.attachments?.length) return;
        // 发送时冻结归属：此后即使用户切到别的画布，结果也只写回这条记录。
        const targetCanvas = activeCanvasRef.current;
        const selectedSnapshot = [...selectedNodeIds];
        const referenceSnapshot = references.map((reference) => ({ ...reference }));
        const attachments = (input.attachments || []).map(item => ({ ...item }));
        const skills = (input.skills || []).map(item => ({ ...item }));
        const run = runFor(targetCanvas);
        if (run.streaming) {
            if (!run.dispatched || !run.sessionId || run.supplementBusy) return;
            const supplement = { text: message, attachments, skills, status: "sending" as "sending" | "accepted" | "unconfirmed" };
            run.supplements.push(supplement);
            run.supplementBusy = true;
            rerenderIfActive(targetCanvas);
            try {
                await steerAgentChat(targetCanvas, run.sessionId, message, { attachments, skills, references: referenceSnapshot });
                supplement.status = "accepted";
            } catch {
                supplement.status = "unconfirmed";
            } finally {
                run.supplementBusy = false;
                rerenderIfActive(targetCanvas);
            }
            return;
        }
        if (run.recovery) return;
        if (modelBlocked || run.sessionBusy || run.supplementBusy) return;
        const permissionMode = normalizePermissionMode(input.permissionMode ?? preferredPermissionMode);
        const view = captureView?.();
        const controller = new AbortController();
        run.pendingUserText = message;
        run.pendingSelectedNodeIds = selectedSnapshot;
        run.pendingAttachments = attachments;
        run.pendingSkills = skills;
        run.pendingPermissionMode = permissionMode;
        run.pendingStartedAt = new Date().toISOString();
        run.pendingKey = `pending:${++pendingSequence.current}`;
        run.streamed = "";
        run.contentParts = undefined;
        run.progress = {};
        run.streaming = true;
        run.lifecycleNotice = null;
        run.supplements = [];
        run.controller = controller;
        run.error = null;
        run.dispatched = false;
        run.backgroundActive = false;
        run.recovery = null;
        run.lastSent = { text: message, selectedNodeIds: selectedSnapshot, references: referenceSnapshot, attachments, skills, permissionMode };
        rerenderIfActive(targetCanvas);
        let refreshTimer: number | undefined;
        let displayedRevision = 0;
        try {
            const [, ready] = await Promise.all([persistCanvasEdits?.(), prepareAssistantSend(controller.signal, selectedModel)]);
            assertUserScope(expectedScope);
            controller.signal.throwIfAborted();
            setStatus(ready);
            if (!run.historyLoaded && !await loadHistory(targetCanvas)) throw new Error("对话还没读回来，请重新读取后再发送");
            assertUserScope(expectedScope);
            if (!run.sessionId) run.sessionId = await createAssistantSession(targetCanvas);
            assertUserScope(expectedScope);
            controller.signal.throwIfAborted();
            run.recovery = { sessionId: run.sessionId, knownTurnIds: run.turns.map((turn) => turn.turnId), text: message, selectedNodeIds: selectedSnapshot };
            run.dispatched = true;
            await streamAgentChat(targetCanvas, message, {
                onContextUsage: (usage) => {
                    if (!userScopeMatches(expectedScope)) return;
                    runFor(targetCanvas).contextUsage = usage;
                    notifyStream(targetCanvas);
                },
                onSession: (sessionId) => {
                    if (!userScopeMatches(expectedScope)) return;
                    const current = runFor(targetCanvas);
                    if (current.sessionId !== sessionId) current.contextUsage = null;
                    current.sessionId = sessionId;
                    if (current.recovery) current.recovery.sessionId = sessionId;
                    rerenderIfActive(targetCanvas);
                },
                onDelta: (delta) => {
                    if (!userScopeMatches(expectedScope)) return;
                    const current = runFor(targetCanvas);
                    current.streamed += delta;
                    notifyStream(targetCanvas);
                },
                onContent: (parts) => {
                    if (!userScopeMatches(expectedScope)) return;
                    const current = runFor(targetCanvas);
                    current.contentParts = parts;
                    notifyStream(targetCanvas);
                },
                onPlan: (plan) => {
                    if (!userScopeMatches(expectedScope)) return;
                    run.progress = { ...run.progress, plan };
                    notifyStream(targetCanvas);
                },
                onQuestionsAccepted: () => {
                    if (!userScopeMatches(expectedScope)) return;
                    run.turns = markAssistantQuestionsAnswered(run.turns, input);
                    run.progress = { ...run.progress, questionAnswer: input.questionAnswer, questionAnswers: input.questionAnswers };
                    rerenderIfActive(targetCanvas);
                },
                onLifecycle: (event) => {
                    if (!userScopeMatches(expectedScope)) return;
                    const current = runFor(targetCanvas);
                    const change = event.canvasProgress;
                    if (change && change.revisionAfter > displayedRevision) {
                        displayedRevision = change.revisionAfter;
                        current.progress = { ...current.progress, summary: assistantChangeSummary(change) ?? undefined };
                        // 合并紧邻的写入。只在最终回执到达后定位节点和提供撤销。
                        refreshTimer ??= window.setTimeout(() => {
                            refreshTimer = undefined;
                            if (!controller.signal.aborted && userScopeMatches(expectedScope)) onCanvasChangedRef.current?.(targetCanvas, []);
                        }, 100);
                    }
                    current.lifecycleNotice = event.phase === "tool" ? null : assistantLifecycleText(event);
                    notifyStream(targetCanvas);
                },
                onTurnEnd: (end) => {
                    window.clearTimeout(refreshTimer);
                    if (!userScopeMatches(expectedScope)) return;
                    const current = runFor(targetCanvas);
                    current.contextUsage = end.contextUsage || null;
                    const turn: AssistantTurn = {
                        turnId: end.turnId || `${targetCanvas}:${Date.now()}`,
                        permissionMode: normalizePermissionMode(end.permissionMode),
                        userText: message,
                        selectedNodeIds: selectedSnapshot,
                        referenceLabels: end.referenceLabels ?? current.progress.referenceLabels,
                        plan: end.plan ?? current.progress.plan,
                        loadedSkills: end.loadedSkills ?? current.progress.loadedSkills,
                        skillRouting: end.skillRouting ?? current.progress.skillRouting,
                        reply: end.reply || current.streamed,
                        contentParts: end.contentParts ?? current.contentParts,
                        toolCalls: end.toolCalls || [],
                        change: end.change ?? null,
                        proposals: end.proposals || [],
                        outputs: end.outputs || [],
                        error: end.error ? agentAssistantFailureText(end.errorReason ?? undefined, ASSISTANT_TURN_INCOMPLETE_TEXT) : null,
                        errorReason: end.errorReason,
                        ...(end.failureSummary ? { failureSummary: end.failureSummary } : {}),
                        ...(end.compactionReport ? { compactionReport: end.compactionReport } : {}),
                        cancelled: Boolean(end.cancelled),
                        questions: end.questions, questionAnswer: end.questionAnswer, questionAnswers: end.questionAnswers,
                        supplements: end.supplements || current.supplements.filter(item => item.status === "accepted").map(item => item.text),
                        attachments: end.attachments || attachments,
                        skills: end.skills || skills,
                        supplementInputs: end.supplementInputs || current.supplements.filter(item => item.status === "accepted").map(item => ({ message: item.text, attachments: item.attachments, skills: item.skills })),
                        createdAt: end.createdAt || current.pendingStartedAt || "",
                        attemptStartedAt: end.attemptStartedAt,
                        completedAt: end.completedAt || new Date().toISOString(),
                    };
                    current.turns = [...markAssistantQuestionsAnswered(current.turns, turn), turn];
                    showCompaction(targetCanvas, turn.compactionReport);
                    current.recovery = null;
                    if (current.pendingKey) current.renderKeys[turn.turnId] = current.pendingKey;
                    // 旧 JSONL 会话首次发消息会交接给新的 Durable 会话：后续回合都走它。
                    if (end.sessionId && end.sessionId !== current.sessionId) current.sessionId = end.sessionId;
                    current.backgroundActive = false;
                    current.historyError = null;
                    current.pendingUserText = null;
                    current.pendingSelectedNodeIds = [];
                    current.pendingAttachments = [];
                    current.pendingSkills = [];
                    current.pendingPermissionMode = null;
                    current.streamed = "";
                    current.contentParts = undefined;
                    current.lifecycleNotice = null;
                    notifyCanvasChanges(targetCanvas, turn, view?.stillCurrent);
                    rerenderIfActive(targetCanvas);
                },
            }, { signal: controller.signal, canvasView: view?.bounds, selectedNodeIds: selectedSnapshot, references: referenceSnapshot, sessionId: run.sessionId ?? undefined, attachments, skills, permissionMode, questionAnswer: input.questionAnswer, questionAnswers: input.questionAnswers, clientRequestId: input.clientRequestId });
        } catch (streamError) {
            if (!userScopeMatches(expectedScope)) return;
            if (streamError instanceof AgentTurnFailedError) {
                // onTurnEnd 已保存真实失败及画布变化，不再额外显示「结果未知」或触发重放。
                runFor(targetCanvas).error = null;
                rerenderIfActive(targetCanvas);
                return;
            }
            // 用户点「停止」会以 AbortError 结束这次请求：这是预期结果，不当成失败。
            const aborted = streamError instanceof DOMException && streamError.name === "AbortError";
            const current = runFor(targetCanvas);
            if (streamError instanceof AgentChatNotAdmittedError) {
                current.dispatched = false;
                current.recovery = null;
            }
            // 停止和断线都先保留已显示的内容；只在读取到本轮回执后替换。
            current.lifecycleNotice = null;
            current.error = aborted ? null : current.dispatched
                ? "这一轮未能确认完成，可能已有改动。请先查看画布并重新读取对话，再决定下一步。"
                : getErrorMessage(streamError, String(streamError));
            if (current.dispatched) {
                onCanvasChangedRef.current?.(targetCanvas, []);
                void loadHistory(targetCanvas);
            }
            rerenderIfActive(targetCanvas);
            if (input.questionAnswer || input.questionAnswers?.length) throw streamError;
        } finally {
            window.clearTimeout(refreshTimer);
            if (!userScopeMatches(expectedScope)) return;
            const current = runFor(targetCanvas);
            current.streaming = current.backgroundActive;
            current.lifecycleNotice = null;
            current.controller = null;
            rerenderIfActive(targetCanvas);
            void listAssistantSessions(targetCanvas).then((list) => {
                if (!userScopeMatches(expectedScope)) return;
                const latest = runFor(targetCanvas);
                latest.sessions = list.sessions;
                if (!latest.sessionId) latest.sessionId = list.currentSessionId;
                rerenderIfActive(targetCanvas);
            }).catch(() => { /* 会话列表读取失败不覆盖本轮结果；重新读取入口仍可用。 */ });
        }
    }, [captureView, loadHistory, notifyCanvasChanges, notifyStream, persistCanvasEdits, rerenderIfActive, runFor, expectedScope, preferredPermissionMode, selectedModel, modelBlocked, showCompaction]);

    // 停止只作用于当前正在查看的画布，不会取消别的画布。
    const stop = useCallback(async () => {
        if (!userScopeMatches(expectedScope)) return;
        const targetCanvas = activeCanvasRef.current;
        const run = runFor(targetCanvas);
        run.controller?.abort();
        if (!run.dispatched) return;
        try {
            await cancelAgentChat(targetCanvas);
            if (!userScopeMatches(expectedScope)) return;
            await loadHistory(targetCanvas);
        } catch (cancelError) {
            if (!userScopeMatches(expectedScope)) return;
            run.error = getErrorMessage(cancelError, String(cancelError));
            rerenderIfActive(targetCanvas);
        }
    }, [loadHistory, rerenderIfActive, runFor, expectedScope]);

    const retryLast = useCallback(() => {
        const run = runFor(activeCanvasRef.current);
        if (!run.lastSent || run.dispatched) return;
        void send(run.lastSent.text, run.lastSent.selectedNodeIds, run.lastSent.references, { attachments: run.lastSent.attachments, skills: run.lastSent.skills, permissionMode: run.lastSent.permissionMode });
    }, [runFor, send]);

    const dismissError = useCallback(() => {
        const run = runFor(activeCanvasRef.current);
        run.error = null;
        run.pendingUserText = null;
        run.pendingSelectedNodeIds = [];
        run.pendingAttachments = [];
        run.pendingSkills = [];
        rerenderIfActive(activeCanvasRef.current);
    }, [rerenderIfActive, runFor, expectedScope]);

    const startNewSession = useCallback(async () => {
        if (!userScopeMatches(expectedScope)) return;
        const targetCanvas = activeCanvasRef.current;
        const run = runFor(targetCanvas);
        if (run.streaming || run.sessionBusy) return;
        run.sessionBusy = true;
        ++run.historyRequest;
        rerenderIfActive(targetCanvas);
        try {
            const sessionId = await createAssistantSession(targetCanvas);
            if (!userScopeMatches(expectedScope)) return;
            if (activeCanvasRef.current === targetCanvas) clearFeedback();
            run.sessionId = sessionId;
            run.contextUsage = null;
            run.recovery = null;
            run.turns = [];
            run.error = null;
            run.pendingUserText = null;
            run.lastSent = null;
            run.turnStatus = {};
            run.historyLoaded = true;
            run.historyError = null;
            void loadHistory(targetCanvas);
        } catch {
            run.error = "没能新建对话，当前对话仍然保留。请重试。";
        } finally {
            run.sessionBusy = false;
            rerenderIfActive(targetCanvas);
        }
    }, [clearFeedback, loadHistory, rerenderIfActive, runFor, expectedScope]);

    const cancelQuestions = useCallback(async (turnId: string, groupId: string) => {
        assertUserScope(expectedScope);
        const targetCanvas = activeCanvasRef.current;
        const run = runFor(targetCanvas);
        const sessionId = run.sessionId;
        if (!sessionId) throw new Error("当前对话尚未就绪，请稍后重试。");
        const questionIds = await cancelAssistantQuestions(targetCanvas, sessionId, turnId, groupId);
        if (!userScopeMatches(expectedScope) || run.sessionId !== sessionId) return;
        run.turns = markAssistantQuestionsCancelled(run.turns, turnId, questionIds);
        rerenderIfActive(targetCanvas);
    }, [expectedScope, rerenderIfActive, runFor]);

    const activateSession = useCallback(async (sessionId: string) => {
        if (!userScopeMatches(expectedScope)) return;
        const targetCanvas = activeCanvasRef.current;
        const run = runFor(targetCanvas);
        if (run.streaming || run.sessionBusy) return;
        run.sessionBusy = true;
        ++run.historyRequest;
        rerenderIfActive(targetCanvas);
        try {
            const activated = await activateAssistantSession(targetCanvas, sessionId);
            if (!activated || !userScopeMatches(expectedScope)) return;
            if (activeCanvasRef.current === targetCanvas) clearFeedback();
            // 激活成功但读取失败时阻止把旧显示当作新对话继续发送。
            run.historyLoaded = false;
            run.contextUsage = null;
            if (await loadHistory(targetCanvas, activated)) {
                run.recovery = null;
                run.turnStatus = {};
                run.error = null;
                run.lastSent = null;
                run.pendingUserText = null;
            }
        } catch {
            run.error = "没能切换对话，当前对话仍然保留。请重试。";
        } finally {
            run.sessionBusy = false;
            rerenderIfActive(targetCanvas);
        }
    }, [clearFeedback, loadHistory, rerenderIfActive, runFor, expectedScope]);

    const undoTurn = useCallback(async (turnId: string) => {
        if (!userScopeMatches(expectedScope)) return;
        const targetCanvas = activeCanvasRef.current;
        const run = runFor(targetCanvas);
        run.turnStatus = { ...run.turnStatus, [turnId]: { undoing: true } };
        rerenderIfActive(targetCanvas);
        const result = await undoAssistantTurn(turnId, targetCanvas);
        if (!userScopeMatches(expectedScope)) return;
        const next = runFor(targetCanvas);
        next.turnStatus = { ...next.turnStatus, [turnId]: result.ok ? { undone: true } : { undoFailure: result.failure } };
        rerenderIfActive(targetCanvas);
        if (result.ok) {
            const change = next.turns.find(turn => turn.turnId === turnId)?.change;
            const canvasIds = change?.canvasChanges?.length ? [...new Set(change.canvasChanges.map(item => item.canvasId))] : [targetCanvas];
            for (const id of canvasIds) onCanvasChangedRef.current?.(id, []);
        }
    }, [rerenderIfActive, runFor, expectedScope]);

    const restartHost = useCallback(async () => {
        await refreshHost(true);
    }, [refreshHost]);

    const rememberProposal = useCallback((key: string) => {
        if (!userScopeMatches(expectedScope)) return;
        setHandledProposals((current) => {
            if (current.has(key)) return current;
            const next = new Set(current);
            next.add(key);
            const kept = [...next].slice(-PROPOSAL_MEMORY);
            scopedLocalStorage.setItem(STORAGE_KEYS.assistantProposals, JSON.stringify(kept));
            return new Set(kept);
        });
    }, [expectedScope]);
    const markProposalHandled = useCallback((proposalId: string) => rememberProposal(proposalId), [rememberProposal]);
    const markProposalDismissed = useCallback((proposalId: string) => rememberProposal(dismissedProposalKey(proposalId)), [rememberProposal]);

    const run = runFor(canvasId);

    return {
        canvasId,
        open,
        setOpen,
        width,
        setWidth,
        status,
        statusBusy,
        notice,
        feedback,
        notify,
        clearFeedback,
        modelBlocked,
        modelBusy: [...runsRef.current.entries()].some(([key, item]) => key.startsWith(runPrefix) && (item.sessionBusy || (item.streaming && !item.dispatched))),
        sessions: run.sessions,
        sessionId: run.sessionId,
        contextUsage: run.contextUsage,
        turns: run.turns,
        historyLoaded: run.historyLoaded,
        historyError: status?.reason === "model_not_configured" && run.historyHostUnavailable && !run.turns.length && !run.pendingUserText && !run.pendingAttachments.length && !run.streamed ? null : run.historyError,
        sessionBusy: run.sessionBusy,
        reloadHistory: () => loadHistory(canvasId),
        pendingUserText: run.pendingUserText,
        pendingSelectedNodeIds: run.pendingSelectedNodeIds,
        pendingAttachments: run.pendingAttachments,
        pendingSkills: run.pendingSkills,
        permissionMode: run.streaming || run.recovery ? run.pendingPermissionMode ?? "canvas" : preferredPermissionMode,
        permissionLocked: run.streaming || Boolean(run.recovery) || run.sessionBusy,
        setPermissionMode,
        pendingStartedAt: run.pendingStartedAt,
        pendingKey: run.pendingKey,
        renderKeys: run.renderKeys,
        streaming: run.streaming,
        // 流式文字、内容快照和阶段提示不随画布页渲染下发，用 useCanvasAssistantStream 按帧订阅读取。
        subscribeStream,
        getStreamVersion,
        readStream,
        supplements: run.supplements,
        supplementBusy: run.supplementBusy,
        canSupplement: run.streaming && run.dispatched && Boolean(run.sessionId),
        awaitingReceipt: Boolean(run.recovery) && !run.streaming && !run.controller,
        error: run.error,
        canRetry: Boolean(run.lastSent) && !run.dispatched,
        turnStatus: run.turnStatus,
        handledProposals,
        markProposalHandled,
        markProposalDismissed,
        send,
        cancelQuestions,
        stop,
        retryLast,
        dismissError,
        startNewSession,
        activateSession,
        undoTurn,
        restartHost,
    };
}

export type CanvasAssistantController = ReturnType<typeof useCanvasAssistant>;

/** 订阅进行中这一轮的流式内容；只有调用它的组件按帧重渲染。 */
export function useCanvasAssistantStream(assistant: Pick<CanvasAssistantController, "subscribeStream" | "getStreamVersion" | "readStream">) {
    const version = useSyncExternalStore(assistant.subscribeStream, assistant.getStreamVersion, assistant.getStreamVersion);
    return { version, ...assistant.readStream() };
}

/**
 * 编辑器外壳够宽才做停靠栏；窄了改成覆盖式抽屉，不把画布挤到不能用。
 */
export function useCanvasAssistantDockable(shellRef: { current: HTMLElement | null }) {
    const desktop = Boolean(Grid.useBreakpoint().lg);
    const [wide, setWide] = useState(true);
    useEffect(() => {
        const element = shellRef.current;
        if (!element || typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver((entries) => {
            const box = entries[0]?.contentRect;
            if (box) setWide(box.width >= ASSISTANT_DOCK_MIN_SHELL_WIDTH);
        });
        observer.observe(element);
        setWide(element.clientWidth >= ASSISTANT_DOCK_MIN_SHELL_WIDTH);
        return () => observer.disconnect();
    }, [shellRef]);
    return desktop && wide;
}
