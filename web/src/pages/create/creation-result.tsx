import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Button, Tooltip } from "antd";
import { CircleAlert, Pencil } from "lucide-react";
import { useNavigate } from "react-router";
import { CachedResourceImage } from "@/components/cached-resource-image";
import { CanvasImagePreview } from "@/components/canvas/canvas-image-preview";
import { AIMessageMarkdown } from "@/components/ai/ai-message-markdown";
import { resolveMediaUrl } from "@/services/file-storage";
import { cacheResourceObjectUrl } from "@/services/resource-blob-cache";
import { useResourceVideoPlayback } from "@/hooks/use-resource-video-playback";
import { creationCanvasHandoffPath } from "@/lib/canvas/canvas-asset-handoff";
import { canRetrieveProviderResult, formatGenerationElapsed, trackGenerationProgressChange, type GenerationProgressRecord } from "@/lib/generation-task-display";
import { generationTaskPendingDelivery } from "@/lib/generation-delivery-progress";
import { generationErrorMessage } from "@/lib/generation-error";
import { generationTaskRetryBlockReason } from "@/lib/generation-task-error";
import { generationStateView } from "@/lib/generation-state-view";
import { settingsPath } from "@/constants/routes";
import { generationTaskNeedsObservation, queryFailedGenerationProviderTask, queryGenerationTask, recoverGenerationTaskDelivery, retryGenerationTask, subscribeGenerationTasks, type GenerationTask, type GenerationTaskObservation } from "@/services/api/task-center";
import { captureUserScope, userScopeMatches } from "@/lib/user-scope-guard";
import { getResource, resourceIdFromStorageKey, type RemoteResource } from "@/services/api/resources";
import type { AssistantAttachment } from "@/services/api/agent-assistant";
import { creationElapsedStart, creationMediaRatio, creationTaskElapsed, creationTaskFailure, creationTaskMedia, creationTaskOutputDelivery, creationTaskRatio, creationTaskView, creationTaskState, type CreationMediaDeliveryState } from "./creation-media-state";
import { CreationCopyButton, CreationMessageTime } from "./creation-reply-actions";
import { CreationGenerationHeading } from "./creation-progress";
import { CreationFileActions } from "./creation-file-actions";
import { CreationTaskStatus } from "./creation-media-failure";
import { AppDialog } from "@/components/ui/product/app-modal";
import { creationChatApi } from "@/services/api/creation-chat";
import { ackAssetStoreDraft, peekAssetStoreDraft, runAssetStoreProjection, useAssetStore } from "@/stores/use-asset-store";
import { mergeCreationTask } from "./creation-media-state";

export type CreationContinue = (attachment: AssistantAttachment, intent: "edit" | "video") => void;

export function CreationMediaPending({ kind, ratio, title, detail, busy = true, quiet = false }: { kind: "image" | "video"; ratio?: string; title: string; detail?: string; busy?: boolean; /** 上方执行流程已说明进度时不在框内重复文字。 */ quiet?: boolean }) {
    return <div className="creation-media-state" data-kind={kind} style={{ "--creation-media-ratio": creationMediaRatio(ratio) } as CSSProperties} aria-busy={busy}>
        <div className="creation-media-pending" data-kind={kind} style={{ aspectRatio: creationMediaRatio(ratio) }} aria-label={kind === "image" ? "图片生成占位" : "视频生成占位"}>
            {quiet ? null : <div className="creation-media-status-overlay" role="status"><span>{title}</span>{detail ? <small>{detail}</small> : null}</div>}
        </div>
    </div>;
}

export function CreationTaskResult({ taskId, runId, submissionId, pendingTitle, startedAt, kind = "image", ratio, initialTask, onContinue, onEdit, replyText, replyCompletedAt, timeSource = "reply", showCopy = true, showTiming = true, showPendingStatus = true, quietPending = false, onTaskObserved }: { taskId: string; runId?: string; submissionId?: string; pendingTitle?: string; startedAt?: string; kind?: "image" | "video"; ratio?: string; initialTask?: GenerationTask; onContinue?: CreationContinue; onEdit?: () => void; replyText?: string; replyCompletedAt?: string; timeSource?: "reply" | "task"; showCopy?: boolean; showTiming?: boolean; showPendingStatus?: boolean; /** 由上方执行流程负责进度：进行中只留占位动效，失败或需要处理时才显示文字和按钮。 */ quietPending?: boolean; onTaskObserved?: (taskId: string, task?: GenerationTask) => void }) {
    const navigate = useNavigate();
    const [task, writeTask] = useState<GenerationTask | undefined>(initialTask);
    const activeTaskId = useRef(taskId); activeTaskId.current = taskId;
    const setTask = useCallback((incoming?: GenerationTask) => {
        if (incoming && incoming.id === activeTaskId.current) writeTask(current => mergeCreationTask(current, incoming));
    }, []);
    const [actionError, setActionError] = useState("");
    const [observation, setObservation] = useState(0), [now, setNow] = useState(Date.now);
    const progress = useRef<GenerationProgressRecord | undefined>(undefined);
    const [sync, setSync] = useState<GenerationTaskObservation>();
    const mounted = useRef(true), action = useRef(false);
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, [taskId]);
    useEffect(() => { writeTask(current => current?.id === taskId ? current : initialTask?.id === taskId ? initialTask : undefined); }, [taskId]);
    useEffect(() => { setTask(initialTask); }, [initialTask, setTask]);
    useEffect(() => { onTaskObserved?.(taskId, task); }, [onTaskObserved, task, taskId]);
    const [refreshing, setRefreshing] = useState(false);
    const removeOutput = async (outputIndex: number, assetId: string) => {
        if (!runId || !submissionId || action.current) throw new Error("当前操作尚未完成，请稍后再试。");
        const expected = captureUserScope();
        const draftVersion = peekAssetStoreDraft(expected.userScope, assetId)?.version;
        action.current = true;
        try {
            const latest = await creationChatApi.removeOutput(runId, submissionId, outputIndex, expected);
            if (!userScopeMatches(expected)) return;
            if (mounted.current) { setTask(latest); setObservation(value => value + 1); }
            if (draftVersion) ackAssetStoreDraft(expected, assetId, draftVersion);
            await runAssetStoreProjection(() => useAssetStore.getState().removeAsset(assetId, { cleanupMedia: false }));
        } finally { action.current = false; }
    };
    const refresh = async () => {
        if (action.current) return;
        action.current = true;
        const expected = captureUserScope(); setRefreshing(true); setActionError("");
        try {
            let latest = await queryGenerationTask(taskId, { expectedScope: expected });
            if (!mounted.current || activeTaskId.current !== taskId || !userScopeMatches(expected)) return;
            if (canRetrieveProviderResult(latest)) {
                const result = await queryFailedGenerationProviderTask(taskId, expected);
                if (!mounted.current || activeTaskId.current !== taskId || !userScopeMatches(expected)) return;
                latest = result.task;
                if (!result.recovered) setActionError(latest.stage === "provider_failed" ? "渠道已确认原任务未成功。" : "原任务仍在处理中，请稍后重新获取结果。");
            }
            setTask(latest);
            setSync({ taskId, state: "live", observedAt: Date.now() });
            if (generationTaskNeedsObservation(latest)) setObservation(value => value + 1);
        }
        catch { if (userScopeMatches(expected)) setActionError("暂时无法读取任务状态，已有任务仍保留，请稍后刷新。"); }
        finally { action.current = false; if (userScopeMatches(expected)) setRefreshing(false); }
    };
    const retry = async (deliveryOnly = false) => {
        if (action.current) return; action.current = true;
        const expected = captureUserScope(); setRefreshing(true); setActionError("");
        const retryTask = async () => {
            const retried = await retryGenerationTask(taskId, { expectedScope: expected });
            if (mounted.current && userScopeMatches(expected)) setTask(retried);
        };
        try {
            const latest = await queryGenerationTask(taskId, { expectedScope: expected });
            if (!mounted.current || !userScopeMatches(expected)) return;
            setTask(latest);
            if (deliveryOnly && latest.status !== "succeeded") {
                setActionError("任务状态已更新，请重新读取结果后再试。");
            } else if (latest.status === "succeeded") {
                if (latest.resultState === "FAILED_PERMANENT") {
                    setActionError("原结果暂时无法恢复保存，请重新读取结果核对状态。");
                } else if (latest.resultState !== "READY" && !generationTaskPendingDelivery(latest)) {
                    const restored = await recoverGenerationTaskDelivery(taskId, { expectedScope: expected });
                    if (mounted.current && userScopeMatches(expected)) setTask(restored);
                }
            } else if (latest.status === "cancelled" && !generationTaskRetryBlockReason(latest)) {
                await retryTask();
            } else if (latest.status === "failed" && creationTaskFailure(latest).retryable && !latest.providerCancelStatus) {
                await retryTask();
            } else if (latest.status === "failed") {
                setActionError(generationTaskRetryBlockReason(latest) || "原任务状态已更新，请重新读取状态后再操作。");
            }
            if (mounted.current && userScopeMatches(expected)) setObservation(current => current + 1);
        } catch (cause) {
            let latest: GenerationTask | undefined;
            try { latest = await queryGenerationTask(taskId, { expectedScope: expected }); } catch { /* Keep the last receipt until the same task can be read again. */ }
            if (mounted.current && userScopeMatches(expected)) {
                if (latest) {
                    setTask(latest); setSync({ taskId, state: "live", observedAt: Date.now() });
                    if (generationTaskNeedsObservation(latest)) setObservation(value => value + 1);
                    if (latest.status === "queued" || latest.status === "running" || latest.status === "succeeded" && (!deliveryOnly || latest.resultState === "READY" || generationTaskPendingDelivery(latest))) return;
                }
                setActionError(`${deliveryOnly ? "未能恢复保存，已有作品仍保留。" : "本次操作未完成，原任务仍保留。"}${generationErrorMessage(cause)}`);
            }
        }
        finally { action.current = false; if (mounted.current && userScopeMatches(expected)) setRefreshing(false); }
    };
    useEffect(() => {
        if (observation === 0) progress.current = undefined;
        if (!taskId) return;
        return subscribeGenerationTasks([taskId], value => { progress.current = trackGenerationProgressChange(progress.current, value.progress || 0, Date.now()); setTask(value); }, setSync);
    }, [taskId, observation]);
    const active = !task || task.status === "queued" || task.status === "running";
    const delivering = Boolean(task && generationTaskPendingDelivery(task));
    useEffect(() => { if ((!active && !delivering) || sync?.state === "disconnected") return; const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, [active, delivering, sync?.state]);
    const { media, text } = creationTaskMedia(task);
    const failure = task?.status === "failed" ? creationTaskFailure(task) : undefined;
    const removedOutputs = task?.outputs?.filter(output => output.removed) || [];
    const missingOutputs = task?.outputs?.filter(output => !output.removed && output.materializationErrorCode && !output.materializedAssetId) || [];
    ratio = creationTaskRatio(task, ratio);
    const view = creationTaskView(task, now, progress.current?.changedAt || now, kind === "video");
    // 重试过的任务从重试时重新计时，不再沿用第一次发送的时间。
    const requestStartedAt = creationElapsedStart(startedAt, task?.retriedAt);
    const requestEndAt = active || delivering ? now : Date.parse(task?.completedAt || task?.updatedAt || "");
    const requestDuration = Number.isFinite(requestStartedAt) && Number.isFinite(requestEndAt) ? Math.max(0, requestEndAt - requestStartedAt) : undefined;
    const duration = requestDuration === undefined ? creationTaskElapsed(task, now) : requestDuration;
    const elapsed = duration === undefined ? undefined : formatGenerationElapsed(duration);
    const hasResult = task?.status === "succeeded" || media.length > 0 || Boolean(task?.outputs?.some(output => output.providerArtifactRef || output.resourceId || output.materializedAssetId));
    // A partial delivery can have usable media alongside a failed output. Keep the
    // media visible and show the delivery hint instead of labeling the whole result
    // as an error. FAILED_* also covers generation failure without a result.
    const deliveryNeedsAttention = hasResult && task?.resultState !== "READY" && !delivering && (missingOutputs.length > 0 || task?.resultState === "FAILED_RETRYABLE" || task?.resultState === "FAILED_PERMANENT" || task?.stage === "delivery_paused" || task?.stage === "delivery_timed_out");
    const canRecoverDelivery = task?.status === "succeeded" && task.resultState !== "FAILED_PERMANENT";
    const uncertain = task?.stage !== "provider_failed" && Boolean(task?.stage === "submission_unknown" || failure?.uncertain);
    let stateView = task ? creationTaskState(task, now, progress.current?.changedAt || now, kind, sync?.state === "disconnected") : null;
    if (stateView?.group === "running" && media.length > 0 && kind === "image" && delivering) stateView = generationStateView("saving", { title: "正在存入素材库", description: "作品已返回，正在完成保存", bar: "indeterminate" });
    if (deliveryNeedsAttention && (!stateView || stateView.group === "running")) stateView = generationStateView("not_saved", { title: "作品没存进素材库", description: "已有作品保留，继续保存不会重新生成", action: canRecoverDelivery ? "save" : "details" });
    if (task?.status === "succeeded" && !media.length && !text && !removedOutputs.length && !delivering && !stateView) stateView = generationStateView("no_result", { title: "没有返回可用结果", description: "任务已结束", action: "reread" });
    useEffect(() => {
        if (!uncertain) return;
        let stopped = false, pending = false;
        const expected = captureUserScope();
        const confirm = async () => {
            if (pending || action.current) return;
            pending = true;
            try {
                let latest = await queryGenerationTask(taskId, { expectedScope: expected });
                if (stopped || !userScopeMatches(expected)) return;
                if (canRetrieveProviderResult(latest) && !action.current) {
                    action.current = true;
                    setRefreshing(true);
                    try {
                        const result = await queryFailedGenerationProviderTask(taskId, expected);
                        latest = result.task;
                        if (!stopped && userScopeMatches(expected)) setActionError("");
                    } finally {
                        action.current = false;
                        if (!stopped && userScopeMatches(expected)) setRefreshing(false);
                    }
                }
                if (stopped || !userScopeMatches(expected)) return;
                setTask(latest);
            } catch { /* An unreadable receipt never authorizes another generation. */ }
            finally { pending = false; }
        };
        void confirm();
        const timer = window.setInterval(() => void confirm(), 5000);
        return () => { stopped = true; window.clearInterval(timer); };
    }, [taskId, uncertain]);
    const effectiveShowTiming = showTiming;
    const completedAt = !effectiveShowTiming ? undefined : timeSource === "task"
        ? active || delivering ? undefined : task?.completedAt || task?.updatedAt
        : showCopy ? replyCompletedAt : undefined;
    const completedLabel = timeSource === "task" ? "生成结束时间" : "回复结束时间";
    const taskStatus = task && stateView && ((showPendingStatus && !quietPending) || stateView.group !== "running") ? <CreationTaskStatus task={task} view={stateView} busy={refreshing} error={actionError} onRetry={() => void retry()} onRefresh={() => void refresh()} onDelivery={canRecoverDelivery ? () => void retry(true) : undefined} onEdit={onEdit} onCheckChannel={() => navigate(settingsPath("channels", { taskId }))} compactMedia kind={kind} ratio={ratio} /> : null;
    const hasPendingCard = Boolean((active || delivering || stateView) && !media.length && !text);
    const overallStatus = stateView?.group === "failed" ? "failed" : stateView?.group === "attention" ? "attention" : stateView?.group === "cancelled" ? "cancelled" : active || delivering ? "running" : undefined;
    return <div className="creation-chat-result" data-task-id={taskId}>
        {showTiming ? <CreationGenerationHeading status={active || delivering ? "running" : overallStatus} elapsed={elapsed} /> : null}
        {hasPendingCard ? taskStatus || <CreationMediaPending kind={kind} ratio={ratio} title={!task && !taskId && pendingTitle ? pendingTitle : stateView?.title || view.title} detail={view.detail} busy={active || delivering} quiet={quietPending} /> : null}
        {actionError && !stateView ? <p className="creation-chat-error" role="alert">{actionError}</p> : null}
        {text ? <AIMessageMarkdown>{text}</AIMessageMarkdown> : null}
        <div className="creation-media-grid" data-count={media.length + removedOutputs.length}>{[...media.map(item => ({ outputIndex: item.outputIndex, item })), ...removedOutputs.map(output => ({ outputIndex: output.outputIndex, item: undefined }))].sort((left, right) => left.outputIndex - right.outputIndex).map(({ outputIndex, item }) => {
            if (!item) return <div key={`${taskId}:${outputIndex}`} className="creation-result-notice" role="status" data-output-index={outputIndex}>第 {outputIndex + 1} 项作品已移除</div>;
            const deliveryState = sync?.state !== "disconnected" ? creationTaskOutputDelivery(task, outputIndex) : undefined;
            return <CreationMediaResult key={`${taskId}:${outputIndex}`} projectId={task?.projectId} storageKey={item.storageKey} url={item.url} kind={item.kind} ratio={ratio} assetId={item.assetId} deliveryState={deliveryState} onContinue={onContinue} onRemove={task?.status === "succeeded" && runId && submissionId && item.assetId ? () => removeOutput(outputIndex, item.assetId!) : undefined} />;
        })}</div>
        {media.length > 0 && stateView && stateView.group !== "running" ? taskStatus : null}
        {!active && !delivering && (effectiveShowTiming && completedAt || showCopy && replyText?.trim()) ? <div className="creation-chat-result-actions">{showCopy && replyText?.trim() ? <CreationCopyButton text={replyText} /> : null}<CreationMessageTime timestamp={completedAt} label={completedLabel} /></div> : null}
    </div>;
}

export function CreationMediaResult({ projectId, storageKey, url, kind, assetId, deliveryState, ratio, onContinue, onRemove, more, completedAt, completedLabel }: { projectId?: string; storageKey?: string; url?: string; kind: "image" | "video"; assetId?: string; deliveryState?: CreationMediaDeliveryState; ratio?: string; onContinue?: CreationContinue; onRemove?: () => Promise<void>; more?: ReactNode; completedAt?: string; completedLabel?: string }) {
    const navigate = useNavigate();
    const [resolved, setResolved] = useState(""), [preview, setPreview] = useState(false), [error, setError] = useState(""), [retry, setRetry] = useState(0);
    const [durationMs, setDurationMs] = useState<number>();
    const [decodedSource, setDecodedSource] = useState("");
    const sourceIdentity = JSON.stringify([storageKey, url, retry]);
    const mediaReady = decodedSource === sourceIdentity;
    // 最近一张已解码的图片：入库后地址变化时先继续显示它，新图解码完成再替换，不出现空白。
    const [shown, setShown] = useState<{ identity: string; storageKey?: string; src: string; ratio: string }>();
    const [resource, setResource] = useState<RemoteResource>();
    const [metadataError, setMetadataError] = useState(false);
    const [metadataRetry, setMetadataRetry] = useState(0);
    const [confirmRemoval, setConfirmRemoval] = useState(false), [removing, setRemoving] = useState(false), [removalError, setRemovalError] = useState("");
    const removalAlive = useRef(true);
    useEffect(() => { removalAlive.current = true; return () => { removalAlive.current = false; }; }, []);
    const remove = async () => {
        if (!onRemove || removing) return;
        setRemoving(true); setRemovalError("");
        try { await onRemove(); if (removalAlive.current) setConfirmRemoval(false); }
        catch (cause) { if (removalAlive.current) setRemovalError(generationErrorMessage(cause)); }
        finally { if (removalAlive.current) setRemoving(false); }
    };
    const video = useResourceVideoPlayback(storageKey || "", url || "", kind === "video");
    useEffect(() => {
        let active = true; const expected = captureUserScope(); setResource(undefined); setMetadataError(false);
        const resourceId = resourceIdFromStorageKey(storageKey);
        if (resourceId) void getResource(resourceId, { expectedScope: expected, ...(metadataRetry ? { params: { metadata: "ensure" } } : {}) }).then(value => { if (active && userScopeMatches(expected)) setResource(value); }).catch(() => { if (active && userScopeMatches(expected)) setMetadataError(true); });
        return () => { active = false; };
    }, [storageKey, metadataRetry]);
    useEffect(() => {
        let active = true; const expected = captureUserScope(); setResolved(""); setError(""); setDurationMs(undefined); setPreview(false);
        const resourceId = resourceIdFromStorageKey(storageKey);
        const resolvedMedia = retry > 0 && resourceId && storageKey ? cacheResourceObjectUrl(storageKey, true, true) : resolveMediaUrl(storageKey, url);
        void resolvedMedia.then(value => { if (!active || !userScopeMatches(expected)) return; if (value) setResolved(value); else setError("预览暂不可用，请重新加载"); }).catch(() => { if (active && userScopeMatches(expected)) setError("媒体加载失败，请重新加载"); });
        return () => { active = false; };
    }, [storageKey, url, retry]);
    const handoff = assetId ? creationCanvasHandoffPath([assetId]) : undefined;
    const resourceId = resourceIdFromStorageKey(storageKey);
    const continueWith = (intent: "edit" | "video") => { if (resourceId && resource && assetId && onContinue) onContinue({ resourceId, assetId, kind, name: kind === "image" ? "生成图片" : "生成视频", mimeType: resource.mimeType, bytes: resource.size, purpose: "analysis", durationMs: resource.durationMs || durationMs }, intent); };
    // 存入素材库是后台工作：预览加载中只显示占位动效，不展示下载进度；下载等操作由按钮的可用状态说明。
    const loading = <div className="creation-media-pending creation-media-preview-pending" data-kind={kind} aria-label="正在加载预览" />;
    const mediaError = error || video.error;
    const reload = () => { setRetry(value => value + 1); if (kind === "video") video.retry(); };
    const continueHint = !assetId ? "素材入库后可继续创作" : metadataError ? "请先重新读取素材信息" : !resource ? "正在读取素材信息" : "";
    const stale = kind === "image" && !mediaError && !mediaReady ? shown : undefined;
    const mediaRatio = kind === "image" && !mediaError && shown && (mediaReady || stale) ? shown.ratio : creationMediaRatio(ratio);
    const settle = (image: HTMLImageElement) => {
        const naturalRatio = image.naturalWidth > 0 && image.naturalHeight > 0 ? `${image.naturalWidth} / ${image.naturalHeight}` : creationMediaRatio(ratio);
        const next = { identity: sourceIdentity, storageKey, src: resolved, ratio: naturalRatio };
        const done = () => { setDecodedSource(next.identity); setShown(next); };
        void image.decode().then(done).catch(() => { if (image.naturalWidth) done(); });
    };
    // 旧图和新图按来源身份作 key 放在同一列表：旧图从“当前”变成“过渡”时不重新挂载。
    const layers = kind !== "image" || mediaError ? [] : [
        ...(stale ? [{ ...stale, current: false }] : []),
        ...(resolved ? [{ identity: sourceIdentity, storageKey, src: resolved, current: true }] : []),
    ];
    return <div className="creation-chat-media" data-kind={kind} style={{ "--creation-media-ratio": mediaRatio } as CSSProperties}>
        <div className={`creation-media-frame${mediaReady || stale ? " is-ready" : " is-loading"}`} style={{ aspectRatio: mediaRatio }}>
            {!mediaError && !mediaReady && !stale ? loading : null}
            {mediaError ? <div className="creation-media-load-error" role="alert"><CircleAlert size={22} aria-hidden /><span>{mediaError}</span><Button size="small" onClick={reload}>重新加载预览</Button></div>
                : kind === "image" ? layers.map(layer => <button key={layer.identity} type="button" aria-label="预览生成图片" className={layer.current && stale ? "is-staged" : undefined} disabled={layer.current && !mediaReady} onClick={() => setPreview(true)}><CachedResourceImage storageKey={layer.storageKey} src={layer.src} alt="生成结果" loading="eager" loadingFallback={null} fallback={<span>图片预览不可用</span>} onLoad={layer.current ? event => settle(event.currentTarget) : undefined} onError={layer.current ? () => setError("图片加载失败，请重新加载") : undefined} /></button>)
                : !resolved || video.loading ? null : <video src={video.url} aria-label="生成视频预览" controls playsInline preload="auto" onLoadedData={() => setDecodedSource(sourceIdentity)} onLoadedMetadata={event => { if (Number.isFinite(event.currentTarget.duration)) setDurationMs(Math.round(event.currentTarget.duration * 1000)); }} onError={() => { if (!video.requestCompatible()) video.fail(); }} />}
        </div>
        <CreationFileActions onAddToCanvas={ids => { const path = creationCanvasHandoffPath(ids); if (path) navigate(path); }} resourceId={resourceId} resource={resource} assetId={assetId} projectId={projectId} kind={kind} browserUrl={resolved || url} more={<>
            {onContinue && resourceId && kind === "image" ? <Tooltip title={continueHint || undefined}><span><Button type="text" className="creation-artifact-menu-item" disabled={!resource || !assetId} onClick={() => continueWith("video")}>生成视频</Button></span></Tooltip> : null}
            <Tooltip title={handoff ? undefined : "素材入库后可添加到画布"}><span><Button type="text" className="creation-artifact-menu-item" disabled={!handoff} onClick={() => { if (handoff) navigate(handoff); }}>添加到画布</Button></span></Tooltip>
            {onRemove ? <Button type="text" danger className="creation-artifact-menu-item" onClick={() => { setRemovalError(""); setConfirmRemoval(true); }}>移除此项</Button> : null}{more}
        </>} metadata={<CreationMessageTime timestamp={completedAt} label={completedLabel} />}>
            {onContinue && resourceId ? <Tooltip title={continueHint || "继续修改"}><span><Button type="text" shape="circle" className="creation-artifact-command" aria-label="继续修改" disabled={!resource || !assetId} icon={<Pencil size={16} aria-hidden />} onClick={() => continueWith("edit")} /></span></Tooltip> : null}
        </CreationFileActions>
        {metadataError ? <p className="creation-chat-hint" role="status">暂时无法读取素材信息，已有作品保留。<Button size="small" onClick={() => setMetadataRetry(value => value + 1)}>重新读取素材</Button></p> : null}
        <AppDialog open={confirmRemoval} title="移除此项作品？" size="compact" busy={removing} onClose={() => setConfirmRemoval(false)} footer={<><Button disabled={removing} onClick={() => setConfirmRemoval(false)}>取消</Button><Button type="primary" danger loading={removing} onClick={() => void remove()}>移除此项</Button></>}>
            <p>从本次创作和素材库中移除此项。原任务与资源文件保留；已被作品、画布或其他任务引用的作品需要先解除引用。</p>
            {removalError ? <p className="creation-chat-error" role="alert">{removalError}</p> : null}
        </AppDialog>
        {preview && (stale?.src || resolved) ? <CanvasImagePreview src={stale?.src || resolved} alt="生成结果" onClose={() => setPreview(false)} /> : null}
    </div>;
}
