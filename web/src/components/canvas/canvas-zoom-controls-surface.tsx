import { AnimatePresence, motion } from "motion/react";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { CircleHelp, Focus, Grid3X3, LayoutTemplate, Link2, Map, Minus, Plus } from "lucide-react";

import { CanvasShortcutsPopover } from "@/components/canvas/canvas-shortcuts-popover";
import { FloatingDock, type FloatingDockEntry } from "@/components/ui/aceternity/floating-dock";
import { aceternityMotion } from "@/lib/aceternity-motion";
import { canvasDockStyle } from "@/lib/canvas/canvas-aceternity-style";
import { type CanvasColorTheme, canvasThemes } from "@/lib/canvas-theme";
import { subscribeCanvasViewportPreview } from "@/lib/canvas/canvas-live-viewport";
import { canvasBottomRowLayout } from "@/lib/canvas/canvas-overlay-layout";

export type CanvasZoomControlsSurfaceProps = {
    colorTheme: CanvasColorTheme;
    scale: number;
    onScaleChange: (scale: number) => void;
    onFitContent: () => void;
    onAutoArrange?: (scope: "selection" | "all" | string[]) => void;
    assistantNodeIds?: string[];
    hasSelection?: boolean;
    snapToGrid: boolean;
    onSnapToGridChange: (enabled: boolean) => void;
    showConnections: boolean;
    onToggleConnections: () => void;
    isMiniMapOpen: boolean;
    onToggleMiniMap: () => void;
    /** 每次加一表示按下了“?”键，打开快捷键帮助。 */
    shortcutRequestNonce?: number;
    containerRef?: RefObject<HTMLDivElement | null>;
};

const MIN_ZOOM = 0.05;
const MAX_ZOOM = 8;
const ZOOM_STEP = 0.1;
const ZOOM_MENU_HALF_WIDTH = 92;
const QUICK_ZOOM_LEVELS = [0.5, 1, 8] as const;

export function CanvasZoomControlsSurface({ colorTheme, scale, onScaleChange, onFitContent, onAutoArrange, assistantNodeIds = [], hasSelection, snapToGrid, onSnapToGridChange, showConnections, onToggleConnections, isMiniMapOpen, onToggleMiniMap, shortcutRequestNonce = 0, containerRef }: CanvasZoomControlsSurfaceProps) {
    const theme = canvasThemes[colorTheme];
    const rootRef = useRef<HTMLDivElement>(null);
    const liveScaleRef = useRef(scale);
    const inputRef = useRef<HTMLInputElement>(null);
    const dockLabelRef = useRef<HTMLSpanElement>(null);
    const [menu, setMenu] = useState<"zoom" | "arrange" | null>(null);
    const [desktopCompactDock, setDesktopCompactDock] = useState(() => typeof window !== "undefined" && window.innerWidth >= 1024);
    const [precisionAnchorX, setPrecisionAnchorX] = useState<number | null>(null);
    const [shortcutsOpen, setShortcutsOpen] = useState(false);
    const lastShortcutRequest = useRef(shortcutRequestNonce);

    useEffect(() => updateScaleDisplay(scale), [scale]);

    // 键盘“?”打开快捷键帮助（原在中间主工具栏，现在放到左下“?”按钮）。
    useEffect(() => {
        if (lastShortcutRequest.current === shortcutRequestNonce) return;
        lastShortcutRequest.current = shortcutRequestNonce;
        setMenu(null);
        setShortcutsOpen(true);
    }, [shortcutRequestNonce]);

    useEffect(() => {
        if (!shortcutsOpen) return;
        const close = (event: PointerEvent) => {
            if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setShortcutsOpen(false);
        };
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            setShortcutsOpen(false);
            rootRef.current?.querySelector<HTMLButtonElement>('button[aria-label="快捷键帮助"]')?.focus();
        };
        document.addEventListener("pointerdown", close, true);
        window.addEventListener("keydown", closeOnEscape, true);
        return () => {
            document.removeEventListener("pointerdown", close, true);
            window.removeEventListener("keydown", closeOnEscape, true);
        };
    }, [shortcutsOpen]);

    useEffect(() => {
        const container = containerRef?.current;
        if (!container) return;
        return subscribeCanvasViewportPreview(container, (viewport) => updateScaleDisplay(viewport.k));
    }, [containerRef]);

    useEffect(() => {
        if (!menu) return;
        const close = (event: PointerEvent) => {
            if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setMenu(null);
        };
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key === "Escape") setMenu(null);
        };
        document.addEventListener("pointerdown", close, true);
        document.addEventListener("keydown", closeOnEscape);
        return () => {
            document.removeEventListener("pointerdown", close, true);
            document.removeEventListener("keydown", closeOnEscape);
        };
    }, [menu]);

    useEffect(() => {
        const updateDockMode = () => setDesktopCompactDock(window.innerWidth >= 1024);
        window.addEventListener("resize", updateDockMode);
        return () => window.removeEventListener("resize", updateDockMode);
    }, []);

    useLayoutEffect(() => {
        const controls = rootRef.current?.closest<HTMLElement>(".canvas-view-controls");
        const editor = controls?.closest<HTMLElement>("[data-canvas-editor]");
        const toolbar = editor?.querySelector<HTMLElement>(".canvas-main-toolbar");
        const dock = toolbar?.querySelector<HTMLElement>(":scope > .canvas-floating-dock");
        if (!controls || !editor || !toolbar || !dock) return;

        const updateBottomRow = () => {
            const { shift, stacked } = canvasBottomRowLayout(controls.getBoundingClientRect(), toolbar.getBoundingClientRect(), dock.scrollWidth + dock.offsetWidth - dock.clientWidth, 8);
            editor.style.setProperty("--canvas-main-toolbar-shift", `${shift}px`);
            editor.style.setProperty("--canvas-view-controls-lift", stacked ? `${dock.offsetHeight + 8}px` : "0px");
        };
        updateBottomRow();
        const observer = new ResizeObserver(updateBottomRow);
        observer.observe(toolbar);
        observer.observe(controls);
        observer.observe(dock);
        return () => {
            observer.disconnect();
            editor.style.removeProperty("--canvas-main-toolbar-shift");
            editor.style.removeProperty("--canvas-view-controls-lift");
        };
    }, []);

    useLayoutEffect(() => {
        if (!desktopCompactDock) {
            setPrecisionAnchorX(null);
            return;
        }
        const root = rootRef.current;
        const button = root?.querySelector<HTMLButtonElement>(menu === "arrange" ? 'button[aria-label="自动整理节点"]' : 'button[aria-label="缩放画布"]');
        if (!root || !button) return;
        const updateAnchor = () => {
            const rootRect = root.getBoundingClientRect();
            const buttonRect = button.getBoundingClientRect();
            const next = buttonRect.left - rootRect.left + buttonRect.width / 2;
            setPrecisionAnchorX((current) => current !== null && Math.abs(current - next) < 0.25 ? current : next);
        };
        updateAnchor();
        const observer = new ResizeObserver(updateAnchor);
        observer.observe(root);
        observer.observe(button);
        window.addEventListener("resize", updateAnchor);
        return () => {
            observer.disconnect();
            window.removeEventListener("resize", updateAnchor);
        };
    }, [desktopCompactDock, menu]);

    function updateScaleDisplay(nextScale: number) {
        liveScaleRef.current = nextScale;
        const percent = String(Math.round(nextScale * 100));
        if (inputRef.current && document.activeElement !== inputRef.current) inputRef.current.value = percent;
        if (dockLabelRef.current) dockLabelRef.current.textContent = percent;
    }

    function commitScale(nextScale: number) {
        const clampedScale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, nextScale));
        updateScaleDisplay(clampedScale);
        onScaleChange(clampedScale);
    }

    function commitInputScale() {
        const input = inputRef.current;
        if (!input) return;
        const nextPercent = Number.parseFloat(input.value.replace(/[^\d.]/g, ""));
        if (!Number.isFinite(nextPercent)) {
            input.value = String(Math.round(liveScaleRef.current * 100));
            return;
        }
        commitScale(nextPercent / 100);
        input.value = String(Math.round(liveScaleRef.current * 100));
    }

    function runMenuAction(action: () => void) {
        action();
        setMenu(null);
    }

    const items: FloatingDockEntry[] = [
        { id: "zoom-connections", label: showConnections ? "隐藏节点连线" : "显示节点连线", icon: <Link2 />, active: showConnections, onClick: onToggleConnections },
        { id: "zoom-minimap", label: "切换小地图", icon: <Map />, active: isMiniMapOpen, onClick: onToggleMiniMap },
        { id: "zoom-snap-grid", label: "网格吸附", icon: <Grid3X3 />, active: snapToGrid, onClick: () => onSnapToGridChange(!snapToGrid) },
        { id: "zoom-fit", label: "适合屏幕", icon: <Focus />, onClick: onFitContent },
        ...(onAutoArrange ? [{ id: "zoom-auto-arrange", label: "自动整理节点", icon: <LayoutTemplate />, expands: true, active: menu === "arrange",
            onClick: () => { setShortcutsOpen(false); setMenu(menu === "arrange" ? null : "arrange"); } }] : []),
        { kind: "separator", id: "zoom-separator" },
        { id: "zoom-out", label: "缩小", icon: <Minus />, onClick: () => commitScale(liveScaleRef.current - ZOOM_STEP) },
        {
            id: "zoom-precision",
            label: "缩放画布",
            wide: true,
            quiet: true,
            expands: true,
            icon: <span className="inline-flex h-full items-center justify-center whitespace-nowrap text-[12px] font-medium leading-none tabular-nums"><span ref={dockLabelRef}>{Math.round(scale * 100)}</span><span className="ml-px text-[10px] font-normal leading-none opacity-50">%</span></span>,
            active: menu === "zoom",
            onClick: () => { setShortcutsOpen(false); setMenu(menu === "zoom" ? null : "zoom"); },
        },
        { id: "zoom-in", label: "放大", icon: <Plus />, onClick: () => commitScale(liveScaleRef.current + ZOOM_STEP) },
        { kind: "separator", id: "help-separator" },
        {
            id: "shortcuts-help",
            label: "快捷键帮助",
            icon: <CircleHelp />,
            expands: true,
            active: shortcutsOpen,
            onClick: () => {
                setMenu(null);
                setShortcutsOpen((value) => !value);
            },
        },
    ];

    return (
        <div ref={rootRef} data-canvas-no-zoom className="relative z-[var(--z-toolbar)]" onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()} onWheel={(event) => event.stopPropagation()}>
            <AnimatePresence>
                {menu ? (
                    <motion.div
                        initial={{ opacity: 0, y: 14, scale: 0.92 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 9, scale: 0.96 }}
                        transition={aceternityMotion.spring.panel}
                        role="dialog"
                        aria-label={menu === "arrange" ? "整理范围" : "缩放画布"}
                        className="canvas-zoom-menu aceternity-floating-panel absolute bottom-[var(--canvas-dock-popover-offset)] left-0 overflow-hidden border backdrop-blur-2xl"
                        style={{ left: precisionAnchorX ?? undefined, x: precisionAnchorX === null ? 0 : -ZOOM_MENU_HALF_WIDTH, background: theme.spatial.elevated, borderColor: theme.toolbar.border, color: theme.node.text, boxShadow: `0 28px 80px ${theme.spatial.shadow}` }}
                    >
                        {menu === "arrange" ? <div className="canvas-zoom-menu-actions">
                            <button type="button" disabled={!hasSelection} onClick={() => runMenuAction(() => onAutoArrange?.("selection"))}>整理选区</button>
                            <button type="button" disabled={assistantNodeIds.length < 2} onClick={() => runMenuAction(() => onAutoArrange?.(assistantNodeIds))}>整理助手本轮新增</button>
                            <button type="button" onClick={() => runMenuAction(() => onAutoArrange?.("all"))}>整理全部画布</button>
                        </div> : <>
                        <label className="canvas-zoom-menu-input" style={{ background: theme.spatial.surface }}>
                            <input
                                ref={inputRef}
                                type="text"
                                inputMode="decimal"
                                defaultValue={Math.round(scale * 100)}
                                aria-label="输入画布缩放百分比"
                                autoComplete="off"
                                spellCheck={false}
                                onFocus={(event) => event.currentTarget.select()}
                                onBlur={commitInputScale}
                                onKeyDown={(event) => {
                                    if (event.key === "Enter") {
                                        event.preventDefault();
                                        commitInputScale();
                                        setMenu(null);
                                    } else if (event.key === "Escape") {
                                        event.preventDefault();
                                        inputRef.current!.value = String(Math.round(liveScaleRef.current * 100));
                                        setMenu(null);
                                    }
                                }}
                            />
                            <span aria-hidden>%</span>
                        </label>

                        <div className="canvas-zoom-menu-actions">
                            <button type="button" onClick={() => runMenuAction(() => commitScale(liveScaleRef.current + ZOOM_STEP))}>
                                <span>放大</span><span className="canvas-zoom-shortcut" aria-hidden><kbd>⌘</kbd><span>＋</span></span>
                            </button>
                            <button type="button" onClick={() => runMenuAction(() => commitScale(liveScaleRef.current - ZOOM_STEP))}>
                                <span>缩小</span><span className="canvas-zoom-shortcut" aria-hidden><kbd>⌘</kbd><span>−</span></span>
                            </button>
                            <button type="button" onClick={() => runMenuAction(onFitContent)}>
                                <span>适合屏幕</span><span className="canvas-zoom-shortcut" aria-hidden><kbd>⌘</kbd><span>0</span></span>
                            </button>
                        </div>

                        <div className="canvas-zoom-menu-divider" />

                        <div className="canvas-zoom-menu-presets">
                            {QUICK_ZOOM_LEVELS.map((level) => (
                                <button key={level} type="button" onClick={() => runMenuAction(() => commitScale(level))}>
                                    缩放至{Math.round(level * 100)}%
                                </button>
                            ))}
                        </div>
                        </>}
                    </motion.div>
                ) : null}
            </AnimatePresence>

            {shortcutsOpen ? <CanvasShortcutsPopover theme={theme} /> : null}
            <FloatingDock
                items={items}
                size="compact"
                className="canvas-floating-dock canvas-zoom-dock"
                // 左侧面板栏、顶栏都是带底色的浮层，视图控制跟着带底色，画布内容从下面经过时也看得清。
        style={{ ...canvasDockStyle(theme), boxShadow: "var(--canvas-chrome-shadow, var(--elevation-overlay))" }}
                ariaLabel="画布视图控制"
            />
        </div>
    );
}
