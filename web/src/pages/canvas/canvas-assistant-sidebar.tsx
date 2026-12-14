import { createClientId } from "@/lib/client-id";
import { creativeCopy } from "@/constants/creative-copy";
import { Button, Dropdown, Tooltip } from "antd";
import { History, MessageSquarePlus, X, ArrowUpRight } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useNavigate } from "react-router";

import { CanvasAssistantMark } from "./canvas-assistant-launcher";
import { CanvasAssistantWindow } from "./canvas-assistant-window";
import { assetLibraryQueryKey, assetPickerQueryKey } from "@/components/assets/asset-view-session";
import { appQueryClient } from "@/lib/query-client";
import { buildAssetMentionReferences, canvasSkillMentionToken, referencedAssetIdsInPrompt, type CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import type { AssistantGenerationProposal, AssistantSkillSelection, AssistantTurn, CreationQuestionAnswer } from "@/services/api/agent-assistant";
import { listAvailableSkills, type Skill } from "@/services/api/skills";
import { buildSkillMentionReferences } from "@/services/skill-runtime";
import { captureUserScope, userScopeMatches } from "@/lib/user-scope-guard";
import { getActiveUserScope, getActiveUserScopeEpoch, subscribeUserScope } from "@/lib/user-scope";
import { attachmentFromCanvasReference, attachmentRangeError, readAssistantInputDraft, saveAssistantInputDraft, uploadAssistantAttachment } from "@/services/assistant-attachments";
import { usePersonalAssetLibrary } from "@/hooks/use-personal-asset-library";
import { useAssetStore } from "@/stores/use-asset-store";
import { CanvasAssistantInputAttachments, type CanvasAssistantInputAttachment } from "./canvas-assistant-attachments";
import { ASSISTANT_CONTINUE_PROMPT } from "./canvas-assistant-copy";
import { CanvasAssistantComposer } from "./canvas-assistant-composer";
import { AssistantStatusBanner } from "@/components/assistant/assistant-status-banner";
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

export function CanvasAssistantSidebar(props: Props) {
    const navigate = useNavigate();
    const { assistant, dockable, readOnly, selectedNodeIds, references, onLocateNodes, onRunProposal, onOpenModelSettings } = props;
    const [draft, setDraft] = useState("");
    const [inputAttachments, setInputAttachments] = useState<CanvasAssistantInputAttachment[]>([]);
    const [selectedSkills, setSelectedSkills] = useState<AssistantSkillSelection[]>([]);
    const [uploadProgress, setUploadProgress] = useState(() => new Map<string, number>());
    const activeUploads = useRef(new Map<string, AbortController>()).current;
    const attachments = useMemo(() => inputAttachments.flatMap(item => item.status === "ready" ? [item.attachment] : []), [inputAttachments]);
    const hasPendingAttachments = inputAttachments.length !== attachments.length;
    const attachmentCount = useRef(0);
    attachmentCount.current = inputAttachments.length;
    const [inputError, setInputError] = useState("");
    const [draftLoaded, setDraftLoaded] = useState(false);
    const [draftReadAttempt, setDraftReadAttempt] = useState(0);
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
    const [selectionAttached, setSelectionAttached] = useState(true);
    const personalAssets = usePersonalAssetLibrary();
    const assetsHydrated = useAssetStore(state => state.hydrated);
    const logRef = useRef<HTMLDivElement | null>(null);
    const followLatestRef = useRef(true);
    const mediaReferences = references.filter(item => ["image", "video", "audio"].includes(item.kind));
    const assetMediaReferences = useMemo(() => buildAssetMentionReferences(personalAssets).filter(item => ["image", "video", "audio"].includes(item.kind)), [personalAssets]);

    useEffect(() => {
        const generation = ++inputGeneration.current, expected = captureUserScope(); inputScope.current = expected;
        setDraftLoaded(false); setLoadedDraftIdentity(null); setDraft(""); setInputAttachments([]); setSelectedSkills([]); setUploadProgress(new Map()); setInputError(""); setAvailableSkills([]); setReferencePickerSource(null);
        void readAssistantInputDraft(assistant.canvasId, expected).then(saved => {
            if (generation !== inputGeneration.current || !userScopeMatches(expected)) return;
            if (saved) {
                const text = saved.text || "", skills = saved.skills || [];
                const tokens = skills.map(skill => canvasSkillMentionToken(skill.skillId)).filter(token => !text.includes(token));
                setDraft([...tokens, text].join(" "));
                setInputAttachments((saved.attachments || []).map(attachment => ({ id: createClientId(), status: "ready", attachment }))); setSelectedSkills(skills);
            }
            setDraftLoaded(true);
            setLoadedDraftIdentity(draftIdentity);
        }).catch(() => { if (generation === inputGeneration.current) { setInputError("暂时无法读取未发送的素材，请重新添加。"); setDraftLoaded(true); } });
        return () => {
            inputGeneration.current++;
            activeUploads.forEach(controller => controller.abort());
            activeUploads.clear();
        };
    }, [activeUploads, assistant.canvasId, accountEpoch, draftIdentity, draftReadAttempt]);

    useEffect(() => {
        if (!draftLoaded || loadedDraftIdentity !== draftIdentity) return;
        const generation = inputGeneration.current;
        const version = ++draftWriteVersion.current;
        void saveAssistantInputDraft(assistant.canvasId, { text: draft, attachments, skills: selectedSkills }, inputScope.current)
            .catch(() => { if (generation === inputGeneration.current && version === draftWriteVersion.current) setInputError("未发送内容暂时无法保存，请保持窗口打开。"); });
    }, [assistant.canvasId, attachments, draft, draftIdentity, draftLoaded, loadedDraftIdentity, selectedSkills]);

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
        if (attachmentCount.current + files.length > 8) { setInputError("一次最多添加 8 份参考素材"); return; }
        setInputError("");
        attachmentCount.current += files.length;
        const entries = files.map(file => ({ id: createClientId(), file, status: "uploading" as const }));
        setInputAttachments(items => [...items, ...entries]);
        entries.forEach(item => void upload(item.id, item.file));
    }, [draftIdentity, draftLoaded, loadedDraftIdentity, readOnly, upload]);

    const removeAttachment = (id: string) => {
        activeUploads.get(id)?.abort();
        attachmentCount.current--;
        setInputAttachments(items => items.filter(item => item.id !== id));
    };

    const addReferenceAttachment = (reference: CanvasResourceReference) => {
        try {
            if (attachmentCount.current >= 8) throw new Error("一次最多添加 8 份参考素材");
            const attachment = attachmentFromCanvasReference(reference);
            attachmentCount.current++;
            const id = createClientId();
            setInputAttachments(items => [...items, { id, status: "ready", attachment }]);
            setReferencePickerSource(null);
        } catch (error) {
            setInputError(getErrorMessage(error, "无法添加素材"));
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

    // 新的一条选择又可以被带上：用户移除只对当前这条消息生效。
    useEffect(() => {
        setSelectionAttached(true);
    }, [selectedNodeIds.join(",")]);

    // 流式内容按帧单独订阅：只重渲染面板，画布页保持不动。
    const live = useCanvasAssistantStream(assistant);
    const turnCount = assistant.turns.length;
    useLayoutEffect(() => {
        const node = logRef.current;
        if (node && followLatestRef.current) node.scrollTop = node.scrollHeight;
    }, [turnCount, live.version, live.streamed, assistant.pendingUserText, live.lifecycleNotice, props.proposalFeedback]);

    const notice = assistant.notice;
    // 连接故障期间对话读取多半因同一原因失败：只留输入卡片顶部的状态提示，历史在连接恢复后自动重读。
    const hostDown = assistant.status?.reason === "host_unreachable" || assistant.status?.reason === "host_start_failed";
    const historyError = notice && hostDown ? null : assistant.historyError;
    // 发送失败与状态提示同一句时先不重复；连接恢复后仍保留这张卡片，用于重试原消息。
    const sendError = notice && assistant.error === notice.text ? null : assistant.error;
    const inputReady = draftLoaded && loadedDraftIdentity === draftIdentity;
    const composerDisabled = readOnly || !inputReady;
    const composerReason = readOnly ? `这个画布是只读的，不能让${creativeCopy.assistantName}改动。` : !draftLoaded ? "正在读取未发送内容…" : loadedDraftIdentity !== draftIdentity ? "未能读取草稿，请重新读取后继续。" : undefined;
    const attachedIds = selectionAttached ? selectedNodeIds : [];

    const send = useCallback(() => {
        const text = draft;
        if (!assistant.streaming && assistant.modelBlocked) return;
        if ((!text.trim() && !attachments.length) || readOnly || !draftLoaded || loadedDraftIdentity !== draftIdentity || !userScopeMatches(inputScope.current) || hasPendingAttachments || attachments.some(item => attachmentRangeError(item)) || assistant.awaitingReceipt || assistant.sessionBusy || assistant.supplementBusy || (assistant.streaming && !assistant.canSupplement)) return;
        followLatestRef.current = true;
        setDraft("");
        setInputAttachments([]); setSelectedSkills([]);
        // @ 引用到的素材库素材由界面按用户原文推导后交给后端校验归属：
        // 模型不能自己声明要读哪些素材。
        const assetReferences = [...new Set([...referencedAssetIdsInPrompt(text), ...attachments.flatMap(item => item.assetId ? [item.assetId] : [])])]
            .map((id) => ({ kind: "asset" as const, id }));
        void assistant.send(text, assistant.streaming ? [] : attachedIds, assetReferences, { attachments, skills: selectedSkills });
    }, [assistant, attachedIds, attachments, draft, draftIdentity, draftLoaded, hasPendingAttachments, loadedDraftIdentity, readOnly, selectedSkills]);

    // 轮次视图做了 memo，回调保持引用稳定，流式期间历史轮次不重渲染。
    const { undoTurn, send: sendAssistant } = assistant;
    const handleUndo = useCallback((turnId: string) => { void undoTurn(turnId); }, [undoTurn]);
    const handleAnswer = useCallback(async (answer: CreationQuestionAnswer, clientRequestId: string) => { await sendAssistant(answer.text, [], [], { questionAnswer: answer, clientRequestId }); }, [sendAssistant]);
    const handleAnswerGroup = useCallback(async (answers: CreationQuestionAnswer[], message: string, clientRequestId: string) => { await sendAssistant(message, [], [], { questionAnswers: answers, clientRequestId }); }, [sendAssistant]);
    const continueDraft = useCallback(() => changeDraft(ASSISTANT_CONTINUE_PROMPT), [changeDraft]);
    const pendingVisible = Boolean(assistant.pendingUserText || assistant.pendingAttachments.length);
    const liveTurn: AssistantTurn | null = pendingVisible ? {
        turnId: assistant.pendingKey || "pending", userText: assistant.pendingUserText || "", selectedNodeIds: assistant.pendingSelectedNodeIds,
        attachments: assistant.pendingAttachments, skills: assistant.pendingSkills, reply: live.streamed, contentParts: live.contentParts,
        toolCalls: [], change: null, proposals: [], error: null, cancelled: false, createdAt: assistant.pendingStartedAt || "",
    } : null;

    const sessionItems = assistant.sessions.length
        ? assistant.sessions.map((session) => ({
              key: session.sessionId,
              label: session.title || "还没有内容的对话",
              onClick: () => void assistant.activateSession(session.sessionId),
          }))
        : [{ key: "empty", label: "还没有别的对话", disabled: true }];

    return (
        <CanvasAssistantWindow open={assistant.open} dockable={dockable} width={assistant.width} onWidthChange={assistant.setWidth} onClose={() => assistant.setOpen(false)}>
        {(windowControls, onHeaderPointerDown) => <div className="canvas-assistant-panel" data-canvas-no-zoom>
            <header className="canvas-assistant-header" onPointerDown={onHeaderPointerDown}>
                <div className="canvas-assistant-heading">
                    <h2>{assistant.sessions.find(session => session.sessionId === assistant.sessionId)?.title || "新对话"}</h2>
                </div>
                {windowControls}
                <Tooltip title="新对话">
                    <Button type="text" size="small" aria-label="新对话" disabled={assistant.streaming || assistant.sessionBusy} icon={<MessageSquarePlus className="size-4" />} onClick={() => void assistant.startNewSession()} />
                </Tooltip>
                <Dropdown trigger={["click"]} placement="bottomRight" menu={{ items: sessionItems, selectedKeys: assistant.sessionId ? [assistant.sessionId] : [] }}>
                    <Button type="text" size="small" aria-label="历史对话" disabled={assistant.streaming || assistant.sessionBusy} icon={<History className="size-4" />} />
                </Dropdown>
                <Tooltip title={`关闭${creativeCopy.canvasName}`}>
                    <Button type="text" size="small" aria-label={`关闭${creativeCopy.canvasName}`} icon={<X className="size-4" />} onClick={() => assistant.setOpen(false)} />
                </Tooltip>
            </header>

            <div ref={logRef} className="canvas-assistant-log" onScroll={() => { const node = logRef.current; if (node) followLatestRef.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48; }}>
                {historyError ? <div className="canvas-assistant-notice" role="status"><span>{historyError}</span><Button size="small" onClick={() => void assistant.reloadHistory()}>重新读取</Button></div> : !assistant.historyLoaded && assistant.status?.reason !== "model_not_configured" ? <p className="canvas-assistant-meta" role="status">正在读取对话…</p> : null}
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
                            turns={assistant.turns}
                            handledProposals={assistant.handledProposals}
                            sessionId={assistant.sessionId}
                            canvasId={assistant.canvasId}
                            onLocate={onLocateNodes}
                            onLocateRow={props.onLocateRow}
                            onUndo={handleUndo}
                            onRunProposal={onRunProposal}
                            onDismissProposal={assistant.markProposalDismissed}
                            live={{ running: assistant.streaming, startedAt: assistant.pendingStartedAt, notice: live.lifecycleNotice, awaitingReceipt: assistant.awaitingReceipt, supplements: assistant.supplements }}
                        />
                    ) : null,
                ]}

                {!assistant.pendingUserText && !assistant.pendingAttachments.length ? assistant.supplements.filter(item => item.status !== "accepted").map((item, index) => <div key={`unconfirmed:${index}`}>
                    <CanvasAssistantUserMessage text={item.text} skills={item.skills} selectedCount={0} attachments={item.attachments} />
                    <p className="canvas-assistant-meta" role="status">{item.status === "sending" ? "正在确认补充要求是否收到…" : "未能确认收到补充要求。请查看最新回复后再决定是否发送。"}</p>
                </div>) : null}

                {sendError ? (
                    <div className="canvas-assistant-card">
                        <span>{sendError}</span>
                        <div className="canvas-assistant-card-actions">
                            {assistant.canRetry ? <Button size="small" disabled={assistant.modelBlocked} onClick={assistant.retryLast}>重试</Button> : null}
                            {!assistant.canRetry && !assistant.historyError ? <Button size="small" onClick={() => void assistant.reloadHistory()}>重新读取</Button> : null}
                            <Button size="small" type="text" onClick={assistant.dismissError}>知道了</Button>
                        </div>
                    </div>
                ) : null}
            </div>

            <CanvasAssistantComposer
                contextUsage={assistant.contextUsage}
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
                selectedCount={selectedNodeIds.length}
                selectionAttached={selectionAttached}
                onDetachSelection={() => setSelectionAttached(false)}
                modelBusy={assistant.modelBusy}
                hasAttachments={inputReady && attachments.length > 0}
                inputBusy={!inputReady || assistant.awaitingReceipt || hasPendingAttachments || attachments.some(item => Boolean(attachmentRangeError(item)))}
                onFiles={addFiles}
                combineMaterialSources
                onOpenCanvasMaterials={() => setReferencePickerSource(value => value === "canvas" ? null : "canvas")}
                onOpenReferences={() => setReferencePickerSource(value => value === "assets" ? null : "assets")}
                skillsLabel="管理技能"
                onOpenSkills={() => navigate(ROUTES.skills)}
                headerContent={notice ? <AssistantStatusBanner notice={notice} busy={assistant.statusBusy}
                    onAction={notice.action === "model-settings" ? onOpenModelSettings : notice.action === "retry" ? () => void assistant.restartHost() : undefined} /> : undefined}
                inputContent={<>
                    {inputReady ? <CanvasAssistantInputAttachments items={inputAttachments} progress={uploadProgress} disabled={readOnly}
                        onChange={(id, attachment) => setInputAttachments(items => items.map(item => item.id === id && item.status === "ready" ? { ...item, attachment } : item))}
                        onRemove={removeAttachment} onRetry={upload} /> : null}
                    {inputError ? <p className="canvas-assistant-meta" role="status">{inputError}</p> : null}
                    {draftLoaded && loadedDraftIdentity !== draftIdentity ? <Button size="small" onClick={() => setDraftReadAttempt(value => value + 1)}>重新读取草稿</Button> : null}
                    {referencePickerSource && inputReady ? (() => {
                        const isCanvas = referencePickerSource === "canvas";
                        const pickerReferences = isCanvas ? mediaReferences : assetMediaReferences;
                        const pickerLabel = isCanvas ? "当前画布素材" : "资产库素材";
                        return <div className="canvas-assistant-picker" aria-label={pickerLabel}>
                            {pickerReferences.length ? pickerReferences.map(reference => <button type="button" key={reference.id} disabled={readOnly} onClick={() => addReferenceAttachment(reference)}>{reference.title || reference.label}</button>) : <span className="canvas-assistant-meta">{isCanvas ? "当前画布暂无可用素材" : !assetsHydrated ? "正在读取资产库…" : "资产库暂无可用素材"}</span>}
                        </div>;
                    })() : null}
                </>}
            />
        </div>}
        </CanvasAssistantWindow>
    );
}
