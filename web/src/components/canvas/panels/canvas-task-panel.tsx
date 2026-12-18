import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, CircleX, Crosshair, FileText, ListTodo } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Link } from "react-router";

import { buildCanvasTaskBoard, type CanvasTaskBoardAttention, type CanvasTaskBoardCompleted, type CanvasTaskBoardRunning } from "@/lib/canvas/canvas-task-board";
import { generationStateActionLabel, generationStateFromTask } from "@/lib/generation-state-view";
import { canvasNodeMediaKind, canvasNodeStateView } from "@/lib/canvas/canvas-node-state-view";
import { resolveCanvasNodeStateAction } from "@/lib/canvas/canvas-node-state-action";
import { navigateToSettings } from "@/lib/settings-navigation";
import { decodeChannelModel } from "@/stores/use-config-store";
import { useCanvasNodeActions } from "../canvas-node-action-context";
import { GenerationStateLabel } from "@/components/generation/generation-state-label";
import { getActiveUserScope, getActiveUserScopeEpoch, subscribeUserScope } from "@/lib/user-scope";
import { listGenerationTasks, type GenerationTask } from "@/services/api/task-center";
import type { CanvasNodeData } from "@/types/canvas";

import { CanvasSideIconButton, CanvasSidePanelChips, CanvasSidePanelEmpty, CanvasSidePanelHeader } from "./canvas-side-panel-parts";
import type { CanvasSidePanelActions } from "./canvas-side-panel-types";
import { CanvasTaskThumb } from "./canvas-side-thumb";

type TaskFilter = "all" | "running" | "attention" | "completed";

export function CanvasTaskPanel({ projectId, nodes, activeTasks, readOnly, actions, onClose }: {
    projectId: string;
    nodes: CanvasNodeData[];
    activeTasks: GenerationTask[];
    readOnly: boolean;
    actions: CanvasSidePanelActions;
    onClose: () => void;
}) {
    const scope = useSyncExternalStore(subscribeUserScope, () => `${getActiveUserScope()}:${getActiveUserScopeEpoch()}`, () => "");
    // 已完成列表只在面板打开时读取；进行中与需处理由活动任务和画布节点即时推出。
    const recentQuery = useQuery({
        queryKey: ["canvas-recent-tasks", projectId, scope],
        queryFn: ({ signal }) => listGenerationTasks(60, { projectId, activeOnly: false }, undefined, signal),
        enabled: Boolean(projectId),
        staleTime: 10_000,
        refetchInterval: 20_000,
        refetchOnWindowFocus: true,
    });
    const refetchRecent = recentQuery.refetch;
    const activeKey = activeTasks.map((task) => task.id).sort().join(",");
    const previousActiveKey = useRef(activeKey);
    useEffect(() => {
        if (previousActiveKey.current === activeKey) return;
        previousActiveKey.current = activeKey;
        void refetchRecent();
    }, [activeKey, refetchRecent]);
    useEffect(() => {
        const refresh = (event: Event) => {
            const task = (event as CustomEvent<{ task?: GenerationTask }>).detail?.task;
            if (!task || task.projectId === projectId) void refetchRecent();
        };
        window.addEventListener("canvas:task-updated", refresh);
        window.addEventListener("canvas:task-cancelled", refresh);
        return () => {
            window.removeEventListener("canvas:task-updated", refresh);
            window.removeEventListener("canvas:task-cancelled", refresh);
        };
    }, [projectId, refetchRecent]);

    const board = useMemo(() => buildCanvasTaskBoard({ projectId, nodes, activeTasks, recentTasks: recentQuery.data }), [activeTasks, nodes, projectId, recentQuery.data]);
    const [filter, setFilter] = useState<TaskFilter>("all");
    const [restoringId, setRestoringId] = useState("");
    const now = useSecondTick(board.running.length > 0);
    const queuedCount = board.running.filter(entry => entry.queued).length;
    const total = board.running.length + board.attention.length + board.completedTotal;
    const showRunning = filter === "all" || filter === "running";
    const showAttention = filter === "all" || filter === "attention";
    const showCompleted = filter === "all" || filter === "completed";

    const restore = async (task: GenerationTask) => {
        if (restoringId) return;
        setRestoringId(task.id);
        try {
            await actions.restoreTask(task);
        } finally {
            setRestoringId("");
        }
    };

    const emptyAll = !total && !recentQuery.isLoading;
    return (
        <>
            <CanvasSidePanelHeader
                title="任务"
                count={total}
                onClose={onClose}
                actions={(
                    <Link to={`/tasks?projectId=${encodeURIComponent(projectId)}`} className="canvas-side-text-button is-quiet">
                        全部任务<ArrowUpRight />
                    </Link>
                )}
            />
            {emptyAll ? null : (
                <CanvasSidePanelChips<TaskFilter>
                    label="按状态筛选任务"
                    value={filter}
                    onChange={setFilter}
                    options={[
                        { value: "all", label: "全部" },
                        { value: "running", label: "进行中", count: board.running.length },
                        { value: "attention", label: "需处理", count: board.attention.length, tone: "attention" },
                        { value: "completed", label: "已完成", count: board.completedTotal },
                    ]}
                />
            )}
            <div className="canvas-side-panel-body thin-scrollbar">
                {emptyAll ? (
                    <CanvasSidePanelEmpty icon={<ListTodo />} title="这张画布还没有生成任务" description="生成图片、视频或音频后，进度、失败原因和结果都会显示在这里。" />
                ) : (
                    <>
                        {showRunning ? (
                            <TaskSection title="进行中" count={board.running.length} extra={queuedCount ? `其中 ${queuedCount} 条排队中` : undefined} hidden={filter === "all" && !board.running.length} empty="没有进行中的任务">
                                {board.running.map((entry) => <RunningCard key={entry.key} entry={entry} now={now} readOnly={readOnly} actions={actions} />)}
                            </TaskSection>
                        ) : null}
                        {showAttention ? (
                            <TaskSection title="需处理" count={board.attention.length} attention hidden={filter === "all" && !board.attention.length} empty="没有需要处理的任务">
                                {board.attention.map((entry) => <AttentionCard key={entry.key} entry={entry} now={now} readOnly={readOnly} actions={actions} />)}
                            </TaskSection>
                        ) : null}
                        {showCompleted ? (
                            <TaskSection
                                title="已完成"
                                count={board.completedTotal}
                                extra={board.completedTotal > board.completed.length ? `最近 ${board.completed.length} 条` : undefined}
                                hidden={filter === "all" && !board.completed.length && !recentQuery.isError}
                                empty={recentQuery.isLoading ? "正在读取…" : "还没有已完成的生成结果"}
                            >
                                {recentQuery.isError ? (
                                    <div className="canvas-side-empty">
                                        <p>已完成的任务暂时读不到</p>
                                        <button type="button" className="canvas-side-text-button" onClick={() => void refetchRecent()}>重新读取</button>
                                    </div>
                                ) : board.completed.map((entry) => (
                                    <CompletedRow key={entry.key} entry={entry} now={now} readOnly={readOnly} restoring={restoringId === entry.task.id} onLocate={actions.locateNode} onRestore={() => void restore(entry.task)} />
                                ))}
                            </TaskSection>
                        ) : null}
                    </>
                )}
            </div>
        </>
    );
}

function TaskSection({ title, count, attention = false, extra, hidden, empty, children }: { title: string; count: number; attention?: boolean; extra?: string; hidden: boolean; empty: string; children: ReactNode }) {
    if (hidden) return null;
    const hasItems = Array.isArray(children) ? children.length > 0 : Boolean(children);
    return (
        <section aria-label={title}>
            <div className="canvas-side-section">
                {attention && count ? <i className="canvas-side-dot" aria-hidden /> : null}
                {title} · {count.toLocaleString("zh-CN")}
                {extra ? <span className="canvas-side-section-extra">{extra}</span> : null}
            </div>
            {hasItems ? children : <p className="canvas-side-section canvas-side-section-extra" role="status">{empty}</p>}
        </section>
    );
}

function RunningCard({ entry, now, readOnly, actions }: { entry: CanvasTaskBoardRunning; now: number; readOnly: boolean; actions: CanvasSidePanelActions }) {
    const node = entry.node;
    const view = entry.task ? generationStateFromTask(entry.task, { mediaKind: node ? canvasNodeMediaKind(node.type) : entry.task.type === "canvas_video" ? "video" : entry.task.type === "canvas_audio" ? "audio" : "image", now, progress: entry.progress }) : node ? canvasNodeStateView(node, { now }) : null;
    const delivering = entry.task?.status === "succeeded";
    return (
        <article className={`canvas-task-card${view?.tone === "active" ? " is-running" : ""}`}>
            <CanvasTaskThumb task={entry.task} node={node} />
            <div className="canvas-task-card-main">
                <button type="button" className="canvas-side-row-main" disabled={!node} onClick={() => node && actions.locateNode(node.id)}>
                    <span className="canvas-task-card-title">{entry.title}</span>
                    <span className="canvas-task-card-meta">{view?.title || entry.stage} · {entry.kind}</span>
                </button>
                {view && view.bar !== "none" ? (
                    <div className={`canvas-task-progress${view.bar === "indeterminate" ? " is-indeterminate" : ""}`} role="progressbar" aria-label={`${entry.title}的生成进度`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={view.percent ?? undefined}>
                        <i style={view.percent === null ? undefined : { width: `${view.percent}%` }} />
                    </div>
                ) : null}
                <div className="canvas-task-card-foot">
                    <span>{view?.description || view?.badge || "处理中"}</span>
                    {view?.percent == null ? null : <b>{view.percent}%</b>}
                </div>
            </div>
            <div className="canvas-task-card-actions">
                {node ? <CanvasSideIconButton label="在画布上定位" icon={<Crosshair />} onClick={() => actions.locateNode(node.id)} /> : null}
                {entry.canCancel && !readOnly ? (
                    <CanvasSideIconButton
                        label={delivering ? "停止取回结果" : "取消任务"}
                        icon={<CircleX />}
                        onClick={() => {
                            if (entry.task) actions.cancelTask(entry.task);
                            else if (node) actions.cancelNodeTask(node);
                        }}
                    />
                ) : null}
            </div>
        </article>
    );
}

function AttentionCard({ entry, now, readOnly, actions }: { entry: CanvasTaskBoardAttention; now: number; readOnly: boolean; actions: CanvasSidePanelActions }) {
    const when = formatRelativeTime(entry.updatedAt, now);
    const { openPromptPanel, upload } = useCanvasNodeActions();
    const node = entry.node;
    const primary = resolveCanvasNodeStateAction(entry.view.action, {
        retry: node && !readOnly && (entry.canRetry || entry.view.action === "history") ? () => actions.retryNode(node) : undefined,
        reload: node && !readOnly && entry.canReloadResource ? () => actions.reloadNodeResource(node) : undefined,
        retrieve: node && !readOnly && actions.retrieveProviderResult ? () => actions.retrieveProviderResult?.(node) : undefined,
        edit: node && !readOnly && openPromptPanel ? () => openPromptPanel(node) : undefined,
        upload: node && !readOnly && upload ? () => upload(node) : undefined,
        details: node && entry.canOpenDetails ? () => actions.openNodeTaskDetails(node) : undefined,
        checkChannel: node && !readOnly && entry.view.action === "check_channel" ? () => navigateToSettings({ continueCreation: true, channelId: node.metadata?.generationConfigIssue ? node.metadata.generationConfigIssue.channelId : decodeChannelModel(node.metadata?.model || "")?.channelId }) : undefined,
    });
    return (
        <article className="canvas-task-card is-attention" data-tone={entry.view.tone}>
            <CanvasTaskThumb node={node} task={entry.task} />
            <div className="canvas-task-card-main">
                <button type="button" className="canvas-side-row-main" disabled={!node} onClick={() => node && actions.locateNode(node.id)}>
                    <span className="canvas-task-card-title">{entry.title}</span>
                </button>
                <GenerationStateLabel view={entry.view} title />
                <span className={`canvas-task-card-reason${entry.uncertain ? " is-uncertain" : ""}`} title={entry.reason}>{entry.reason}</span>
                <span className="canvas-task-card-meta">{entry.kind}{when ? ` · ${when}` : ""}</span>
                <div className="canvas-task-card-buttons">
                    {primary ? <button type="button" className="canvas-side-text-button" onClick={primary.run}>{generationStateActionLabel(primary.action === entry.view.action ? entry.view : primary)}</button> : null}
                    {node && entry.canOpenDetails && primary?.action !== "details" && primary?.action !== "verify" && primary?.action !== "reread" ? (
                        <button type="button" className="canvas-side-text-button" onClick={() => actions.openNodeTaskDetails(node)}>
                            <FileText />详情
                        </button>
                    ) : null}
                    {node ? <button type="button" className="canvas-side-text-button is-quiet" onClick={() => actions.locateNode(node.id)}>
                        <Crosshair />定位
                    </button> : <Link className="canvas-side-text-button" to={`/tasks?projectId=${encodeURIComponent(entry.task?.projectId || "")}`}>查看任务<ArrowUpRight /></Link>}
                </div>
            </div>
        </article>
    );
}

function CompletedRow({ entry, now, readOnly, restoring, onLocate, onRestore }: { entry: CanvasTaskBoardCompleted; now: number; readOnly: boolean; restoring: boolean; onLocate: (nodeId: string) => void; onRestore: () => void }) {
    const node = entry.node;
    const when = formatRelativeTime(entry.finishedAt, now);
    return (
        <div className="canvas-task-done">
            <CanvasTaskThumb task={entry.task} node={node} />
            <button type="button" className="canvas-side-row-main" disabled={!node} onClick={() => node && onLocate(node.id)}>
                <span className="canvas-task-done-title">{entry.title}</span>
                <span className="canvas-task-done-meta">{node ? entry.kind : "节点已不在画布上"}{when ? ` · ${when}` : ""}</span>
            </button>
            {node ? (
                <CanvasSideIconButton label="在画布上定位" icon={<Crosshair />} onClick={() => onLocate(node.id)} />
            ) : readOnly ? null : (
                <button type="button" className="canvas-side-text-button" disabled={restoring} onClick={onRestore}>
                    {restoring ? "放回中…" : "放回画布"}
                </button>
            )}
        </div>
    );
}

function useSecondTick(active: boolean) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (!active) return;
        setNow(Date.now());
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [active]);
    return active ? now : Date.now();
}

const shortDateFormatter = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });

function formatRelativeTime(value: string | undefined, now: number) {
    const time = value ? Date.parse(value) : Number.NaN;
    if (!Number.isFinite(time)) return "";
    const minutes = Math.floor((now - time) / 60_000);
    if (minutes < 1) return "刚刚";
    if (minutes < 60) return `${minutes} 分钟前`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours} 小时前`;
    return shortDateFormatter.format(new Date(time));
}
