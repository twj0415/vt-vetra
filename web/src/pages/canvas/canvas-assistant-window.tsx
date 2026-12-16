import { Button, Tooltip } from "antd";
import { PanelRight, PanelsTopLeft } from "lucide-react";
import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { AppDrawer } from "@/components/ui/product/app-drawer";
import { darkCanvasWorkbenchColors } from "@/lib/canvas-theme";
import { ASSISTANT_DEFAULT_WIDTH, clampAssistantWindow, resizeAssistantWindow, type AssistantWindowBounds, type AssistantWindowEdge } from "@/lib/canvas/canvas-assistant-window";
import { useCanvasAssistantWindowStore } from "@/stores/canvas/use-canvas-assistant-window-store";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import { getActiveUserScopeEpoch } from "@/lib/user-scope";
import { creativeCopy } from "@/constants/creative-copy";
import "./canvas-workbench.css";

const NAME = creativeCopy.canvasName;

type Props = {
    open: boolean; dockable: boolean; width: number;
    onWidthChange: (width: number) => void; onClose: () => void;
    children: (controls: ReactNode, onHeaderPointerDown?: (event: ReactPointerEvent<HTMLElement>) => void) => ReactNode;
};

const EDGES: AssistantWindowEdge[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];

export function CanvasAssistantWindow({ open, dockable, width, onWidthChange, onClose, children }: Props) {
    const theme = useActiveTheme();
    const preference = useCanvasAssistantWindowStore();
    const floating = dockable && preference.mode === "floating";
    const rootRef = useRef<HTMLElement>(null);
    const [bounds, setBounds] = useState<AssistantWindowBounds>({ width: 1200, height: 800 });
    const gestureRef = useRef<(() => void) | null>(null);
    const rect = clampAssistantWindow(preference.rect, bounds);

    useLayoutEffect(() => {
        if (!dockable) return;
        const parent = rootRef.current?.parentElement;
        if (!parent) return;
        const update = () => setBounds({ width: parent.clientWidth, height: parent.clientHeight });
        update();
        const observer = new ResizeObserver(update);
        observer.observe(parent);
        return () => observer.disconnect();
    }, [dockable, open]);

    useLayoutEffect(() => () => gestureRef.current?.(), [preference.scope, preference.mode, dockable, open]);

    const startGesture = useCallback((event: ReactPointerEvent<HTMLElement>, edge?: AssistantWindowEdge) => {
        if (event.button !== 0) return;
        event.preventDefault(); event.stopPropagation();
        gestureRef.current?.();
        const target = event.currentTarget;
        const pointerId = event.pointerId;
        target.setPointerCapture(pointerId);
        const epoch = getActiveUserScopeEpoch();
        const startX = event.clientX, startY = event.clientY;
        const initial = rect;
        const initialWidth = rootRef.current?.getBoundingClientRect().width ?? width;
        const move = (next: PointerEvent) => {
            if (next.pointerId !== pointerId || epoch !== getActiveUserScopeEpoch()) return;
            const dx = next.clientX - startX, dy = next.clientY - startY;
            if (!floating) { onWidthChange(initialWidth - dx); return; }
            useCanvasAssistantWindowStore.getState().setRect(edge
                ? resizeAssistantWindow(initial, edge, dx, dy, bounds)
                : clampAssistantWindow({ ...initial, x: initial.x + dx, y: initial.y + dy }, bounds));
        };
        const done = () => {
            target.removeEventListener("pointermove", move);
            target.removeEventListener("pointerup", finish);
            target.removeEventListener("pointercancel", finish);
            target.removeEventListener("lostpointercapture", finish);
            if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
            gestureRef.current = null;
        };
        const finish = (next: PointerEvent) => { if (next.pointerId === pointerId) done(); };
        gestureRef.current = done;
        target.addEventListener("pointermove", move);
        target.addEventListener("pointerup", finish);
        target.addEventListener("pointercancel", finish);
        target.addEventListener("lostpointercapture", finish);
    }, [bounds, floating, onWidthChange, rect, width]);

    // 顶部只保留停靠/浮动切换：浮窗靠拖动标题栏移动、拖边缘缩放，不再单独放移动把手和布局菜单。
    const controls = dockable ? <>
        <Tooltip title={floating ? "停靠到右侧" : "切换为浮窗"}><Button type="text" size="small" aria-label={floating ? `停靠${NAME}` : `浮动${NAME}`} icon={floating ? <PanelRight size={16} /> : <PanelsTopLeft size={16} />} onClick={() => preference.setMode(floating ? "docked" : "floating")} /></Tooltip>
    </> : null;

    if (!open) return null;
    const colors = theme === "dark" ? darkCanvasWorkbenchColors : undefined;
    if (!dockable) return <AppDrawer flush open placement="right" title={null} closable={false} onClose={onClose} size={`min(${ASSISTANT_DEFAULT_WIDTH}px, 100vw)`} rootClassName="canvas-assistant-drawer" aria-label={NAME}><div className="canvas-workbench-theme canvas-assistant-mobile" data-canvas-theme={theme} data-canvas-no-zoom style={colors}>{children(null)}</div></AppDrawer>;

    return <aside ref={rootRef} className={`canvas-workbench-theme canvas-assistant-sidebar${floating ? " is-floating" : " is-docked"}`} data-canvas-theme={theme} data-canvas-no-zoom data-canvas-wheel-scroll data-canvas-occluder={floating ? "" : undefined} aria-label={NAME} style={{ ...colors, ...(floating ? { left: rect.x, top: rect.y, width: rect.width, height: rect.height } : { width, flexBasis: width }) }}>
        {children(controls, floating ? event => {
            if ((event.target as HTMLElement).closest("button, input, a, [role='button']")) return;
            startGesture(event);
        } : undefined)}
        {floating ? EDGES.map(edge => <div key={edge} aria-hidden className={`canvas-assistant-window-edge edge-${edge}`} onPointerDown={event => startGesture(event, edge)} />) : <button type="button" className="canvas-assistant-resize" aria-label={`调整${NAME}宽度`} onPointerDown={event => startGesture(event)} onKeyDown={event => {
            if (event.key === "ArrowLeft" || event.key === "ArrowRight") { event.preventDefault(); event.stopPropagation(); onWidthChange(width + (event.key === "ArrowLeft" ? 16 : -16)); }
        }} />}
    </aside>;
}
