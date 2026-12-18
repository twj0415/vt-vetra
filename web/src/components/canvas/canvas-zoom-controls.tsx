import { useEffect, useRef, type MouseEvent as ReactMouseEvent, type RefObject } from "react";
import { ChevronDown, Focus, LayoutTemplate } from "lucide-react";

import type { FloatingDockEntry } from "@/components/ui/aceternity/floating-dock";
import { subscribeCanvasViewportPreview } from "@/lib/canvas/canvas-live-viewport";
import { canvasShortcutModifier } from "@/lib/canvas/canvas-shortcuts";
import type { CanvasTheme } from "@/lib/canvas-theme";

export type CanvasViewControls = {
    scale: number;
    onScaleChange: (scale: number) => void;
    onFitContent: () => void;
    onAutoArrange?: (scope: "selection" | "all" | string[]) => void;
    assistantNodeIds?: string[];
    containerRef: RefObject<HTMLDivElement | null>;
};

const MIN_ZOOM = 0.05;
const MAX_ZOOM = 8;
const ZOOM_STEP = 0.1;
const QUICK_ZOOM_LEVELS = [0.5, 1, 8] as const;

export function useCanvasViewControls({ view, theme, hasSelection, menu, panelX, toggle, close }: {
    view?: CanvasViewControls;
    theme: CanvasTheme;
    hasSelection: boolean;
    menu: "zoom" | "arrange" | null;
    panelX: number;
    toggle: (menu: "zoom" | "arrange", event: ReactMouseEvent<HTMLElement>) => void;
    close: () => void;
}) {
    const scale = view?.scale ?? 1;
    const containerRef = view?.containerRef;
    const assistantNodeIds = view?.assistantNodeIds ?? [];
    const onAutoArrange = view?.onAutoArrange;
    const liveScaleRef = useRef(scale);
    const inputRef = useRef<HTMLInputElement>(null);
    const dockLabelRef = useRef<HTMLSpanElement>(null);

    function updateScaleDisplay(nextScale: number) {
        liveScaleRef.current = nextScale;
        const percent = String(Math.round(nextScale * 100));
        if (inputRef.current && document.activeElement !== inputRef.current) inputRef.current.value = percent;
        if (dockLabelRef.current) dockLabelRef.current.textContent = percent;
    }

    useEffect(() => updateScaleDisplay(scale), [scale]);
    useEffect(() => {
        const container = containerRef?.current;
        if (container) return subscribeCanvasViewportPreview(container, (viewport) => updateScaleDisplay(viewport.k));
        return undefined;
    }, [containerRef]);

    function commitScale(value: number) {
        const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
        updateScaleDisplay(next);
        view?.onScaleChange(next);
    }

    function commitInputScale() {
        const input = inputRef.current;
        if (!input) return;
        const percent = Number.parseFloat(input.value.replace(/[^\d.]/g, ""));
        if (Number.isFinite(percent) && percent !== Math.round(liveScaleRef.current * 100)) commitScale(percent / 100);
        input.value = String(Math.round(liveScaleRef.current * 100));
    }

    function run(action: () => void) {
        action();
        close();
    }

    const items: FloatingDockEntry[] = [];
    if (!view) return { items, panel: null };
    items.push({ id: "zoom-fit", label: "查看全部节点", icon: <Focus />, onClick: () => run(view.onFitContent) });
    if (onAutoArrange) {
        items.push({
            id: "zoom-auto-arrange", label: "整理画布", icon: <LayoutTemplate />, expands: true,
            active: menu === "arrange", onClick: (event) => toggle("arrange", event),
        });
    }
    items.push(
        { kind: "separator", id: "zoom-separator" },
        {
            id: "zoom-precision", label: "缩放画布", wide: true, quiet: true, expands: true,
            icon: <span className="inline-flex items-center whitespace-nowrap text-xs font-medium tabular-nums">
                <span ref={dockLabelRef}>{Math.round(scale * 100)}</span>%
                <ChevronDown className="ml-0.5 !size-3 opacity-60" aria-hidden />
            </span>,
            active: menu === "zoom", onClick: (event) => toggle("zoom", event),
        },
    );
    if (!menu) return { items, panel: null };
    const modifier = canvasShortcutModifier();
    const panel = (
        <div role="dialog" aria-label={menu === "arrange" ? "整理范围" : "缩放画布"} data-canvas-no-zoom
            className="canvas-zoom-menu aceternity-floating-panel pointer-events-auto absolute bottom-[var(--canvas-dock-popover-offset)] max-h-[70dvh] overflow-y-auto border backdrop-blur-2xl"
            style={{ left: `clamp(0px, ${panelX - 93}px, 100% - 186px)`, background: theme.spatial.elevated, borderColor: theme.toolbar.border, color: theme.node.text, boxShadow: "var(--elevation-overlay)" }}
            data-canvas-wheel-scroll onWheel={(event) => event.stopPropagation()}>
            {menu === "arrange" ? (
                <div className="canvas-zoom-menu-actions">
                    <button type="button" disabled={!hasSelection} onClick={() => run(() => onAutoArrange?.("selection"))}>整理选区</button>
                    <button type="button" disabled={assistantNodeIds.length < 2} onClick={() => run(() => onAutoArrange?.(assistantNodeIds))}>整理助手本轮新增</button>
                    <button type="button" onClick={() => run(() => onAutoArrange?.("all"))}>整理全部画布</button>
                </div>
            ) : <>
                <label className="canvas-zoom-menu-input" style={{ background: theme.spatial.surface }}>
                    <input ref={inputRef} type="text" inputMode="decimal" defaultValue={Math.round(liveScaleRef.current * 100)}
                        aria-label="输入画布缩放百分比" autoComplete="off" spellCheck={false}
                        onFocus={(event) => event.currentTarget.select()} onBlur={commitInputScale}
                        onKeyDown={(event) => {
                            if (event.key === "Enter") {
                                event.preventDefault();
                                run(commitInputScale);
                            } else if (event.key === "Escape") {
                                event.preventDefault();
                                event.currentTarget.value = String(Math.round(liveScaleRef.current * 100));
                                close();
                            }
                        }} />
                    <span aria-hidden>%</span>
                </label>
                <div className="canvas-zoom-menu-actions">
                    <button type="button" onClick={() => run(() => commitScale(liveScaleRef.current + ZOOM_STEP))}>
                        <span>放大</span><span className="canvas-zoom-shortcut" aria-hidden><kbd>{modifier}</kbd>＋</span>
                    </button>
                    <button type="button" onClick={() => run(() => commitScale(liveScaleRef.current - ZOOM_STEP))}>
                        <span>缩小</span><span className="canvas-zoom-shortcut" aria-hidden><kbd>{modifier}</kbd>−</span>
                    </button>
                    <button type="button" onClick={() => run(view.onFitContent)}>
                        <span>查看全部节点</span><span className="canvas-zoom-shortcut" aria-hidden><kbd>{modifier}</kbd>0</span>
                    </button>
                </div>
                <div className="canvas-zoom-menu-divider" />
                <div className="canvas-zoom-menu-presets">
                    {QUICK_ZOOM_LEVELS.map((level) => (
                        <button key={level} type="button" onClick={() => run(() => commitScale(level))}>缩放至{Math.round(level * 100)}%</button>
                    ))}
                </div>
            </>}
        </div>
    );
    return { items, panel };
}
