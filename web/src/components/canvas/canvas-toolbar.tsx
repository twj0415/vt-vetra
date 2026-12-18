import { AnimatePresence, motion } from "motion/react";
import { Popover } from "antd";
import { createPortal } from "react-dom";
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { Hand, MousePointer2, Plus } from "lucide-react";

import { FloatingDock, type FloatingDockCommand } from "@/components/ui/aceternity/floating-dock";
import { SpotlightSurface } from "@/components/ui/aceternity/spotlight-surface";
import { useCanvasOverlayLayer } from "@/components/canvas/canvas-overlay-layer";
import { CanvasCreateMenu, type CanvasCreateCommand } from "@/components/canvas/canvas-create-menu";
import { useCanvasCreateCommands } from "@/components/canvas/use-canvas-create-commands";
import { ToolbarSettingsModal } from "@/components/canvas/toolbars/toolbar-settings-modal";
import { CanvasAppearanceControls } from "@/components/canvas/canvas-appearance-controls";
import { useCanvasViewControls, type CanvasViewControls } from "./canvas-zoom-controls";
import { aceternityMotion } from "@/lib/aceternity-motion";
import { canvasDockCommandStyle, canvasDockStyle } from "@/lib/canvas/canvas-aceternity-style";
import type { CanvasAppearance } from "@/lib/canvas/canvas-appearance";
import { canvasThemes, type CanvasBackgroundMode, type CanvasTheme } from "@/lib/canvas-theme";
import { defaultToolbarPrefs, readToolbarPrefs, resolveToolbarEntries, type ToolContext, type ToolbarHandlers, type ToolbarPrefs } from "@/lib/canvas/tool-registry";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import type { CanvasNodeTypeId, CanvasToolMode, CanvasWorkspaceMode } from "@/types/canvas";

type ToolbarPanel = "add" | "mode" | "appearance" | "zoom" | "arrange" | "settings";

export function CanvasToolbar({
    addSlot,
    view,
    readOnly = false,
    isMiniMapOpen,
    onMiniMapChange,
    selectedCount,
    workspaceMode,
    canvasTool,
    onToolChange,
    isProjectLinked,
    canUndo,
    canRedo,
    appearance,
    backgroundMode,
    onAddImage,
    onAddVideo,
    onAddAudio,
    onAddText,
    onAddCharacter,
    onChooseStyle,
    onAddFolder,
    onAddDrawing,
    onAddExtensionNode,
    onAddWorkflow,
    onUndo,
    onRedo,
    onUpload,
    onDelete,
    onClear,
    onDeselect,
    onAppearanceChange,
    onSaveAppearanceDefault,
    onBackgroundModeChange,
    snapToGrid,
    onSnapToGridChange,
    showConnections,
    onShowConnectionsChange,
    onShowImageInfoChange,
    onOpenMyAssets,
    onOpenProjectCharacters,
    onOpenGenerationHistory,
}: {
    addSlot?: HTMLDivElement | null;
    view?: CanvasViewControls;
    readOnly?: boolean;
    isMiniMapOpen: boolean;
    onMiniMapChange: (open: boolean) => void;
    selectedCount: number;
    workspaceMode: CanvasWorkspaceMode;
    canvasTool: CanvasToolMode;
    onToolChange: (tool: CanvasToolMode) => void;
    isProjectLinked: boolean;
    canUndo: boolean;
    canRedo: boolean;
    appearance: CanvasAppearance;
    backgroundMode: CanvasBackgroundMode;
    onAddImage: () => void;
    onAddVideo: () => void;
    onAddAudio: () => void;
    onAddText: () => void;
    onAddCharacter: () => void;
    onChooseStyle: () => void;
    onAddFolder: () => void;
    onAddDrawing: () => void;
    onAddExtensionNode: (type: CanvasNodeTypeId) => void;
    onAddWorkflow: () => void;
    onUndo: () => void;
    onRedo: () => void;
    onUpload: () => void;
    onDelete: () => void;
    onClear: () => void;
    onDeselect: () => void;
    onAppearanceChange: (appearance: CanvasAppearance) => void;
    onSaveAppearanceDefault: (appearance: CanvasAppearance) => void;
    onBackgroundModeChange: (mode: CanvasBackgroundMode) => void;
    snapToGrid: boolean;
    onSnapToGridChange: (enabled: boolean) => void;
    showConnections: boolean;
    onShowConnectionsChange: (visible: boolean) => void;
    onShowImageInfoChange: (show: boolean) => void;
    onOpenMyAssets: () => void;
    onOpenProjectCharacters: () => void;
    onOpenGenerationHistory: () => void;
}) {
    const rootRef = useRef<HTMLDivElement>(null);
    // Keep the overlay-layer contract for focus ordering; the dedicated CSS
    // layer below lifts the dock above expanded node panels while staying below
    // the Agent drawer.
    const { bringToFront, zIndex } = useCanvasOverlayLayer("main-toolbar", "calc(var(--z-modal-overlay) + 10)");
    const dockRef = useRef<HTMLDivElement>(null);
    const colorTheme = useActiveTheme();
    const theme = canvasThemes[colorTheme];
    const [panel, setPanel] = useState<ToolbarPanel | null>(null);
    const addOpen = panel === "add";
    const appearanceOpen = panel === "appearance";
    const modeMenuOpen = panel === "mode";
    const settingsOpen = panel === "settings";
    const [panelX, setPanelX] = useState(0);
    const [prefs, setPrefs] = useState<ToolbarPrefs | null>(() => readToolbarPrefs("main"));

    useEffect(() => {
        if (panel) bringToFront();
    }, [panel, bringToFront]);

    // 设置面板关闭后重新读取偏好（用户可能调整了排序/显隐）
    useEffect(() => {
        if (!settingsOpen) setPrefs(readToolbarPrefs("main"));
    }, [settingsOpen]);

    const togglePanel = (next: ToolbarPanel, event: ReactMouseEvent<HTMLElement>) => {
        setPanelX(getPanelX(dockRef.current, event.currentTarget));
        setPanel((current) => current === next ? null : next);
    };
    const runAddAction = (action: () => void) => {
        action();
        setPanel(null);
    };

    // 点击外部关闭浮层面板
    useEffect(() => {
        if (!panel || panel === "settings") return;
        const closeFloatingPanels = (event: PointerEvent) => {
            const target = event.target instanceof Node ? event.target : null;
            if (target && (rootRef.current?.contains(target) || addSlot?.contains(target))) return;
            const element = event.target instanceof Element ? event.target : null;
            if (element?.closest(".ant-color-picker,.ant-popover")) return;
            setPanel(null);
        };
        const onEscape = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
            if (event.target instanceof Element && event.target.closest(".ant-color-picker,.ant-popover")) return;
            event.preventDefault();
            setPanel(null);
            dockRef.current?.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')?.focus({ preventScroll: true });
        };
        document.addEventListener("pointerdown", closeFloatingPanels, true);
        document.addEventListener("keydown", onEscape);
        return () => {
            document.removeEventListener("pointerdown", closeFloatingPanels, true);
            document.removeEventListener("keydown", onEscape);
        };
    }, [panel, addSlot]);

    // Keep tool shortcuts consistent across the canvas. Ignore editable surfaces so typing a
    // prompt never changes the canvas interaction mode.
    useEffect(() => {
        if (readOnly) return;
        const handleToolShortcut = (event: KeyboardEvent) => {
            if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
            const target = event.target instanceof HTMLElement ? event.target : null;
            if (target?.isContentEditable || target?.closest("input, textarea, select, [contenteditable='true']")) return;
            const key = event.key.toLowerCase();
            if (key !== "v" && key !== "h") return;
            event.preventDefault();
            onToolChange(key === "h" ? "move" : "box-select");
            setPanel(null);
        };
        window.addEventListener("keydown", handleToolShortcut);
        return () => window.removeEventListener("keydown", handleToolShortcut);
    }, [onToolChange, readOnly]);

    // 构建 handlers（主工具栏只需要部分回调，其余用 no-op 占位满足类型）
    const handlers: ToolbarHandlers = {
        onToolChange,
        onDeselect,
        onUndo,
        onRedo,
        onClear,
        onAddText,
        onAddImage,
        onAddVideo,
        onAddAudio,
        onAddFolder,
        onAddDrawing,
        onAddExtensionNode,
        onAddWorkflow,
        onChooseStyle,
        onUpload,
        onOpenMyAssets,
        onOpenProjectCharacters,
        onOpenGenerationHistory,
        onBackgroundModeChange,
        onShowImageInfoChange,
        onToggleAddPanel: (event) => togglePanel("add", event),
        onToggleAppearancePanel: (event) => togglePanel("appearance", event),
        onToggleSettingsPanel: () => setPanel("settings"),
        onDeleteSelected: onDelete,
        // 以下为多选/节点悬停工具栏回调，主工具栏不使用，用 no-op 占位
        onArrange: () => {}, onCreateStoryboard: () => {}, onCreateReferenceGroup: () => {}, onBatchConnect: () => {}, onMergeVideos: () => {},
        onNodeInfo: () => {}, onNodeDelete: () => {}, onNodeRetry: () => {}, onNodeDecreaseFont: () => {}, onNodeIncreaseFont: () => {},
        onNodeToggleDialog: () => {}, onNodeAnnotate: () => {}, onNodeGenerateImage: () => {}, onNodeUpload: () => {}, onNodeDownload: () => {}, onNodeSaveAsset: () => {},
        onNodeMaskEdit: () => {}, onNodeEmotion: () => {}, onNodePortraitTexture: () => {}, onNodeCrop: () => {}, onNodeSplit: () => {}, onNodeUpscale: () => {},
        onNodeSuperResolve: () => {}, onNodeAngle: () => {}, onNodeExtractVideoFrames: () => {}, onNodeExtractAudioFromVideo: () => {}, onNodeTrimVideoSegments: () => {}, onNodeCropVideo: () => {}, onNodeSubtitles: () => {}, onNodeTimeline: () => {}, onNodeReversePrompt: () => {},
        onNodeToggleFreeResize: () => {}, onNodeToggleLocked: () => {}, onNodeCopyPrompt: () => {},
    } as ToolbarHandlers;

    const ctx: ToolContext = {
        selectedCount,
        selectedNodeTypes: new Set(),
        selectedVideoCount: 0,
        canvasTool,
        workspaceMode,
        isProjectLinked,
        canUndo,
        canRedo,
        extractingVideoFrames: false,
        extractingAudio: false,
        trimmingVideo: false,
        mergingVideos: false,
        addPanelOpen: addOpen,
        appearancePanelOpen: appearanceOpen,
        settingsPanelOpen: settingsOpen,
        handlers,
    };

    const mainPrefs = prefs ?? defaultToolbarPrefs("main");
    const railAdd = !readOnly && addSlot && !mainPrefs.hidden.includes("tool-add");
    const resolvedMainItems = resolveToolbarEntries("main", ctx, railAdd ? { ...mainPrefs, hidden: [...mainPrefs.hidden, "tool-add"] } : mainPrefs);
    const items = resolvedMainItems.filter(item => !readOnly || item.id === "tool-appearance").map((item) => item.id === "tool-canvas-mode"
        ? createCanvasModeDockCommand(canvasTool, modeMenuOpen, (event) => togglePanel("mode", event))
        : item);
    const controls = useCanvasViewControls({
        view, theme, hasSelection: selectedCount > 0, panelX,
        menu: panel === "zoom" || panel === "arrange" ? panel : null,
        toggle: togglePanel, close: () => setPanel(null),
    });
    if (controls.items.length) {
        const insertAt = items.findIndex(item => item.id === "tool-canvas-mode-trigger") + 1;
        if (insertAt > 0) controls.items.unshift({ kind: "separator", id: "mode-separator" });
        if (items[insertAt] && items[insertAt].kind !== "separator") controls.items.push({ kind: "separator", id: "view-separator" });
        items.splice(insertAt, 0, ...controls.items);
    }

    // 中央空白起点与主工具栏共用同一份命令解析，避免素材类型和插件节点逐渐分叉。
    const createCommands = useCanvasCreateCommands({ ...ctx, handlers: { ...handlers, onAddCharacter } }, runAddAction);

    return (
        <div ref={rootRef} data-canvas-no-zoom className={`canvas-main-toolbar pointer-events-none absolute inset-x-[var(--canvas-inset-x)] bottom-[var(--canvas-inset-y)] flex ${view ? "justify-start" : "justify-center"}`} style={{ zIndex }} onPointerDownCapture={bringToFront} onFocusCapture={bringToFront} onWheel={(event) => event.stopPropagation()}>
            {railAdd && addSlot ? createPortal(
                <Popover
                    trigger="click"
                    placement="rightTop"
                    arrow={false}
                    destroyOnHidden
                    open={addOpen}
                    onOpenChange={(open) => setPanel(current => open ? "add" : current === "add" ? null : current)}
                    styles={{ container: { background: theme.node.fill, color: theme.node.text, padding: "var(--space-2)" } }}
                    content={<div data-canvas-no-zoom data-canvas-wheel-scroll className="canvas-create-menu-surface thin-scrollbar max-h-[calc(100dvh-48px)] w-[216px] max-w-[calc(100vw-104px)] overflow-y-auto" onWheel={event => event.stopPropagation()}><CanvasCreateMenu commands={createCommands} layout="list" /></div>}
                >
                    <button type="button" aria-label="添加节点" title="添加节点" aria-expanded={addOpen} className="canvas-side-rail-add" style={canvasDockCommandStyle(theme)}><Plus /></button>
                </Popover>, addSlot,
            ) : null}
            <AnimatePresence>
                {modeMenuOpen ? (
                    <CanvasModeMenu
                        canvasTool={canvasTool}
                        x={panelX}
                        onSelect={(tool) => {
                            onToolChange(tool);
                            setPanel(null);
                        }}
                    />
                ) : null}
            </AnimatePresence>

            <AnimatePresence>
                {addOpen && !railAdd ? (
                    <AddNodeMenu
                        x={panelX}
                        theme={theme}
                        commands={createCommands}
                    />
                ) : null}
            </AnimatePresence>

            {controls.panel}
            {appearanceOpen ? (
                <div role="dialog" aria-label="画布设置" data-canvas-wheel-scroll className="pointer-events-auto absolute bottom-[var(--canvas-dock-popover-offset)] w-[288px] max-w-full max-h-[70dvh] overflow-y-auto overscroll-contain rounded-[var(--r-2xl)] border p-4 shadow-xl" style={{ left: `clamp(0px, ${panelX - 144}px, 100% - 288px)`, background: theme.node.fill, borderColor: theme.toolbar.border, color: theme.node.text }}>
                    <div className="text-sm font-semibold">画布设置</div>
                    <CanvasAppearanceControls appearance={appearance} backgroundMode={backgroundMode} colorTheme={colorTheme} theme={theme}
                        onAppearanceChange={onAppearanceChange} onSaveAppearanceDefault={onSaveAppearanceDefault} onBackgroundModeChange={onBackgroundModeChange}
                        readOnly={readOnly} snapToGrid={snapToGrid} onSnapToGridChange={onSnapToGridChange}
                        showConnections={showConnections} onShowConnectionsChange={onShowConnectionsChange}
                        isMiniMapOpen={isMiniMapOpen} onMiniMapChange={view ? onMiniMapChange : undefined} />
                </div>
            ) : null}

            {items.length > 0 && <FloatingDock
                ref={dockRef}
                items={items}
                size="navigation"
                // 宽度随实际命令数量收缩，避免末尾留下无功能的空白区域；窄屏仍由 FloatingDock 自己滚动收缩。
                className="canvas-floating-dock canvas-command-bar pointer-events-auto max-w-full"
                style={canvasDockStyle(theme)}
            />}

            <ToolbarSettingsModal open={settingsOpen} onClose={() => setPanel(null)} toolbar="main" />
        </div>
    );
}

export function createCanvasModeDockCommand(
    canvasTool: CanvasToolMode,
    open: boolean,
    onClick: NonNullable<FloatingDockCommand["onClick"]>,
): FloatingDockCommand {
    const grabbing = canvasTool === "move";
    return {
        kind: "command",
        id: "tool-canvas-mode-trigger",
        label: grabbing ? "抓手工具" : "移动",
        icon: grabbing ? <Hand /> : <MousePointer2 />,
        active: open,
        expands: true,
        onClick,
    };
}

export function CanvasModeMenu({ canvasTool, x, onSelect }: {
    canvasTool: CanvasToolMode;
    x: number;
    onSelect: (tool: CanvasToolMode) => void;
}) {
    const options: Array<{ tool: CanvasToolMode; label: string; shortcut: string; icon: ReactNode }> = [
        { tool: "box-select", label: "移动", shortcut: "V", icon: <MousePointer2 /> },
        { tool: "move", label: "抓手工具", shortcut: "H", icon: <Hand /> },
    ];
    return (
        <motion.div
            role="menu"
            aria-label="画布操作工具"
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 6, transition: { duration: 0.08 } }}
            transition={{ duration: aceternityMotion.duration.instant, ease: aceternityMotion.easing.enter }}
            className="canvas-mode-menu pointer-events-auto absolute bottom-[var(--canvas-dock-popover-offset)] z-[var(--dock-z-popover)] flex w-[192px] flex-col gap-1 rounded-[14px] border p-1.5"
            style={{ left: `clamp(0px, ${x - 96}px, 100% - 192px)`, transformOrigin: "bottom center" }}
        >
            {options.map((option) => {
                const active = option.tool === canvasTool;
                return (
                    <button
                        key={option.tool}
                        type="button"
                        role="menuitemradio"
                        aria-checked={active}
                        className="canvas-mode-menu-item flex h-10 w-full items-center gap-2 rounded-[10px] px-2.5 text-left"
                        onClick={() => onSelect(option.tool)}
                    >
                        <span className="grid size-4 place-items-center [&_svg]:size-4" aria-hidden>{option.icon}</span>
                        <span className="flex-1 text-sm font-medium">{option.label}</span>
                        <kbd className="text-xs font-medium">{option.shortcut}</kbd>
                    </button>
                );
            })}
        </motion.div>
    );
}

function AddNodeMenu({ x, theme, commands }: {
    x: number;
    theme: CanvasTheme;
    commands: CanvasCreateCommand[];
}) {
    return (
        <motion.div initial={{ opacity: 0, scaleY: 0.9, y: 8 }} animate={{ opacity: 1, scaleY: 1, y: 0 }} exit={{ opacity: 0, scaleY: 0.92, y: 6 }} transition={{ duration: aceternityMotion.duration.panel, ease: aceternityMotion.easing.enter }} className="pointer-events-auto absolute bottom-[var(--canvas-dock-popover-offset)] z-[var(--dock-z-popover)] w-[232px] max-w-[calc(100vw-24px)]" style={{ left: x || "50%", transformOrigin: "bottom center", x: "-50%" }}>
            <SpotlightSurface spotlightColor={theme.toolbar.itemHover} initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.97, transition: { duration: 0 } }} transition={{ duration: aceternityMotion.duration.instant, ease: aceternityMotion.easing.enter }} className="canvas-create-menu-surface aceternity-floating-panel overflow-hidden rounded-[18px] border p-2 backdrop-blur-2xl" style={{ background: theme.node.fill, borderColor: theme.toolbar.border, color: theme.node.text }} onWheel={(event) => event.stopPropagation()}>
                <CanvasCreateMenu commands={commands} layout="list" />
            </SpotlightSurface>
        </motion.div>
    );
}

function getPanelX(dock: HTMLDivElement | null, target: HTMLElement) {
    if (!dock) return 0;
    const rootBox = dock.parentElement?.getBoundingClientRect() || dock.getBoundingClientRect();
    const box = target.getBoundingClientRect();
    return box.left - rootBox.left + box.width / 2;
}
