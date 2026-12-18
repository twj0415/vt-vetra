import { Tooltip } from "antd";
import { FolderKanban, GitCommitVertical, Images, ListTodo, ListTree, Palette, ScrollText, type LucideIcon } from "lucide-react";
import { Link } from "react-router";
import { BrandLogoFrame } from "@/components/brand/brand-logo";
import { memo, useDeferredValue, useMemo, useRef, type KeyboardEvent } from "react";

import { useCanvasOverlayLayer } from "@/components/canvas/canvas-overlay-layer";
import { CanvasShortcutsPopover } from "@/components/canvas/canvas-shortcuts-popover";
import { AppDrawer } from "@/components/ui/product/app-drawer/app-drawer";
import { darkCanvasWorkbenchColors } from "@/lib/canvas-theme";
import { CANVAS_OCCLUDER_ATTRIBUTE } from "@/lib/canvas/canvas-occlusion";
import { buildCanvasTaskBoard } from "@/lib/canvas/canvas-task-board";
import { ROUTES } from "@/constants/routes";
import type { ProjectDetail } from "@/services/api/projects";
import type { GenerationTask } from "@/services/api/task-center";
import type { Asset } from "@/stores/use-asset-store";
import type { CanvasNodeData } from "@/types/canvas";

import "./canvas-side-panels.css";
import { CanvasAssetPanel } from "./canvas-asset-panel";
import { CanvasNodePanel } from "./canvas-node-panel";
import { CanvasProjectPanel } from "./canvas-project-panel";
import type { CanvasSidePanelActions, CanvasSidePanelId } from "./canvas-side-panel-types";
import { CanvasTaskPanel } from "./canvas-task-panel";

type RailItem = { id: CanvasSidePanelId; label: string; icon: LucideIcon };

const RAIL_ITEMS: RailItem[] = [
    { id: "nodes", label: "节点", icon: ListTree },
    { id: "assets", label: "素材库", icon: Images },
    { id: "tasks", label: "任务", icon: ListTodo },
];
const PROJECT_ITEM: RailItem = { id: "project", label: "作品", icon: FolderKanban };

export type CanvasSidePanelsProps = {
    panel: CanvasSidePanelId | null;
    onPanelChange: (panel: CanvasSidePanelId | null) => void;
    /** 画布太窄时面板改为从左侧滑出的抽屉。 */
    compact: boolean;
    theme: string;
    /** 当前画布 ID，任务按画布查询。 */
    projectId: string;
    linkedProject?: { id: string; name: string; detail?: ProjectDetail };
    nodes: CanvasNodeData[];
    selectedNodeIds: ReadonlySet<string>;
    activeTasks: GenerationTask[];
    personalAssets: Asset[];
    readOnly: boolean;
    actions: CanvasSidePanelActions;
    addSlotRef?: (slot: HTMLDivElement | null) => void;
    onChooseStyle?: () => void;
    /** 左侧栏“日志”打开生成历史；不传时不显示该入口。 */
    onOpenGenerationHistory?: () => void;
    /** 左侧栏“版本”切换画布版本记录（原在顶栏，与助手历史对话同图标，容易混淆）。 */
    versionsOpen?: boolean;
    onToggleVersions?: () => void;
    shortcutRequestNonce?: number;
};

/**
 * 画布左侧的面板栏和面板。面板浮在画布上，不挤压画布；打开时登记为遮挡区域，
 * 定位节点、适合屏幕和空状态居中都会避开它。
 */
// 画布平移、缩放时画布页每帧都会重渲染；面板的输入没变就不跟着渲染。
export const CanvasSidePanels = memo(function CanvasSidePanels({ panel, onPanelChange, compact, theme, projectId, linkedProject, nodes, selectedNodeIds, activeTasks, personalAssets, readOnly, actions, addSlotRef, onChooseStyle, onOpenGenerationHistory, versionsOpen = false, onToggleVersions, shortcutRequestNonce }: CanvasSidePanelsProps) {
    const { bringToFront, zIndex } = useCanvasOverlayLayer("side-panels", "calc(var(--z-modal-overlay) + 10)");
    const railRefs = useRef(new Map<CanvasSidePanelId, HTMLButtonElement>());
    const deferredNodes = useDeferredValue(nodes);
    // 面板栏上的数字只需要进行中和需处理，不读已完成列表。
    const board = useMemo(() => buildCanvasTaskBoard({ projectId, nodes: deferredNodes, activeTasks }), [activeTasks, deferredNodes, projectId]);
    const runningCount = board.running.length;
    const attentionCount = board.attention.length;
    const items = linkedProject ? [PROJECT_ITEM, ...RAIL_ITEMS] : RAIL_ITEMS;
    const activePanel = panel === "project" && !linkedProject ? null : panel;

    const close = (restoreFocus: boolean) => {
        const current = activePanel;
        onPanelChange(null);
        if (restoreFocus && current) window.requestAnimationFrame(() => railRefs.current.get(current)?.focus({ preventScroll: true }));
    };
    const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
        if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing || !activePanel) return;
        event.preventDefault();
        event.stopPropagation();
        close(true);
    };

    const content = activePanel === "project" && linkedProject ? (
        <CanvasProjectPanel
            projectId={linkedProject.id}
            detail={linkedProject.detail}
            readOnly={readOnly}
            onAddChapter={actions.addProjectChapter}
            onLocateStyle={actions.locateProjectStyle}
            onOpenAssets={() => onPanelChange("assets")}
            onClose={() => close(true)}
        />
    ) : activePanel === "nodes" ? (
        <CanvasNodePanel nodes={nodes} selectedNodeIds={selectedNodeIds} readOnly={readOnly} actions={actions} onClose={() => close(true)} />
    ) : activePanel === "assets" ? (
        <CanvasAssetPanel personalAssets={personalAssets} linkedProject={linkedProject} readOnly={readOnly} actions={actions} onClose={() => close(true)} />
    ) : activePanel === "tasks" ? (
        <CanvasTaskPanel projectId={projectId} nodes={nodes} activeTasks={activeTasks} readOnly={readOnly} actions={actions} onClose={() => close(true)} />
    ) : null;

    return (
        <div
            className="canvas-side-panels"
            data-canvas-no-zoom
            data-canvas-wheel-scroll
            style={{ zIndex }}
            onPointerDownCapture={bringToFront}
            onFocusCapture={bringToFront}
            onWheel={(event) => event.stopPropagation()}
            onKeyDown={handleKeyDown}
        >
            <div className="canvas-side-rail" role="group" aria-label="画布面板" {...{ [CANVAS_OCCLUDER_ATTRIBUTE]: "rail" }}>
                {/* 顶部是品牌 logo（点击回主页），下面是图标带文字：节点 / 素材库 / 任务 / 日志 / 版本。 */}
                <Tooltip title="回到主页" placement="right">
                    <Link to={ROUTES.home} className="canvas-side-rail-brand" aria-label="回到主页">
                        <BrandLogoFrame className="canvas-side-rail-brand-mark" logoClassName="canvas-side-rail-brand-image" alt="" fallback={<span className="canvas-side-rail-brand-fallback" aria-hidden>VT</span>} />
                    </Link>
                </Tooltip>
                {addSlotRef && !readOnly ? <div ref={addSlotRef} className="empty:hidden" /> : null}
                <span className="canvas-side-rail-separator" aria-hidden />
                {items.map((item, index) => {
                    const active = activePanel === item.id;
                    const Icon = item.icon;
                    const isTasks = item.id === "tasks";
                    const hasRunningTasks = isTasks && runningCount > 0;
                    const status = isTasks ? [runningCount ? `${runningCount} 个进行中` : "", attentionCount ? `${attentionCount} 个需处理` : ""].filter(Boolean).join("，") : "";
                    return (
                        <div key={item.id} className="contents">
                            {index > 0 && items[index - 1]?.id === "project" ? <span className="canvas-side-rail-separator" aria-hidden /> : null}
                            <Tooltip title={item.id === "project" ? `作品 · ${linkedProject?.name || ""}` : status ? `${item.label} · ${status}` : item.label} placement="right">
                                <button
                                    ref={(element) => {
                                        if (element) railRefs.current.set(item.id, element);
                                        else railRefs.current.delete(item.id);
                                    }}
                                    type="button"
                                    className="canvas-side-rail-button"
                                    aria-label={status ? `${item.label}，${status}` : item.label}
                                    aria-pressed={active}
                                    aria-controls={active && !compact ? "canvas-side-panel" : undefined}
                                    data-canvas-side-panel-button={item.id}
                                    onClick={() => onPanelChange(active ? null : item.id)}
                                >
                                    {hasRunningTasks ? (
                                        <svg className="canvas-side-rail-progress" aria-hidden>
                                            <rect pathLength={100} />
                                        </svg>
                                    ) : null}
                                    <span className="canvas-side-rail-icon">
                                        <Icon aria-hidden />
                                        {hasRunningTasks ? <span className="canvas-side-rail-badge" aria-hidden>{runningCount > 99 ? "99+" : runningCount}</span> : null}
                                        {isTasks && attentionCount ? <span className="canvas-side-rail-alert" aria-hidden /> : null}
                                    </span>
                                    <span className="canvas-side-rail-label" aria-hidden>{item.label}</span>
                                </button>
                            </Tooltip>
                        </div>
                    );
                })}
                {onChooseStyle && !readOnly ? (
                    <Tooltip title="作品画风" placement="right">
                    <button type="button" className="canvas-side-rail-button" aria-label="作品画风" onClick={onChooseStyle}>
                        <span className="canvas-side-rail-icon"><Palette aria-hidden /></span>
                        <span className="canvas-side-rail-label">画风</span>
                    </button>
                    </Tooltip>
                ) : null}
                {onOpenGenerationHistory ? (
                    <Tooltip title="生成日志" placement="right">
                    <button type="button" className="canvas-side-rail-button" aria-label="生成日志" onClick={onOpenGenerationHistory}>
                        <span className="canvas-side-rail-icon"><ScrollText aria-hidden /></span>
                        <span className="canvas-side-rail-label" aria-hidden>日志</span>
                    </button>
                    </Tooltip>
                ) : null}
                {onToggleVersions ? (
                    <Tooltip title="版本记录" placement="right">
                    <button type="button" className="canvas-side-rail-button" aria-label="版本记录" aria-pressed={versionsOpen} onClick={onToggleVersions}>
                        <span className="canvas-side-rail-icon"><GitCommitVertical aria-hidden /></span>
                        <span className="canvas-side-rail-label" aria-hidden>版本</span>
                    </button>
                    </Tooltip>
                ) : null}
                <span className="canvas-side-rail-separator" aria-hidden />
                <CanvasShortcutsPopover requestNonce={shortcutRequestNonce} />
            </div>

            {content && !compact ? (
                <section id="canvas-side-panel" className="canvas-side-panel" aria-labelledby="canvas-side-panel-title" {...{ [CANVAS_OCCLUDER_ATTRIBUTE]: "" }}>
                    {content}
                </section>
            ) : null}

            {compact ? (
                <AppDrawer
                    open={Boolean(content)}
                    placement="left"
                    flush
                    closable={false}
                    title={null}
                    size="min(360px, calc(100vw - 48px))"
                    aria-label={items.find((item) => item.id === activePanel)?.label || "画布面板"}
                    onClose={() => close(false)}
                >
                    <div className="canvas-workbench-theme canvas-side-drawer-body" data-canvas-theme={theme} data-canvas-no-zoom data-canvas-wheel-scroll style={theme === "dark" ? darkCanvasWorkbenchColors : undefined} onKeyDown={handleKeyDown}>
                        {content}
                    </div>
                </AppDrawer>
            ) : null}
        </div>
    );
});
