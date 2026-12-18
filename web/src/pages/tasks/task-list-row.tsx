import { Button } from "antd";
import { IconButton } from "@/components/ui/base/buttons";
import { Tooltip } from "@/components/ui/base/tooltip";
import { Eye, FileText, FolderKanban, Image as ImageIcon, Play, RotateCcw, Video } from "lucide-react";
import { useState } from "react";

import { MediaPreview } from "@/components/media-preview";
import { formatTaskKind, generationTaskNeedsDeliveryRecovery, generationTaskShowsProgress, generationTaskStageLabel, generationTaskStatusLabel } from "@/lib/generation-task-display";
import type { GenerationTask } from "@/services/api/task-center";
import type { AiConfig } from "@/stores/use-config-store";
import { isTaskActive, isTaskAttention, isTaskFailed, taskAttentionReason, taskRetryBlocked } from "@/lib/generation-task-state";
import { formatModelName, getTaskCanvasContext, statusDotClassName, TaskDate } from "./task-shared";
import { TaskVideoThumbnail } from "./task-video-thumbnail";

export function TaskListRow({
    task,
    canvasById,
    projectNameById,
    effectiveConfig,
    actingId,
    onOpen,
    onRetry,
    onRecoverDelivery,
    onPreview,
}: {
    task: GenerationTask;
    canvasById: Map<string, { title: string; projectId?: string }>;
    projectNameById: Map<string, string>;
    effectiveConfig: AiConfig;
    actingId: string;
    onOpen: () => void;
    onRetry: () => void;
    onRecoverDelivery: () => void;
    onPreview: () => void;
}) {
    const context = getTaskCanvasContext(task, canvasById, projectNameById);
    const isActive = isTaskActive(task);
    const isFailed = isTaskFailed(task);
    const needsDeliveryRecovery = generationTaskNeedsDeliveryRecovery(task);
    const isAttention = isTaskAttention(task);
    const retryDisabled = taskRetryBlocked(task);
    const progress = typeof task.progress === "number" && Number.isFinite(task.progress) && task.progress >= 0 && task.progress <= 100 ? task.progress : null;
    const showProgress = isActive && progress !== null && generationTaskShowsProgress(task);
    const title = task.prompt?.trim().replace(/^#{1,6}\s+/, "");
    const status = generationTaskStatusLabel(task);
    const stage = generationTaskStageLabel(task);
    const showStage = isActive && stage !== status;
    return (
        <article className={`product-collection-card task-record-row group${isAttention ? " is-attention" : ""}`}>
            <TaskPreviewThumbnail task={task} onOpen={onPreview} />
            <div className="task-record-main">
                <div className="task-record-heading">
                    <span className="task-record-status">
                        <i className={isAttention ? "task-record-dot is-failed" : isActive ? statusDotClassName(task.status === "queued" || task.state === "queued" ? "queued" : "running") : statusDotClassName(task.status)} />
                        {status}
                    </span>
                    <button type="button" className="task-record-title" title={task.prompt} onClick={onOpen}>
                        {title || "未命名任务"}
                    </button>
                </div>
                <div className="task-record-meta">
                    <span>{formatTaskKind(task)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatModelName(effectiveConfig, task)}</span>
                    <span className="task-record-meta-canvas">
                        <FolderKanban className="size-3" />
                        {context.canvasName}
                        {context.projectName ? ` · ${context.projectName}` : ""}
                    </span>
                </div>
                {showStage || showProgress ? (
                    <div className="task-record-progress" role="status" aria-live="polite">
                        {showStage ? <span>{stage}</span> : null}
                        {showProgress ? <>
                            <span>{progress}%</span>
                            <i role="progressbar" aria-label="生成进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress ?? undefined}>
                                <b style={{ width: `${progress}%` }} />
                            </i>
                        </> : null}
                    </div>
                ) : null}
                {isAttention ? (
                    <p className="task-record-error" title={needsDeliveryRecovery || task.resultState === "FAILED_PERMANENT" ? generationTaskStageLabel(task) : taskAttentionReason(task)}>
                        {needsDeliveryRecovery || task.resultState === "FAILED_PERMANENT" ? generationTaskStageLabel(task) : taskAttentionReason(task)}
                    </p>
                ) : null}
            </div>
            <div className="task-record-date">
                <TaskDate value={task.createdAt} />
            </div>
            <div className="task-record-actions">
                {needsDeliveryRecovery ? (
                    <Tooltip title="重新保存作品">
                        <Button
                            type="text"
                            size="small"
                            icon={<RotateCcw className="size-3.5" />}
                            aria-label="重新保存作品"
                            loading={actingId === task.id}
                            onClick={onRecoverDelivery}
                        />
                    </Tooltip>
                ) : null}
                <Tooltip title="查看详情">
                    <IconButton size="sm" variant="ghost" icon={Eye} aria-label="查看详情" onClick={onOpen} />
                </Tooltip>
                {isFailed ? (
                    <Tooltip title={retryDisabled ? "请先查看原因，不要立即重新提交" : "重试任务"}>
                        <Button
                            type="text"
                            size="small"
                            icon={<RotateCcw className="size-3.5" />}
                            aria-label="重试任务"
                            loading={actingId === task.id}
                            disabled={retryDisabled}
                            onClick={onRetry}
                        />
                    </Tooltip>
                ) : null}
            </div>
        </article>
    );
}

function TaskPreviewThumbnail({ task, onOpen }: { task: GenerationTask; onOpen: () => void }) {
    const isVideo = task.previewKind === "video";
    const fallbackVideo = task.type.includes("video");
    const [unavailableUrl, setUnavailableUrl] = useState("");
    const thumbnailUrl = isVideo ? task.previewPosterUrl : task.previewUrl;
    const posterUnavailable = Boolean(thumbnailUrl && unavailableUrl === thumbnailUrl);
    const previewUnavailable = !isVideo && posterUnavailable;
    if (!task.previewUrl) {
        const Icon = fallbackVideo ? Video : task.type.includes("image") ? ImageIcon : FileText;
        return (
            <span className="task-record-thumb">
                <Icon className="size-4" />
            </span>
        );
    }
    return (
        <button
            type="button"
            onClick={onOpen}
            disabled={previewUnavailable}
            className="task-record-thumb group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={previewUnavailable ? "预览不可用，素材可能已删除" : isVideo ? "放大预览生成视频" : "放大预览生成图片"}
            title={previewUnavailable ? "预览不可用，素材可能已删除" : undefined}
        >
            {thumbnailUrl && !(isVideo && posterUnavailable) ? <MediaPreview src={thumbnailUrl} kind="image" width={68} height={48} loading="lazy" className="h-full w-full object-cover" fallbackLabel="预览不可用" onUnavailable={() => setUnavailableUrl(thumbnailUrl)} /> : isVideo ? <TaskVideoThumbnail src={task.previewUrl} /> : <ImageIcon className="size-4" />}
            {!previewUnavailable ? (
                <span className="absolute inset-0 grid place-items-center bg-black/0 text-white opacity-0 transition-[background-color,opacity] duration-150 group-hover:bg-black/30 group-hover:opacity-100 group-focus-visible:bg-black/30 group-focus-visible:opacity-100">
                    {isVideo ? <Play className="size-4 fill-current" /> : <Eye className="size-4" />}
                </span>
            ) : null}
        </button>
    );
}
