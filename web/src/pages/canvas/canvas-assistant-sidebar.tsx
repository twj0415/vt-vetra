import { createClientId } from "@/lib/client-id";
import { creativeCopy } from "@/constants/creative-copy";
import { Button, Input, Popover, Tooltip } from "antd";
import { ChevronDown, MessageSquarePlus, Search, Undo2, X, ArrowUpRight } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useNavigate } from "react-router";

import { CanvasAssistantMark } from "./canvas-assistant-launcher";
import { CanvasAssistantWindow } from "./canvas-assistant-window";
import { assetLibraryQueryKey, assetPickerQueryKey } from "@/components/assets/asset-view-session";
import { appQueryClient } from "@/lib/query-client";
import { buildAssetMentionReferences, canvasNodeMentionToken, canvasResourceMentionToken, canvasSkillMentionToken, referencedAssetIdsInPrompt, type CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { CanvasReferenceShelf, selectedReferenceItems } from "./canvas-assistant-references";
import type { AssistantGenerationProposal, AssistantSkillSelection, AssistantTurn, CreationQuestionAnswer } from "@/services/api/agent-assistant";
import { listAvailableSkills, type Skill } from "@/services/api/skills";
import { buildSkillMentionReferences } from "@/services/skill-runtime";
import { captureUserScope, userScopeMatches } from "@/lib/user-scope-guard";
import { getActiveUserScope, getActiveUserScopeEpoch, subscribeUserScope } from "@/lib/user-scope";
import { attachmentFromCanvasReference, attachmentRangeError, readAssistantInputDraft, saveAssistantInputDraft, uploadAssistantAttachment } from "@/services/assistant-attachments";
import { usePersonalAssetLibraryQuery } from "@/hooks/use-personal-asset-library";
import { CanvasAssistantInputAttachments, type CanvasAssistantInputAttachment } from "./canvas-assistant-attachments";
import { assistantContinuation } from "./canvas-assistant-copy";
import { CanvasAssistantComposer } from "./canvas-assistant-composer";
import { hostStatusBanner, type AssistantNotice } from "@/components/assistant/assistant-status-banner";
import { ASSISTANT_ATTACHMENT_FILE_TYPES, ASSISTANT_ATTACHMENT_LIMIT, ASSISTANT_ATTACHMENT_LIMIT_TEXT, assistantAttachmentFileAccept, assistantAttachmentFileKind } from "@/lib/assistant-attachment-files";
import { CanvasAssistantTurnView, CanvasAssistantUserMessage } from "./canvas-assistant-turn";
import { useCanvasAssistantStream, type CanvasAssistantController } from "./use-canvas-assistant";
import "./canvas-assistant-sidebar.css";
import { getErrorMessage } from "@/lib/errors";
import { ROUTES } from "@/constants/routes";

type Props = {
    assistant: CanvasAssistantController;
    canvasTitle: string;
    dockable: boolean;
    readOnly: boolean;
    selectedNodeIds: string[];
    references: CanvasResourceReference[];
    onLocateNodes: (nodeIds: string[]) => void;
    onLocateRow?: (nodeId: string, rowId: string) => void;
    onRunProposal: (proposal: AssistantGenerationProposal, turnId: string) => void;
    onOpenModelSettings: () => void;
    proposalFeedback?: Record<string, string>;
    runningProposalIds?: ReadonlySet<string>;
};

function AssistantHistory({ assistant }: { assistant: CanvasAssistantController }) {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    const busy = assistant.streaming || assistant.sessionBusy;
    const current = assistant.sessions.find(session => session.sessionId === assistant.sessionId);
    const filter = query.trim().toLowerCase();
    const sessions = open ? assistant.sessions.filter(session => (session.title || "新对话").toLowerCase().includes(filter)) : [];
    return <h2 className="canvas-assistant-heading">
        <Popover trigger="click" placement="bottomLeft" arrow={false} destroyOnHidden open={open}
            onOpenChange={next => { setOpen(next); setQuery(""); }}
            content={<div className="canvas-assistant-history" data-canvas-no-zoom data-canvas-wheel-scroll onPointerDown={event => event.stopPropagation()}>
                <Input autoFocus allowClear prefix={<Search size={14} aria-hidden />} aria-label="搜索历史对话" placeholder="搜索历史对话"
                    value={query} onChange={event => setQuery(event.target.value)} />
                <div className="thin-scrollbar">
                    {sessions.map(session => <button key={session.sessionId} type="button" aria-current={session.sessionId === assistant.sessionId}
                        disabled={busy} onClick={() => {
                            setOpen(false);
                            if (session.sessionId !== assistant.sessionId) void assistant.activateSession(session.sessionId);
                        }}>
                        <span className="truncate">{session.title || "新对话"}</span>
                        <span className="canvas-assistant-meta shrink-0">{session.turnCount} 轮</span>
                    </button>)}
                    {!sessions.length && <span role="status" className="canvas-assistant-meta">{filter ? "没有匹配的对话" : "暂无历史对话"}</span>}
                </div>
            </div>}>
            <button type="button" aria-label="历史对话" aria-expanded={open} disabled={busy}>
                <span className="truncate">{current?.title || "新对话"}</span><ChevronDown size={14} aria-hidden />
            </button>
        </Popover>
    </h2>;
}

export function CanvasAssistantSidebar(props: Props) {
    const navigate = useNavigate();
    const { assistant, dockable, readOnly, selectedNodeIds, references, onLocateNodes, onRunProposal, onOpenModelSettings } = props;
    const { notify, clearFeedback } = assistant;
    const [draft, setDraft] = useState("");
    const [inputAttachments, setInputAttachments] = useState<CanvasAssistantInputAttachment[]>([]);
    const [selectedSkills, setSelectedSkills] = useState<AssistantSkillSelection[]>([]);
    const [uploadProgress, setUploadProgress] = useState(() => new Map<string, number>());
    const activeUploads = useRef(new Map<string, AbortController>()).current;
    const attachments = useMemo(() => inputAttachments.flatMap(item => item.status === "ready" ? [item.attachment] : []), [inputAttachments]);
    const hasPendingAttachments = inputAttachments.length !== attachments.length;
    const attachmentCount = useRef(0);
    attachmentCount.current = inputAttachments.length;
    const [draftLoaded, setDraftLoaded] = useState(false);
    const [draftReadAttempt, setDraftReadAttempt] = useState(0);
    const [draftSaveAttempt, setDraftSaveAttempt] = useState(0);
    const [draftStatus, setDraftStatus] = useState<"loading" | "read-failed" | "save-failed" | null>(null);
    const [loadedDraftIdentity, setLoadedDraftIdentity] = useState<string | null>(null);
    const draftWriteVersion = useRef(0);
    const [referencePickerSource, setReferencePickerSource] = useState<"canvas" | "assets" | null>(null);
    const [availableSkills, setAvailableSkills] = useState<Skill[]>([]);
    const [skillsLoading, setSkillsLoading] = useState(false);
    const [skillsError, setSkillsError] = useState("");
    const inputGeneration = useRef(0);
    const inputScope = useRef(captureUserScope());
    const accountEpoch = useSyncExternalStore(subscribeUserScope, () => `${getActiveUserScope()}:${getActiveUserScopeEpoch()}`, () => "");
    const draftIdentity = JSON.stringify([assistant.canvasId, accountEpoch]);
    const [draftSelection, setDraftSelection] = useState<string[] | null>(null);
    const [previousSelection, setPreviousSelection] = useState<{ ids: string[] | null } | null>(null);
    const { data: personalAssets, isPending: assetsPending, isError: assetsFailed } = usePersonalAssetLibraryQuery();
    const logRef = useRef<HTMLDivElement | null>(null);
    const followLatestRef = useRef(true);
    const mediaReferences = useMemo(() => references.filter(item => ["image", "video", "audio"].includes(item.kind)), [references]);
    const libraryReferences = useMemo(() => buildAssetMentionReferences(personalAssets || []), [personalAssets]);
    const assetMediaReferences = useMemo(() => libraryReferences.filter(item => ["image", "video", "audio"].includes(item.kind)), [libraryReferences]);
    const messageReferences = useMemo(() => new Map([...references, ...libraryReferences].map(item => [canvasResourceMentionToken(item), item])), [references, libraryReferences]);
    const pickerReferences = referencePickerSource === "canvas" ? mediaReferences : assetMediaReferences;
    const pickerCount = pickerReferences.length;

    useEffect(() => {
        const generation = ++inputGeneration.current, expected = captureUserScope(); inputScope.current = expected;
        setDraftSelection(null);
        setPreviousSelection(null);
        setDraftLoaded(false); setLoadedDraftIdentity(null); setDraft(""); setInputAttachments([]); setSelectedSkills([]); setUploadProgress(new Map()); setAvailableSkills([]); setReferencePickerSource(null);
        setDraftStatus(null);
        const loadingTimer = window.setTimeout(() => setDraftStatus("loading"), 500);
        void readAssistantInputDraft(assistant.canvasId, expected).then(saved => {
            if (generation !== inputGeneration.current || !userScopeMatches(expected)) return;
            setDraftStatus(null);
            if (saved) {
                const text = saved.text || "", skills = saved.skills || [];
                const tokens = skills.map(skill => canvasSkillMentionToken(skill.skillId)).filter(token => !text.includes(token));
                setDraft([...tokens, text].join(" "));
                setDraftSelection(saved.selectedNodeIds ?? null);
                setInputAttachments((saved.attachments || []).map(attachment => ({ id: createClientId(), status: "ready", attachment }))); setSelectedSkills(skills);
            }
            setDraftLoaded(true);
            setLoadedDraftIdentity(draftIdentity);
        }).catch(() => {
            if (generation !== inputGeneration.current || !userScopeMatches(expected)) return;
            setDraftStatus("read-failed");
        }).finally(() => window.clearTimeout(loadingTimer));
        return () => {
            window.clearTimeout(loadingTimer);
            inputGeneration.current++;
            activeUploads.forEach(controller => controller.abort());
            activeUploads.clear();
        };
    }, [activeUploads, assistant.canvasId, draftIdentity, draftReadAttempt]);

    useEffect(() => {
        if (!draftLoaded || loadedDraftIdentity !== draftIdentity) return;
        const generation = inputGeneration.current;
        const version = ++draftWriteVersion.current;
        const expected = inputScope.current;
        const isCurrent = () => generation === inputGeneration.current && version === draftWriteVersion.current && userScopeMatches(expected);
        void saveAssistantInputDraft(assistant.canvasId, { text: draft, attachments, skills: selectedSkills, selectedNodeIds: draftSelection ?? undefined }, expected).then(() => {
            if (isCurrent()) setDraftStatus(null);
        }, () => {
            if (isCurrent()) setDraftStatus("save-failed");
        });
    }, [assistant.canvasId, attachments, draft, draftIdentity, draftLoaded, draftSaveAttempt, loadedDraftIdentity, selectedSkills, draftSelection]);

    useEffect(() => {
        if (!referencePickerSource || loadedDraftIdentity !== draftIdentity) return;
        if (pickerCount || (referencePickerSource === "assets" && assetsPending)) return;
        setReferencePickerSource(null);
        if (referencePickerSource === "assets" && assetsFailed) {
            notify("暂时无法读取资产库，请稍后重试");
        } else {
            notify(referencePickerSource === "canvas" ? "当前画布暂无可用素材" : "资产库暂无可用素材", "info");
        }
    }, [assetsFailed, assetsPending, draftIdentity, loadedDraftIdentity, notify, pickerCount, referencePickerSource]);

    const upload = useCallback(async (id: string, file: File) => {
        if (activeUploads.has(id)) return;
        const generation = inputGeneration.current, expected = inputScope.current;
        const controller = new AbortController();
        activeUploads.set(id, controller);
        const isCurrent = () => !controller.signal.aborted && generation === inputGeneration.current && userScopeMatches(expected);
        setInputAttachments(items => items.map(item => item.id === id && item.status === "failed" ? { id, status: "uploading", file } : item));
        try {
            const attachment = await uploadAssistantAttachment(file, expected, id, (loaded, total) => {
                if (!isCurrent() || total <= 0 || !Number.isFinite(total) || !Number.isFinite(loaded)) return;
                const progress = Math.min(100, Math.max(0, Math.round(loaded / total * 100)));
                setUploadProgress(current => current.get(id) === progress ? current : new Map(current).set(id, progress));
            }, controller.signal);
            if (!isCurrent()) return;
            void appQueryClient.invalidateQueries({ queryKey: assetLibraryQueryKey(expected) });
            void appQueryClient.invalidateQueries({ queryKey: assetPickerQueryKey(expected) });
            setInputAttachments(items => items.map(item => item.id === id ? { id, status: "ready", attachment } : item));
        } catch (error) {
            if (!isCurrent()) return;
            setInputAttachments(items => items.map(item => item.id === id ? { id, status: "failed", file, error: getErrorMessage(error, "上传没有完成") } : item));
        } finally {
            if (activeUploads.get(id) === controller) {
                activeUploads.delete(id);
                setUploadProgress(current => {
                    if (!current.has(id)) return current;
                    const next = new Map(current);
                    next.delete(id);
                    return next;
                });
            }
        }
    }, [activeUploads]);

    const addFiles = useCallback((files: File[]) => {
        if (readOnly || !draftLoaded || loadedDraftIdentity !== draftIdentity || !userScopeMatches(inputScope.current)) return;
        if (attachmentCount.current + files.length > ASSISTANT_ATTACHMENT_LIMIT) {
            notify(ASSISTANT_ATTACHMENT_LIMIT_TEXT);
            return;
        }
        const supported = files.filter(file => assistantAttachmentFileKind(file));
        if (supported.length < files.length) notify(`已跳过 ${files.length - supported.length} 个不支持的文件，请选择图片、视频、音频或纯文本文件`);
        else clearFeedback();
        if (!supported.length) return;
        attachmentCount.current += supported.length;
        const entries = supported.map(file => ({ id: createClientId(), file, status: "uploading" as const }));
        setInputAttachments(items => [...items, ...entries]);
        entries.forEach(item => void upload(item.id, item.file));
    }, [clearFeedback, draftIdentity, draftLoaded, loadedDraftIdentity, notify, readOnly, upload]);

    const removeAttachment = (id: string) => {
        activeUploads.get(id)?.abort();
        attachmentCount.current--;
        setInputAttachments(items => items.filter(item => item.id !== id));
    };

    const addReferenceAttachment = (reference: CanvasResourceReference) => {
        if (attachmentCount.current >= ASSISTANT_ATTACHMENT_LIMIT) {
            notify(ASSISTANT_ATTACHMENT_LIMIT_TEXT);
            return;
        }
        try {
            const attachment = attachmentFromCanvasReference(reference);
            if (attachments.some(item => item.resourceId === attachment.resourceId && item.nodeId === attachment.nodeId && item.assetId === attachment.assetId)) {
                setReferencePickerSource(null);
                notify("这份素材已添加");
                return;
            }
            attachmentCount.current++;
            const id = createClientId();
            setInputAttachments(items => [...items, { id, status: "ready", attachment }]);
            setReferencePickerSource(null);
            clearFeedback();
        } catch (error) {
            notify(getErrorMessage(error, "无法添加素材"));
        }
    };

    const loadSkills = useCallback(async () => {
        const expected = inputScope.current;
        setSkillsLoading(true); setSkillsError("");
        try { const data = await listAvailableSkills(); if (userScopeMatches(expected)) setAvailableSkills(data.skills.filter(skill => skill.status === 1)); }
        catch { setSkillsError("没有读到已安装技能，请重试。"); }
        finally { setSkillsLoading(false); }
    }, []);

    const slashSkillReferences = useMemo(() => buildSkillMentionReferences(availableSkills), [availableSkills]);
    const composerReferences = useMemo(() => [...references, ...buildSkillMentionReferences([], selectedSkills)], [references, selectedSkills]);
    const changeDraft = useCallback((value: string) => {
        setDraft(value);
        setSelectedSkills(items => items.filter(skill => value.includes(canvasSkillMentionToken(skill.skillId))));
    }, []);

    const selectSlashSkill = useCallback((reference: CanvasResourceReference) => {
        const skill = reference.skill;
        if (readOnly || !skill?.versionId || !/^[a-f0-9]{64}$/i.test(skill.contentHash)) return false;
        setSelectedSkills(items => items.some(item => item.skillId === skill.skillId) ? items : [...items, {
            skillId: skill.skillId,
            versionId: skill.versionId,
            contentHash: skill.contentHash,
            skillName: skill.skillName,
            version: skill.version,
        }]);
        return reference;
    }, [readOnly]);

    // 编辑开始后冻结目标，定位历史消息、查看其他节点都不会悄悄替换草稿里的引用。
    const hasDraft = Boolean(draft.trim() || inputAttachments.length);
    const hadDraft = useRef(false);
    useLayoutEffect(() => {
        if (!draftLoaded || loadedDraftIdentity !== draftIdentity || assistant.streaming) {
            hadDraft.current = false;
            return;
        }
        if (hasDraft && draftSelection === null) setDraftSelection([...selectedNodeIds]);
        if (!hasDraft && hadDraft.current) {
            setDraftSelection(null);
            setPreviousSelection(null);
        }
        hadDraft.current = hasDraft;
    }, [assistant.streaming, draftIdentity, draftLoaded, draftSelection, hasDraft, loadedDraftIdentity, selectedNodeIds]);

    // 流式内容按帧单独订阅：只重渲染面板，画布页保持不动。
    const live = useCanvasAssistantStream(assistant);
    const turnCount = assistant.turns.length;
    useLayoutEffect(() => {
        const node = logRef.current;
        if (node && followLatestRef.current) node.scrollTop = node.scrollHeight;
    }, [turnCount, live.version, live.streamed, assistant.pendingUserText, live.lifecycleNotice, props.proposalFeedback]);

    const inputReady = draftLoaded && loadedDraftIdentity === draftIdentity;
    const attachedIds = assistant.streaming ? [] : draftSelection ?? selectedNodeIds;
    const staleSelection = attachedIds.some(id => !messageReferences.has(canvasNodeMentionToken(id)));
    let notice: AssistantNotice | null = null;
    if (draftStatus === "read-failed") {
        notice = { text: "无法读取草稿", tone: "error", required: true, actionLabel: "重新读取草稿", onAction: () => setDraftReadAttempt(value => value + 1) };
    } else if (draftStatus === "save-failed") {
        notice = { text: "草稿未保存，请保持窗口打开", tone: "error", actionLabel: "重新保存草稿", onAction: () => setDraftSaveAttempt(value => value + 1) };
    } else if (assistant.notice) {
        notice = hostStatusBanner(assistant.notice, assistant.statusBusy, onOpenModelSettings, () => void assistant.restartHost());
    } else if (assistant.error) {
        notice = {
            text: assistant.error,
            tone: assistant.awaitingReceipt ? "warning" : "error",
            actionLabel: assistant.canRetry ? "重试" : "重新读取",
            onAction: assistant.canRetry ? assistant.retryLast : () => void assistant.reloadHistory(),
            disabled: assistant.canRetry && assistant.modelBlocked,
            onClose: assistant.awaitingReceipt ? undefined : assistant.dismissError,
        };
    } else if (assistant.historyError || assistant.awaitingReceipt) {
        notice = {
            text: assistant.historyError || "正在确认处理结果，请勿重复发送。",
            tone: assistant.awaitingReceipt ? "warning" : "error",
            actionLabel: "重新读取",
            onAction: () => void assistant.reloadHistory(),
        };
    } else if (inputReady && staleSelection && !readOnly) {
        notice = { text: "请移除已失效的画布节点，或重新选择。", tone: "warning" };
    } else if (draftStatus === "loading") {
        notice = { text: "正在读取草稿…", tone: "loading" };
    } else if (referencePickerSource === "assets" && assetsPending) {
        notice = { text: "正在读取资产库…", tone: "loading" };
    }
    const composerDisabled = readOnly || !inputReady;
    const composerReason = readOnly ? `这个画布是只读的，不能让${creativeCopy.assistantName}改动。` : undefined;
    const canReplaceSelection = !readOnly && !assistant.streaming && draftSelection !== null && selectedNodeIds.length > 0
        && (selectedNodeIds.length !== attachedIds.length || selectedNodeIds.some((id, index) => id !== attachedIds[index]));
    const changeSelection = useCallback((ids: string[]) => {
        // null 表示跟随选区，撤销后应继续跟随。
        setPreviousSelection({ ids: draftSelection });
        setDraftSelection(ids);
    }, [draftSelection]);
    const candidates = useMemo(() => canReplaceSelection ? selectedReferenceItems(selectedNodeIds, messageReferences, { onLocate: onLocateNodes }) : [],
        [canReplaceSelection, selectedNodeIds, messageReferences, onLocateNodes]);
    const mergedIds = useMemo(() => canReplaceSelection ? [...new Set([...attachedIds, ...selectedNodeIds])] : attachedIds,
        [canReplaceSelection, attachedIds, selectedNodeIds]);
    const memberIds = attachedIds.length === 1 ? messageReferences.get(canvasNodeMentionToken(attachedIds[0]))?.memberIds : undefined;
    const selection = useMemo(() => selectedReferenceItems(attachedIds, messageReferences, {
        onLocate: onLocateNodes,
        onRemove: readOnly ? undefined : id => changeSelection(attachedIds.filter(nodeId => nodeId !== id)),
    }), [attachedIds, changeSelection, messageReferences, onLocateNodes, readOnly]);

    const send = useCallback(() => {
        const text = draft;
        if (staleSelection || (!assistant.streaming && assistant.modelBlocked)) return;
        if (attachments.length > ASSISTANT_ATTACHMENT_LIMIT) {
            notify(ASSISTANT_ATTACHMENT_LIMIT_TEXT);
            return;
        }
        if ((!text.trim() && !attachments.length) || readOnly || !draftLoaded || loadedDraftIdentity !== draftIdentity || !userScopeMatches(inputScope.current) || hasPendingAttachments || attachments.some(item => attachmentRangeError(item)) || assistant.awaitingReceipt || assistant.sessionBusy || assistant.supplementBusy || (assistant.streaming && !assistant.canSupplement)) return;
        // @ 引用到的素材库素材由界面按用户原文推导后交给后端校验归属：
        // 模型不能自己声明要读哪些素材。
        const assetReferences = [...new Set([...referencedAssetIdsInPrompt(text), ...attachments.flatMap(item => item.assetId ? [item.assetId] : [])])]
            .map((id) => ({ kind: "asset" as const, id }));
        if (assetReferences.length > ASSISTANT_ATTACHMENT_LIMIT) {
            notify(`每条消息最多引用 ${ASSISTANT_ATTACHMENT_LIMIT} 份资产库素材`);
            return;
        }
        followLatestRef.current = true;
        clearFeedback();
        setDraft("");
        setDraftSelection(null);
        setPreviousSelection(null);
        setInputAttachments([]); setSelectedSkills([]);
        void assistant.send(text, attachedIds, assetReferences, { attachments, skills: selectedSkills });
    }, [assistant, attachedIds, attachments, clearFeedback, draft, draftIdentity, draftLoaded, hasPendingAttachments, loadedDraftIdentity, notify, readOnly, selectedSkills, staleSelection]);

    // 轮次视图做了 memo，回调保持引用稳定，流式期间历史轮次不重渲染。
    const { undoTurn, send: sendAssistant } = assistant;
    const handleUndo = useCallback((turnId: string) => { void undoTurn(turnId); }, [undoTurn]);
    const handleAnswer = useCallback(async (answer: CreationQuestionAnswer, clientRequestId: string) => { await sendAssistant(answer.text, [], [], { questionAnswer: answer, clientRequestId }); }, [sendAssistant]);
    const handleAnswerGroup = useCallback(async (answers: CreationQuestionAnswer[], message: string, clientRequestId: string) => { await sendAssistant(message, [], [], { questionAnswers: answers, clientRequestId }); }, [sendAssistant]);
    const continueDraft = useCallback(() => {
        const previous = assistant.turns.at(-1);
        if (!previous || !inputReady || !userScopeMatches(inputScope.current)) return;
        if (hasDraft || selectedSkills.length) {
            notify("请先发送或清空当前草稿，再继续上一轮。");
            return;
        }
        const restored = assistantContinuation(previous);
        setDraft(restored.text);
        setDraftSelection(restored.selectedNodeIds);
        setInputAttachments(restored.attachments.map(attachment => ({ id: createClientId(), status: "ready", attachment })));
        setSelectedSkills(restored.skills);
        setPreviousSelection(null);
        if (restored.attachments.length > ASSISTANT_ATTACHMENT_LIMIT) notify(ASSISTANT_ATTACHMENT_LIMIT_TEXT);
        else clearFeedback();
    }, [assistant.turns, clearFeedback, hasDraft, inputReady, notify, selectedSkills.length]);
    const pendingVisible = Boolean(assistant.pendingUserText || assistant.pendingAttachments.length);
    const liveTurn: AssistantTurn | null = pendingVisible ? {
        ...live.progress,
        turnId: assistant.pendingKey || "pending", userText: assistant.pendingUserText || "", selectedNodeIds: assistant.pendingSelectedNodeIds,
        attachments: assistant.pendingAttachments, skills: assistant.pendingSkills, reply: live.streamed, contentParts: live.contentParts,
        toolCalls: [], change: null, proposals: [], error: null, cancelled: false, createdAt: assistant.pendingStartedAt || "",
    } : null;

    return (
        <CanvasAssistantWindow open={assistant.open} dockable={dockable} width={assistant.width} onWidthChange={assistant.setWidth} onClose={() => assistant.setOpen(false)}>
        {(windowControls, onHeaderPointerDown) => <div className="canvas-assistant-panel" data-canvas-no-zoom>
            <header className="canvas-assistant-header" onPointerDown={onHeaderPointerDown}>
                <AssistantHistory key={draftIdentity} assistant={assistant} />
                {windowControls}
                <Tooltip title="新对话">
                    <Button type="text" size="small" aria-label="新对话" disabled={assistant.streaming || assistant.sessionBusy} icon={<MessageSquarePlus className="size-4" />} onClick={() => void assistant.startNewSession()} />
                </Tooltip>
                <Tooltip title={`关闭${creativeCopy.canvasName}`}>
                    <Button type="text" size="small" aria-label={`关闭${creativeCopy.canvasName}`} icon={<X className="size-4" />} onClick={() => assistant.setOpen(false)} />
                </Tooltip>
            </header>

            <div ref={logRef} className="canvas-assistant-log" data-canvas-wheel-scroll onScroll={() => { const node = logRef.current; if (node) followLatestRef.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48; }}>
                {!assistant.historyLoaded && !assistant.historyError && !assistant.notice ? <p className="canvas-assistant-meta" role="status">正在读取对话…</p> : null}
                {assistant.historyLoaded && turnCount === 0 && !assistant.pendingUserText && !assistant.pendingAttachments.length ? (
                    <div className="canvas-assistant-empty">
                        <CanvasAssistantMark />
                        <h3>{creativeCopy.canvasEmptyTitle}</h3>
                        {creativeCopy.canvasStarters.map(starter => (
                            <button key={starter.prompt} type="button" className="canvas-assistant-starter" onClick={() => changeDraft(starter.prompt)}>
                                <span>{starter.label}</span><ArrowUpRight size={14} aria-hidden="true" />
                            </button>
                        ))}
                    </div>
                ) : null}

                {/* 进行中这一轮和历史轮次放在同一个列表里：结束时最终轮次沿用它的 key，界面只更新内容。 */}
                {[
                    ...assistant.turns.map((turn) => (
                        <CanvasAssistantTurnView
                            key={assistant.renderKeys[turn.turnId] ?? turn.turnId}
                            turn={turn}
                            references={messageReferences}
                            turns={assistant.turns}
                            status={assistant.turnStatus[turn.turnId]}
                            handledProposals={assistant.handledProposals}
                            proposalFeedback={props.proposalFeedback}
                            runningProposalIds={props.runningProposalIds}
                            sessionId={assistant.sessionId}
                            canvasId={assistant.canvasId}
                            onLocate={onLocateNodes}
                            onLocateRow={props.onLocateRow}
                            onUndo={handleUndo}
                            onRunProposal={onRunProposal}
                            onDismissProposal={assistant.markProposalDismissed}
                            onContinue={!readOnly && !assistant.streaming && !assistant.sessionBusy && turn.turnId === assistant.turns.at(-1)?.turnId ? continueDraft : undefined}
                            answerDisabled={readOnly || assistant.streaming || assistant.sessionBusy || assistant.modelBlocked}
                            onAnswer={handleAnswer}
                            onAnswerGroup={handleAnswerGroup}
                            onCancelQuestions={assistant.cancelQuestions}
                        />
                    )),
                    liveTurn ? (
                        <CanvasAssistantTurnView
                            key={liveTurn.turnId}
                            turn={liveTurn}
                            references={messageReferences}
                            turns={assistant.turns}
                            handledProposals={assistant.handledProposals}
                            sessionId={assistant.sessionId}
                            canvasId={assistant.canvasId}
                            onLocate={onLocateNodes}
                            onLocateRow={props.onLocateRow}
                            onUndo={handleUndo}
                            onRunProposal={onRunProposal}
                            onDismissProposal={assistant.markProposalDismissed}
                            live={{ running: assistant.streaming, startedAt: assistant.pendingStartedAt, notice: live.lifecycleNotice, summary: live.progress.summary, awaitingReceipt: assistant.awaitingReceipt, supplements: assistant.supplements }}
                        />
                    ) : null,
                ]}

                {!assistant.pendingUserText && !assistant.pendingAttachments.length ? assistant.supplements.filter(item => item.status !== "accepted").map((item, index) => <div key={`unconfirmed:${index}`}>
                    <CanvasAssistantUserMessage text={item.text} skills={item.skills} references={messageReferences} labels={item.referenceLabels} onLocate={onLocateNodes} attachments={item.attachments} />
                    <p className="canvas-assistant-meta" role="status">{item.status === "sending" ? "正在确认补充要求是否收到…" : "未能确认收到补充要求。请查看最新回复后再决定是否发送。"}</p>
                </div>) : null}

            </div>

            <CanvasAssistantComposer
                contextUsage={live.contextUsage}
                layout="chat"
                mentionMenuLayout="composer"
                mentionSourceFilters
                mentionExcludeKinds={["skill"]}
                slashReferences={slashSkillReferences}
                onSelectSlashReference={selectSlashSkill}
                onSlashMenuOpen={loadSkills}
                slashLoading={skillsLoading}
                slashLoadError={skillsError}
                referenceSectionLabel="画布素材"
                mentionSearchPlaceholder="搜索画布素材或资产库"
                value={inputReady ? draft : ""}
                onChange={changeDraft}
                onSend={send}
                sendDisabled={!assistant.streaming && assistant.modelBlocked}
                onStop={() => void assistant.stop()}
                streaming={assistant.streaming}
                singleAction
                canSupplement={assistant.canSupplement}
                supplementBusy={assistant.supplementBusy}
                permissionMode={assistant.permissionMode}
                permissionLocked={assistant.permissionLocked}
                onPermissionChange={assistant.setPermissionMode}
                disabled={composerDisabled}
                disabledReason={composerReason}
                references={composerReferences}
                modelBusy={assistant.modelBusy}
                hasAttachments={inputReady && attachments.length > 0}
                inputBusy={!inputReady || assistant.awaitingReceipt || staleSelection || hasPendingAttachments || attachments.some(item => Boolean(attachmentRangeError(item)))}
                onFiles={addFiles}
                fileAccept={assistantAttachmentFileAccept(ASSISTANT_ATTACHMENT_FILE_TYPES)}
                combineMaterialSources
                onOpenCanvasMaterials={() => setReferencePickerSource(value => value === "canvas" ? null : "canvas")}
                onOpenReferences={() => setReferencePickerSource(value => value === "assets" ? null : "assets")}
                skillsLabel="管理技能"
                onOpenSkills={() => navigate(ROUTES.skills)}
                notice={notice}
                feedback={assistant.feedback}
                inputContent={inputReady && (selection.length || inputAttachments.length || canReplaceSelection || previousSelection || referencePickerSource) ? <div className="canvas-assistant-materials thin-scrollbar" data-canvas-wheel-scroll>
                    <CanvasAssistantInputAttachments items={inputAttachments} selection={selection} progress={uploadProgress} disabled={readOnly}
                        onChange={(id, attachment) => setInputAttachments(items => items.map(item => item.id === id && item.status === "ready" ? { ...item, attachment } : item))}
                        onRemove={removeAttachment} onRetry={upload} />
                    {!readOnly && !assistant.streaming && (previousSelection || memberIds?.length || attachedIds.length > 1) ? <div className="canvas-assistant-card-actions">
                        {memberIds?.length ? <Button type="text" size="small" onClick={() => changeSelection([...memberIds])}>改为引用组内 {memberIds.length} 个节点</Button> : null}
                        {attachedIds.length > 1 && <Tooltip title="从本条消息移除选中的画布节点，保留附件和正文里的 @ 引用">
                            <Button size="small" type="text" icon={<X size={13} aria-hidden />} onClick={() => changeSelection([])}>移除全部节点引用</Button>
                        </Tooltip>}
                        {previousSelection && <Button type="text" size="small" icon={<Undo2 size={13} aria-hidden />} onClick={() => {
                            setDraftSelection(previousSelection.ids);
                            setPreviousSelection(null);
                        }}>撤销引用更改</Button>}
                    </div> : null}
                    {canReplaceSelection && <div className="canvas-assistant-candidate">
                        <span className="canvas-assistant-meta">画布选中</span>
                        <CanvasReferenceShelf candidate items={candidates} />
                        <div className="canvas-assistant-card-actions">
                            {attachedIds.length > 0 && mergedIds.length > attachedIds.length && <Button size="small" type="text" onClick={() => changeSelection(mergedIds)}>追加</Button>}
                            <Button size="small" type="text" onClick={() => changeSelection([...selectedNodeIds])}>{attachedIds.length ? "替换" : "加入引用"}</Button>
                        </div>
                    </div>}
                    {referencePickerSource && inputReady && pickerCount > 0 ? <div className="canvas-assistant-picker" aria-label={referencePickerSource === "canvas" ? "当前画布素材" : "资产库素材"}>
                        {pickerReferences.map(reference => <button type="button" key={reference.id} disabled={readOnly} onClick={() => addReferenceAttachment(reference)}>{reference.title || reference.label}</button>)}
                    </div> : null}
                </div> : null}
            />
        </div>}
        </CanvasAssistantWindow>
    );
}
