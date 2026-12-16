import { useAssistantFeedback } from "@/components/assistant/assistant-status-banner";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { nanoid } from "nanoid";
import { ASSISTANT_TURN_INCOMPLETE_TEXT, agentAssistantFailureText, steerAgentChat } from "@/services/api/agent-assistant";
import { AgentChatNotAdmittedError, cancelAgentChat, cancelAssistantQuestions, createAssistantSession, getAssistantHistory, streamAgentChat, type AgentChatRequest, type AssistantBusinessScope, type AssistantHistory, type AssistantLoadedSkill, type AssistantTurn } from "@/services/api/agent-assistant";
import { markAssistantQuestionsCancelled, preserveAssistantQuestionCancellations } from "@/lib/assistant-question-answers";
import { resolveAssistantModel } from "@/lib/assistant-model";
import { useEffectiveConfig } from "@/stores/use-config-store";
import { flushModelConfig } from "@/services/model-config-repository";
import { workspaceCapabilities } from "@/services/workspace-mode";
import { isAssistantConnectionFailure, prepareAssistantSend, waitForAssistant } from "../canvas/assistant-readiness";
import { assistantCompactionNote, assistantLifecycleText } from "../canvas/canvas-assistant-copy";
import { updateCreationActivity, type CreationActivity } from "./creation-activity";
import { getErrorMessage } from "@/lib/errors";
import type { AssistantContextUsage } from "@/services/api/agent-assistant";

const turnKey = (turn: Pick<AssistantTurn, "turnId" | "logicalTurnId">) => turn.logicalTurnId || turn.turnId;

// 连续这么多次读取成功，这一轮却既不在运行也没有终态：认定宿主没有记录这条消息，停止等待。
const UNCONFIRMED_READ_LIMIT = 5;

// Pi owns the transcript. This hook holds only the current observer projection.
export function useAssistantSession(scope: AssistantBusinessScope | null) {
    const key = scope ? `${scope.kind}:${scope.id}` : "";
    const { feedback, notify, clearFeedback } = useAssistantFeedback(key);
    const showCompaction = useCallback((report: AssistantTurn["compactionReport"]) => {
        const note = assistantCompactionNote(report);
        if (note) notify(note, "info");
    }, [notify]);
    const config = useEffectiveConfig();
    const selectedModel = useMemo(() => resolveAssistantModel(config), [config]);
    const [turns, setTurns] = useState<AssistantTurn[]>([]);
    const [pendingTurn, setPendingTurn] = useState<AssistantTurn | null>(null);
    const [loadedSkills, setLoadedSkills] = useState<AssistantLoadedSkill[]>([]);
    const [busy, setBusy] = useState(false);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");
    const [connection, setConnection] = useState<"idle" | "sending" | "connected" | "observing" | "recovering">("idle");
    const [stopping, setStopping] = useState(false);
    const stopPending = useRef(false);
    const [sessionId, setSessionId] = useState("");
    const [contextUsage, setContextUsage] = useState<AssistantContextUsage | null>(null);
    const [hasMore, setHasMore] = useState(false), [loadingMore, setLoadingMore] = useState(false);
    const [activities, setActivities] = useState<{ turnId: string; items: CreationActivity[] }>({ turnId: "", items: [] });
    // 回复在等待整理较早的对话时的进度说明；只属于正在进行的那一轮。
    const [lifecycleNotice, setLifecycleNotice] = useState<{ turnId: string; text: string } | null>(null);
    const [draftVersion, setDraftVersion] = useState(0);
    const [supplementBusy, setSupplementBusy] = useState(false);
    const [supplementError, setSupplementError] = useState("");
    const supplementSending = useRef(false);
    const before = useRef<string | null>(null);
    const loadedIds = useRef(new Set<string>());
    const epoch = useRef(0);
    const observer = useRef<AbortController | null>(null);
    const recovery = useRef<ReturnType<typeof setTimeout> | null>(null);
    const sending = useRef(false);
    const awaitingTurn = useRef<string | null>(null);
    const pendingAdmission = useRef<{ clientRequestId: string; turnId: string; admit: (turnId: string) => void; reject?: () => void; admitted?: boolean } | null>(null);
    const scopeRef = useRef(scope);
    scopeRef.current = scope;
    const historyObserver = useRef<AbortController | null>(null);
    const recoveryFailures = useRef(0);
    const missingTurnReads = useRef(0);
    const historyRequest = useRef<Promise<AssistantHistory | undefined> | null>(null);
    // A preparation whose stream was lost: its caller is told once history settles it.
    const pendingCompletion = useRef<{ turnId: string; clientRequestId: string; onCompleted: (turn: AssistantTurn) => void } | null>(null);

    const readHistory = useCallback(async (): Promise<AssistantHistory | undefined> => {
        const target = scopeRef.current;
        if (!target || sending.current) return;
        const generation = epoch.current;
        const signal = historyObserver.current?.signal;
        const scheduleRecovery = () => {
            if (recovery.current) clearTimeout(recovery.current);
            if (generation !== epoch.current || signal?.aborted || sending.current) return;
            recovery.current = setTimeout(() => {
                recovery.current = null;
                void refresh().catch(() => {});
            }, Math.min(15000, 2000 * 2 ** Math.min(recoveryFailures.current, 3)));
        };
        try {
            if (workspaceCapabilities().local) await flushModelConfig();
            // 历史读取交给后台恢复，避免连接异常时持续锁住输入框。
            if (signal) await waitForAssistant(signal, undefined, 1);
            if (generation !== epoch.current || signal?.aborted || sending.current) return;
            const history = await getAssistantHistory(target, undefined, signal);
            if (generation !== epoch.current || signal?.aborted || sending.current) return;
            recoveryFailures.current = 0;
            setSessionId(history.sessionId);
            setContextUsage(history.contextUsage || null);
            setLoadedSkills(history.loadedSkills || []);
            if (loadedIds.current.size === 0) { setHasMore(Boolean(history.hasMore)); before.current = history.nextBefore || null; }
            const active = history.active ? { ...history.active, reply: history.active.reply || "", toolCalls: [], change: null, proposals: [], error: null, cancelled: false } : null;
            const recent = history.turns.map(turn => active && turnKey(turn) === turnKey(active) ? active : turn);
            if (active && !recent.some(turn => turnKey(turn) === turnKey(active))) recent.push(active);
            const pendingRequest = pendingAdmission.current;
            const rejection = pendingRequest && history.rejectedRequests?.find(receipt => receipt.clientRequestId === pendingRequest.clientRequestId);
            if (rejection) {
                awaitingTurn.current = null;
                pendingAdmission.current = null;
                setPendingTurn(null);
                pendingRequest.reject?.();
            }
            const admittedTurn = pendingRequest && recent.find(turn => turn.turnId === pendingRequest.turnId || turn.clientRequestId === pendingRequest.clientRequestId);
            if (!rejection && pendingRequest && admittedTurn) pendingRequest.admit(admittedTurn.turnId);
            for (const turn of history.turns) loadedIds.current.add(turnKey(turn));
            const waiting = pendingCompletion.current;
            const completed = waiting && history.turns.find(turn => turn.turnId === waiting.turnId || turn.clientRequestId === waiting.clientRequestId);
            if (waiting && completed) { pendingCompletion.current = null; waiting.onCompleted(completed); }
            const pendingId = awaitingTurn.current;
            setTurns(previous => {
                const updates = new Map(recent.map(turn => [turnKey(turn), history.active?.turnId === turn.turnId || turn.error && !turn.reply ? { ...turn, reply: turn.reply || previous.find(item => item.turnId === turn.turnId)?.reply || "" } : turn]));
                const retained = previous.filter(turn => !(rejection && (turn.turnId === pendingRequest?.turnId || turn.clientRequestId === rejection.clientRequestId)) && (loadedIds.current.has(turnKey(turn)) || turn.turnId === pendingId || updates.has(turnKey(turn))));
                const merged = retained.map(turn => preserveAssistantQuestionCancellations(updates.get(turnKey(turn)) || turn, turn));
                return [...merged, ...recent.filter(turn => !merged.some(item => turnKey(item) === turnKey(turn))).map(turn => updates.get(turnKey(turn))!)];
            });
            if (history.active && !awaitingTurn.current) awaitingTurn.current = history.active.turnId;
            const awaiting = awaitingTurn.current;
            const settled = awaiting ? history.turns.find(turn => turn.turnId === awaiting) : undefined;
            if (!awaiting || settled) {
                if (settled) showCompaction(settled.compactionReport);
                awaitingTurn.current = null;
                pendingAdmission.current = null;
                missingTurnReads.current = 0;
                setError(rejection ? agentAssistantFailureText(rejection.errorReason) : "");
                setConnection("idle");
            } else if (history.active?.turnId === awaiting) {
                // 宿主报告这一轮仍在执行：只是页面没有接上实时流，不是断线。
                missingTurnReads.current = 0;
                setError("");
                setConnection("observing");
            } else if (missingTurnReads.current + 1 >= UNCONFIRMED_READ_LIMIT) {
                // 读取一直成功，这一轮却既不在运行也没有终态：宿主没有记录它，停止等待并解锁输入。
                const lost = pendingAdmission.current;
                awaitingTurn.current = null;
                pendingAdmission.current = null;
                pendingCompletion.current = null;
                missingTurnReads.current = 0;
                setPendingTurn(null);
                if (lost?.admitted) {
                    // 保留气泡并标成未确认送达，下一次读历史时不能把它当作过期草稿丢掉。
                    loadedIds.current.add(awaiting);
                    setTurns(previous => previous.map(turn => turn.turnId === awaiting && !turn.completedAt && !turn.error
                        ? { ...turn, error: agentAssistantFailureText("turn_unconfirmed"), errorReason: "turn_unconfirmed" } : turn));
                } else lost?.reject?.();
                setError("");
                setConnection("idle");
            } else {
                missingTurnReads.current += 1;
                setError(missingTurnReads.current >= 3 ? "暂未确认这条消息的处理结果，正在继续核对。请勿重复发送，可稍后重新读取。" : "");
                setConnection("recovering");
            }
            setBusy(Boolean(history.active || awaitingTurn.current));
            if (recovery.current) clearTimeout(recovery.current);
            if (history.active || awaitingTurn.current) scheduleRecovery();
            return history;
        } catch (cause) {
            if (generation !== epoch.current || signal?.aborted || sending.current) return;
            if (awaitingTurn.current || isAssistantConnectionFailure(cause)) {
                recoveryFailures.current += 1;
                setBusy(Boolean(awaitingTurn.current));
                setConnection("recovering");
                if (recoveryFailures.current >= 3) setError("暂时无法读取处理状态，正在继续尝试。请勿重复发送，可稍后重新读取。");
                scheduleRecovery();
            } else {
                setConnection("idle");
                setError(getErrorMessage(cause, "读取对话失败"));
            }
            throw cause;
        }
    }, [showCompaction]);

    const refresh = useCallback((): Promise<AssistantHistory | undefined> => {
        if (historyRequest.current) return historyRequest.current;
        const request = readHistory().finally(() => {
            if (historyRequest.current === request) historyRequest.current = null;
        });
        historyRequest.current = request;
        return request;
    }, [readHistory]);

    useEffect(() => {
        epoch.current += 1;
        sending.current = false;
        stopPending.current = false; setStopping(false);
        awaitingTurn.current = null;
        pendingAdmission.current = null;
        pendingCompletion.current = null;
        recoveryFailures.current = 0;
        missingTurnReads.current = 0;
        observer.current?.abort();
        historyObserver.current?.abort();
        historyRequest.current = null;
        historyObserver.current = new AbortController();
        if (recovery.current) clearTimeout(recovery.current);
        loadedIds.current = new Set(); before.current = null; setHasMore(false); setLoadingMore(false);
        setTurns([]); setPendingTurn(null); setLoadedSkills([]); setSessionId(""); setContextUsage(null); setBusy(false); setError(""); setConnection("idle"); setLoading(false);
        setActivities({ turnId: "", items: [] }); setDraftVersion(0); setLifecycleNotice(null);
        supplementSending.current = false; setSupplementBusy(false); setSupplementError("");
        if (!key) return;
        const generation = epoch.current;
        setLoading(true);
        void refresh().catch(cause => { if (generation === epoch.current) setError(getErrorMessage(cause, "读取对话失败")); })
            .finally(() => { if (generation === epoch.current) setLoading(false); });
        return () => { epoch.current += 1; observer.current?.abort(); historyObserver.current?.abort(); if (recovery.current) clearTimeout(recovery.current); };
    }, [key, refresh]);

    /** onRejected 只在恢复读取证明请求未被受理时调用；直接失败仍以抛错返回给调用方。 */
    const send = async (text: string, request: AgentChatRequest = {}, onAdmitted?: (turnId: string) => void, onCompleted?: (turn: AssistantTurn) => void, onRejected?: () => void) => {
        const target = scopeRef.current;
        if (!target || sending.current || busy || loading || awaitingTurn.current || stopPending.current) throw new Error("请等待当前对话结束，或重新读取并确认处理结果后继续");
        const source = request.retryOfTurnId ? turns.find(turn => turn.turnId === request.retryOfTurnId) : undefined;
        if (request.retryOfTurnId && !source) throw new Error("原记录已更新，请读取最新结果后再重试");
        // 新消息开始后，上一轮的补充失败提示不再适用。
        sending.current = true; setBusy(true); setError(""); setSupplementError(""); setConnection("sending");
        if (recovery.current) { clearTimeout(recovery.current); recovery.current = null; }
        historyObserver.current?.abort();
        historyObserver.current = new AbortController();
        historyRequest.current = null;
        const attemptId = nanoid();
        const generation = epoch.current, logicalId = source ? turnKey(source) : attemptId, clientRequestId = request.clientRequestId || nanoid();
        const controller = new AbortController(); observer.current = controller;
        const draft: AssistantTurn = { turnId: attemptId, logicalTurnId: logicalId, retryOfTurnId: request.retryOfTurnId, userText: text, selectedNodeIds: [], reply: "", toolCalls: [], change: null, proposals: [], error: null, cancelled: false, attachments: request.attachments, skills: request.skills, permissionMode: request.permissionMode, questionAnswer: request.questionAnswer, questionAnswers: request.questionAnswers, generationPreparation: request.generationPreparation, createdAt: source?.createdAt || new Date().toISOString(), attemptStartedAt: new Date().toISOString() };
        draft.generationPreferences = request.generationPreferences || source?.generationPreferences;
        if (!request.retryOfTurnId) setPendingTurn({ ...draft, clientRequestId });
        setActivities({ turnId: attemptId, items: [] }); setLifecycleNotice(null);
        let currentId = attemptId, physicalId = attemptId, pending = "", frame = 0, settled = false, admitted = false, dispatched = false, published = false;
        let pendingParts: AssistantTurn["contentParts"];
        let completedTurn: AssistantTurn | undefined;
        const publish = () => {
            if (published || generation !== epoch.current) return;
            published = true;
            const turn = { ...draft };
            setTurns(value => {
                const index = value.findIndex(item => turnKey(item) === turnKey(turn));
                if (index < 0) return [...value, turn];
                const next = [...value]; next[index] = turn; return next;
            });
        };
        const update = (patch: Partial<AssistantTurn>) => {
            const id = currentId;
            Object.assign(draft, patch);
            if (published && generation === epoch.current) setTurns(value => value.map(turn => turn.turnId === id ? { ...turn, ...patch } : turn));
        };
        // 宿主每个 token 都会带一份完整内容快照：文字增量和快照合并到同一帧提交，避免逐 token 重渲染整页。
        const flush = () => {
            frame = 0;
            const patch: Partial<AssistantTurn> = {};
            if (pending) { draft.reply += pending; pending = ""; patch.reply = draft.reply; }
            if (pendingParts) { patch.contentParts = pendingParts; pendingParts = undefined; }
            if (patch.reply !== undefined || patch.contentParts) update(patch);
        };
        const schedule = () => { if (!frame) frame = requestAnimationFrame(flush); };
        const admit = (turnId?: string) => {
            if (generation !== epoch.current) return;
            update({ clientRequestId });
            if (turnId && turnId !== currentId) {
                physicalId = turnId;
                if (awaitingTurn.current === currentId) awaitingTurn.current = turnId;
                update({ turnId, logicalTurnId: request.retryOfTurnId ? draft.logicalTurnId : turnId });
                currentId = turnId; setActivities(value => ({ ...value, turnId }));
                if (pendingAdmission.current) pendingAdmission.current.turnId = turnId;
            }
            publish();
            setPendingTurn(null);
            if (pendingAdmission.current) pendingAdmission.current.admitted = true;
            if (!admitted) { admitted = true; setConnection("connected"); onAdmitted?.(currentId); }
        };
        try {
            await prepareAssistantSend(controller.signal, selectedModel);
            if (generation !== epoch.current) return;
            const activeSessionId = sessionId || await createAssistantSession(target);
            if (generation !== epoch.current) return;
            controller.signal.throwIfAborted();
            setSessionId(activeSessionId || "");
            dispatched = true;
            pendingAdmission.current = { clientRequestId, turnId: currentId, admit, reject: onRejected };
            await streamAgentChat(target, text, {
                onAdmitted: admit,
                onContextUsage: usage => { if (generation === epoch.current) setContextUsage(usage); },
                onSession: (id, turnId) => { if (generation !== epoch.current) return; setContextUsage(current => current?.sessionId === id ? current : null); setSessionId(id); setConnection("connected"); admit(turnId); },
                onDelta: delta => { pending += delta; schedule(); },
                onContent: parts => { if (generation !== epoch.current) return; pendingParts = parts; schedule(); },
                onPlan: plan => update({ plan }),
                onLifecycle: event => {
                    if (generation !== epoch.current) return;
                    if (event.phase === "compaction" || event.phase === "compaction_end") {
                        const text = assistantLifecycleText(event);
                        setLifecycleNotice(text ? { turnId: currentId, text } : null);
                        return;
                    }
                    setActivities(value => ({ turnId: currentId, items: updateCreationActivity(value.items, event) }));
                    if (event.phase === "tool_end" && event.success === true && event.toolName?.replace(/[._]/g, "").includes("creationdraft")) setDraftVersion(value => value + 1);
                },
                onTurnEnd: end => {
                    if (generation !== epoch.current) return;
                    admit(end.turnId); settled = true; cancelAnimationFrame(frame); flush();
                    setContextUsage(end.contextUsage || null);
                    setLoadedSkills(previous => [...previous.filter(skill => !(end.loadedSkills || []).some(item => item.skillId === skill.skillId && item.versionId === skill.versionId && item.contentHash === skill.contentHash)), ...end.loadedSkills || []]);
                    physicalId = end.turnId || physicalId;
                    // 认不出的原因用中性兜底，与历史读取和画布一致；不能一律说成助手暂时不可用。
                    update({ ...end, contentParts: end.contentParts, reply: end.error ? end.reply || draft.reply : end.reply, error: end.error ? agentAssistantFailureText(end.errorReason ?? undefined, ASSISTANT_TURN_INCOMPLETE_TEXT) : null, turnId: end.turnId || currentId, logicalTurnId: end.logicalTurnId || draft.logicalTurnId || currentId });
                    showCompaction(end.compactionReport);
                    completedTurn = { ...draft };
                    onCompleted?.(completedTurn);
                },
            }, { ...request, clientRequestId, signal: controller.signal, sessionId: activeSessionId || undefined });
            return completedTurn;
        } catch (cause) {
            if (generation !== epoch.current) throw cause;
            if (!admitted && (!dispatched || cause instanceof AgentChatNotAdmittedError)) { setPendingTurn(null); pendingAdmission.current = null; setBusy(false); setConnection("idle"); throw cause; }
            if (settled) return;
            // Keep unconfirmed requests pending until history proves admission or rejection.
            cancelAnimationFrame(frame); flush();
            setConnection("recovering");
            awaitingTurn.current = physicalId || currentId;
            sending.current = false;
            // The settled turn may arrive on any later recovery read; deliver it
            // then instead of holding this call in a polling loop.
            if (request.generationPreparation && onCompleted) pendingCompletion.current = { turnId: currentId, clientRequestId, onCompleted };
            const history = await refresh().catch(() => undefined);
            const recovered = request.generationPreparation ? history?.turns.find(turn => turn.turnId === currentId || turn.clientRequestId === clientRequestId) : undefined;
            if (recovered) {
                settled = true;
                completedTurn = recovered;
                return recovered;
            }
        } finally {
            cancelAnimationFrame(frame); flush();
            if (generation === epoch.current) { sending.current = false; observer.current = null; setLifecycleNotice(null); if (settled) { pendingAdmission.current = null; setBusy(false); setConnection("idle"); } }
        }
    };
    const supplement = async (text: string, request: AgentChatRequest, onAdmitted?: () => void) => {
        const target = scopeRef.current, generation = epoch.current;
        const turnId = awaitingTurn.current || activities.turnId;
        if (!target || !busy || (connection !== "connected" && connection !== "observing") || !sessionId || !turnId || supplementSending.current || !request.clientRequestId) {
            // 调用方只靠 supplementError 提示补充失败；前置条件不满足（例如刚转入恢复中）也要说明，输入框内容保留。
            const refused = new Error("当前无法补充，请等待回复或同步完成后再发送，输入已保留。");
            if (!supplementSending.current) setSupplementError(refused.message);
            throw refused;
        }
        supplementSending.current = true; setSupplementBusy(true); setSupplementError("");
        try {
            await steerAgentChat(target, sessionId, text, request);
            if (generation !== epoch.current) return;
            setTurns(value => value.map(turn => turn.turnId !== turnId || turn.supplementInputs?.some(item => item.requestId === request.clientRequestId) ? turn : { ...turn, supplementInputs: [...turn.supplementInputs || [], { requestId: request.clientRequestId, message: text, attachments: request.attachments, skills: request.skills }] }));
            onAdmitted?.();
        } catch (cause) {
            if (generation === epoch.current) setSupplementError("补充要求未确认接收，输入已保留。" + (getErrorMessage(cause, "请核对最新回复后再重试。")));
            throw cause;
        } finally { if (generation === epoch.current) { supplementSending.current = false; setSupplementBusy(false); } }
    };
    const loadMore = async () => {
        const target = scopeRef.current, cursor = before.current, generation = epoch.current;
        if (!target || !cursor || loadingMore) return false;
        setLoadingMore(true);
        try {
            const history = await getAssistantHistory(target, undefined, undefined, cursor);
            if (generation !== epoch.current) return false;
            for (const turn of history.turns) loadedIds.current.add(turnKey(turn));
            setTurns(previous => [...history.turns.filter(turn => !previous.some(item => turnKey(item) === turnKey(turn))), ...previous]);
            before.current = history.nextBefore || null; setHasMore(Boolean(history.hasMore));
            return true;
        } catch (cause) {
            if (generation !== epoch.current) return false;
            throw cause;
        } finally { if (generation === epoch.current) setLoadingMore(false); }
    };
    const cancelQuestions = async (turnId: string, groupId: string) => {
        const target = scopeRef.current, generation = epoch.current;
        if (!target || !sessionId) throw new Error("当前对话尚未就绪，请稍后重试。");
        const questionIds = await cancelAssistantQuestions(target, sessionId, turnId, groupId);
        if (generation === epoch.current) setTurns(previous => markAssistantQuestionsCancelled(previous, turnId, questionIds));
    };
    const stop = async () => {
        const target = scopeRef.current, generation = epoch.current;
        if (!target || stopPending.current || !busy || connection === "sending") return;
        stopPending.current = true; setStopping(true);
        const currentObserver = observer.current;
        try { await cancelAgentChat(target); if (generation !== epoch.current) return; if (currentObserver && observer.current === currentObserver) currentObserver.abort(); else if (!currentObserver) await refresh(); }
        finally { if (generation === epoch.current) { stopPending.current = false; setStopping(false); } }
    };
    return { turns, pendingTurn, loadedSkills, busy, activeTurnId: busy ? awaitingTurn.current || activities.turnId : "", loading, error, connection, sessionId, contextUsage, send, supplement, supplementBusy, supplementError, cancelQuestions, stop, stopping, refresh, hasMore, loadingMore, loadMore, activities, draftVersion,
        feedback, notify, clearFeedback, lifecycleNotice: busy ? lifecycleNotice : null };
}
