import { Tooltip } from "antd";
import { AlertCircle, AlertTriangle, AudioLines, Ban, Clock3, CloudOff, Download, FileText, HardDrive, History, Image as ImageIcon, LoaderCircle, Pencil, RefreshCw, RotateCcw, Save, ScanSearch, ShieldAlert, SlidersHorizontal, Square, Type, Unplug, Upload, Video, type LucideIcon } from "lucide-react";
import type { CSSProperties, MouseEvent, PointerEvent } from "react";

import type { CanvasTheme } from "@/lib/canvas-theme";
import { generationStateActionLabel, generationStateActionName, type GenerationStateAction, type GenerationStateView } from "@/lib/generation-state-view";
import { canvasNodeDetailsSource } from "@/lib/canvas/canvas-node-failure-actions";
import { resolveCanvasNodeStateAction } from "@/lib/canvas/canvas-node-state-action";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { navigateToSettings } from "@/lib/settings-navigation";
import { decodeChannelModel } from "@/stores/use-config-store";

import { useCanvasNodeActions } from "./canvas-node-action-context";
import "./canvas-node-state.css";

export type CanvasNodeStateHandlers = {
    onRetry?: (node: CanvasNodeData) => void;
    onReloadResource?: (node: CanvasNodeData) => void;
    onOpenTaskDetails?: (node: CanvasNodeData) => void;
    onCancelTask?: (node: CanvasNodeData) => void;
};

/**
 * 节点主体的状态卡片：左上胶囊、中间图标 + 短标题 + 两字按钮、进行中时底边进度。
 * 失败只显示字典里的短原因；完整原因、上游原话和修改入口都在详情里。
 * 内层按节点在屏幕上的大小排版（反向缩放），再用容器查询分完整、紧凑、极小三档。
 */
export function CanvasNodeStateCard({ node, theme, view, scale = 1, handlers }: { node: CanvasNodeData; theme: CanvasTheme; view: GenerationStateView; scale?: number; handlers: CanvasNodeStateHandlers }) {
    const { upload, openPromptPanel, retrieveProviderResult } = useCanvasNodeActions();
    const taskId = node.metadata?.taskId;
    const taskStatus = node.metadata?.taskStatus;
    const openDetails = canvasNodeDetailsSource(node) && handlers.onOpenTaskDetails ? () => handlers.onOpenTaskDetails?.(node) : undefined;
    const primary = resolveCanvasNodeStateAction(view.action, {
        retry: handlers.onRetry ? () => handlers.onRetry?.(node) : undefined,
        reload: handlers.onReloadResource ? () => handlers.onReloadResource?.(node) : undefined,
        retrieve: retrieveProviderResult ? () => retrieveProviderResult(node) : undefined,
        details: openDetails,
        edit: openPromptPanel ? () => openPromptPanel(node) : undefined,
        upload: upload ? () => upload(node) : undefined,
        checkChannel: view.action === "check_channel" ? () => navigateToSettings({ continueCreation: true, channelId: node.metadata?.generationConfigIssue ? node.metadata.generationConfigIssue.channelId : decodeChannelModel(node.metadata?.model || "")?.channelId }) : undefined,
    });
    const primaryView = primary ? (primary.action === view.action ? view : { action: primary.action }) : null;
    const primaryLabel = primaryView ? generationStateActionLabel(primaryView) : "";
    const primaryName = primaryView ? generationStateActionName(primaryView) : "";
    // 悬停显示完整原因；进行中的说明（已用时间等）仍放在描述行。
    const fullReason = view.explanation?.reason || view.title;
    const showDetailsLink = Boolean(openDetails) && view.group !== "running" && primary?.action !== "details" && primary?.action !== "verify" && primary?.action !== "reread";
    const cancellable = view.group === "running" && Boolean(taskId) && Boolean(handlers.onCancelTask) && (taskStatus === "queued" || taskStatus === "running" || taskStatus === "succeeded");
    const Icon = stateIcon(view, node.type);
    const spinning = view.kind === "submitting" || view.kind === "preparing" || view.kind === "processing";
    const inverseScale = 1 / Math.max(scale, 0.05);
    const style = {
        "--canvas-node-state-surface": `var(--canvas-node-surface, ${theme.node.fill})`,
        "--canvas-node-state-ink": theme.node.text,
        "--canvas-node-state-muted": theme.node.muted,
        "--canvas-node-state-button": theme.toolbar.itemHover,
        "--canvas-node-state-scale": `var(--canvas-live-scale, ${scale})`,
        "--canvas-node-state-inverse": `var(--canvas-live-inverse-scale, ${inverseScale})`,
    } as CSSProperties;

    return (
        <div className="canvas-node-state" data-group={view.group} data-tone={view.tone} data-kind={view.kind} style={style}>
            <div className="canvas-node-state-frame" data-canvas-no-zoom>
                <span className="canvas-node-state-badge">
                    <i aria-hidden="true" />
                    <span>{view.badge}</span>
                </span>
                {view.group === "running" && (openDetails || cancellable) ? (
                    <span className="canvas-node-state-tools">
                        {openDetails ? (
                            <Tooltip title="任务详情">
                                <button type="button" className="canvas-node-state-tool" aria-label="查看任务详情" onPointerDown={stopCanvasPointer} onMouseDown={stopCanvasPointer} onClick={(event) => { event.stopPropagation(); openDetails(); }}>
                                    <FileText aria-hidden="true" />
                                </button>
                            </Tooltip>
                        ) : null}
                        {cancellable ? (
                            <Tooltip title={taskStatus === "succeeded" ? "停止取回" : "取消生成"}>
                                <button type="button" className="canvas-node-state-tool" aria-label={taskStatus === "succeeded" ? "停止取回结果" : "取消生成任务"} onPointerDown={stopCanvasPointer} onMouseDown={stopCanvasPointer} onClick={(event) => { event.stopPropagation(); handlers.onCancelTask?.(node); }}>
                                    <Square aria-hidden="true" />
                                </button>
                            </Tooltip>
                        ) : null}
                    </span>
                ) : null}
                <div className="canvas-node-state-body">
                    <span className="canvas-node-state-icon" aria-hidden="true">
                        <Icon className={spinning ? "animate-spin motion-reduce:animate-none" : undefined} />
                    </span>
                    {/* 只有标题进入读屏播报；每秒变化的用时不放进 live region。 */}
                    <span className="canvas-node-state-title" role={view.group === "failed" ? "alert" : "status"} title={fullReason} aria-label={view.group === "running" ? undefined : fullReason}>{view.title}</span>
                    {view.group === "running" && view.description ? <span className="canvas-node-state-description">{view.description}</span> : null}
                    {primary || showDetailsLink ? (
                        <span className="canvas-node-state-actions">
                            {primary ? (
                                <button type="button" className="canvas-node-state-action" data-action={primary.action} data-emphasis={EMPHASIZED_ACTIONS.has(primary.action) ? "true" : undefined} aria-label={primaryName} title={primaryName} onPointerDown={stopCanvasPointer} onMouseDown={stopCanvasPointer} onClick={(event) => { event.stopPropagation(); primary.run(); }}>
                                    <ActionIcon action={primary.action} />
                                    <span>{primaryLabel}</span>
                                </button>
                            ) : null}
                            {showDetailsLink && openDetails ? (
                                <button type="button" className="canvas-node-state-link" onPointerDown={stopCanvasPointer} onMouseDown={stopCanvasPointer} onClick={(event) => { event.stopPropagation(); openDetails(); }}>
                                    详情
                                </button>
                            ) : null}
                        </span>
                    ) : null}
                </div>
                {view.bar !== "none" ? (
                    <span
                        className="canvas-node-state-bar"
                        data-mode={view.bar}
                        role="progressbar"
                        aria-label={`${view.title}的进度`}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={view.bar === "determinate" && view.percent !== null ? view.percent : undefined}
                    >
                        <i style={view.bar === "determinate" && view.percent !== null ? { width: `${view.percent}%` } : undefined} />
                    </span>
                ) : null}
            </div>
        </div>
    );
}

const EMPHASIZED_ACTIONS = new Set<GenerationStateAction>(["retry", "retry_failed", "retrieve", "reload", "save", "history", "reupload"]);

function ActionIcon({ action }: { action: GenerationStateAction }) {
    const Icon: LucideIcon = action === "retry" || action === "retry_failed" ? RotateCcw
        : action === "reload" || action === "retrieve" ? Download
        : action === "history" ? History
        : action === "save" ? Save
        : action === "verify" ? ScanSearch
        : action === "edit_prompt" || action === "edit_input" || action === "edit_references" ? Pencil
        : action === "edit_settings" ? SlidersHorizontal
        : action === "check_channel" ? Unplug
        : action === "reupload" ? Upload
        : action === "reconnect" || action === "reread" ? RefreshCw
        : FileText;
    return <Icon aria-hidden="true" />;
}

function stateIcon(view: GenerationStateView, type: CanvasNodeData["type"]): LucideIcon {
    switch (view.kind) {
        case "submitting":
        case "preparing":
        case "processing":
            return LoaderCircle;
        case "queued":
            return Clock3;
        case "generating":
            return type === CanvasNodeType.Video ? Video : type === CanvasNodeType.Audio ? AudioLines : type === CanvasNodeType.Image || type === CanvasNodeType.Panorama ? ImageIcon : Type;
        case "saving":
        case "not_retrieved":
        case "target_unavailable":
        case "not_saved":
            return Download;
        case "uploading":
            return Upload;
        case "uncertain":
        case "cancel_pending":
            return AlertTriangle;
        case "sync_lost":
            return CloudOff;
        case "moderation":
            return ShieldAlert;
        case "channel":
            return Unplug;
        case "local":
            return HardDrive;
        case "cancelled":
            return Ban;
        default:
            return AlertCircle;
    }
}

function stopCanvasPointer(event: MouseEvent | PointerEvent) {
    event.stopPropagation();
}
