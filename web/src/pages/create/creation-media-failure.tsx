import { useState, type CSSProperties } from "react";
import { Button } from "antd";
import { GenerationFailureDialog } from "@/components/generation/generation-failure-dialog";
import { explainGenerationTaskFailure, generationTaskRetryBlockReason } from "@/lib/generation-task-error";
import { generationStateActionLabel, generationStateActionName, generationStateView, type GenerationStateView } from "@/lib/generation-state-view";
import type { GenerationTask } from "@/services/api/task-center";
import { creationMediaRatio, creationTaskState } from "./creation-media-state";

export function CreationTaskStatus({ task, view, elapsed, busy = false, error, onRetry, onRefresh, onDelivery, onEdit, onCheckChannel, compactMedia = false, kind = "image", ratio }: {
    task: GenerationTask; view: GenerationStateView; elapsed?: string; busy?: boolean; error?: string;
    compactMedia?: boolean; kind?: "image" | "video"; ratio?: string;
    onRetry?: () => void; onRefresh?: () => void; onDelivery?: () => void; onEdit?: () => void; onCheckChannel?: () => void;
}) {
    const [open, setOpen] = useState(false);
    const { context, explanation } = explainGenerationTaskFailure(task);
    const action = view.action;
    const actionLabel = action === "retrieve" ? generationStateActionName(view) : generationStateActionLabel(view);
    const edit = action === "edit_prompt" || action === "edit_settings" || action === "edit_input" || action === "edit_references";
    const retry = action === "retry" || action === "retry_failed";
    const run = retry ? (!generationTaskRetryBlockReason(task) ? onRetry : undefined)
        : action === "save" || action === "reload" ? onDelivery
        : action === "retrieve" || action === "verify" || action === "reread" || action === "reconnect" ? onRefresh
        : edit ? onEdit : action === "check_channel" ? onCheckChannel : undefined;
    const statusDescription = view.group === "running"
        ? view.description.split(" · ").filter(item => !/^(已用|已等)\s/.test(item)).join(" · ")
        : view.description;
    const mediaTitle = view.title;
    if (compactMedia) return <div className="creation-task-status creation-task-status-media" data-kind={kind} style={{ "--creation-media-ratio": creationMediaRatio(ratio) } as CSSProperties} data-tone={view.tone} data-group={view.group} aria-busy={view.group === "running" || busy}>
        <div className="creation-media-pending" data-kind={kind} style={{ aspectRatio: creationMediaRatio(ratio) }} aria-label={`${mediaTitle}，${kind === "image" ? "图片" : "视频"}生成占位`}>
            <div className="creation-media-status-overlay" role={view.group === "failed" ? "alert" : "status"}>
                <span>{mediaTitle}</span>
                {view.action || view.group !== "running" ? <div className="creation-task-status-actions" aria-label="任务操作">
                    <Button type={run ? "default" : "text"} size="small" loading={Boolean(run && busy)} disabled={Boolean(run && busy)} onClick={run || (() => setOpen(true))}>{run ? actionLabel : "查看详情"}</Button>
                    {run ? <Button type="text" size="small" onClick={() => setOpen(true)}>查看详情</Button> : null}
                </div> : null}
            </div>
        </div>
        {error ? <p className="creation-chat-error" role="alert">{error}</p> : null}
        <GenerationFailureDialog open={open} title={view.title} explanation={view.explanation || explanation} context={context} taskId={task.id} onClose={() => setOpen(false)} />
    </div>;
    return <div className="creation-task-status" data-tone={view.tone} data-group={view.group}>
        <div className="creation-media-pending-copy creation-result-status">
            <strong className="creation-working-label" role={view.group === "failed" ? "alert" : "status"}>{view.title}</strong>
            {elapsed ? <span className="creation-task-elapsed" aria-label={`已用时长 ${elapsed}`}>{elapsed}</span> : null}
        </div>
        {statusDescription ? <p className="creation-task-status-description">{statusDescription}</p> : null}
        {view.action || view.group !== "running" ? <div className="creation-task-status-actions">
            <Button type="text" size="small" loading={Boolean(run && busy)} disabled={Boolean(run && busy)} onClick={run || (() => setOpen(true))}>{run ? actionLabel : "详情"}</Button>
            {run ? <Button type="text" size="small" onClick={() => setOpen(true)}>详情</Button> : null}
        </div> : null}
        {error ? <p className="creation-chat-error" role="alert">{error}</p> : null}
        <GenerationFailureDialog open={open} title={view.title} explanation={view.explanation || explanation} context={context} taskId={task.id} onClose={() => setOpen(false)} />
    </div>;
}

export function CreationMediaFailure({ task, kind, ratio, uncertain, busy, error, onRetry, onRefresh }: {
    task: GenerationTask;
    kind: "image" | "video";
    ratio?: string;
    uncertain: boolean;
    busy: boolean;
    error?: string;
    onRetry?: () => void;
    onRefresh: () => void;
}) {
    const state = creationTaskState(task, Date.now(), Date.now(), kind);
    const view = uncertain && state?.kind !== "not_retrieved" ? generationStateView("uncertain", { title: "提交待确认", action: "verify" }) : state || generationStateView("failed", { title: "生成失败", action: "details" });
    return <div className="creation-media-state" data-kind={kind} style={{ "--creation-media-ratio": creationMediaRatio(ratio) } as CSSProperties}>
        <CreationTaskStatus task={task} view={view} busy={busy} error={error} onRetry={onRetry} onRefresh={onRefresh} compactMedia kind={kind} ratio={ratio} />
    </div>;
}
