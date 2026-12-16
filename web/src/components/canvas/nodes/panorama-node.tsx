import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Camera, Globe, Grid3x3, Maximize2, RotateCcw, X } from "lucide-react";

import { useCanvasNodeActions } from "@/components/canvas/canvas-node-action-context";
import { useUpstreamNodes } from "@/components/canvas/canvas-node-graph-context";
import { getNodeResourceKind } from "@/lib/canvas/node-registry";
import type { CanvasTheme } from "@/lib/canvas-theme";
import type { CanvasNodeData } from "@/types/canvas";
import { PanoramaViewport, PANORAMA_QUAD_SIZE, type PanoramaView, type PanoramaViewportController } from "./panorama-viewport";

type PanoramaNodeContentProps = {
    node: CanvasNodeData;
    theme: CanvasTheme;
    reduceMediaEffects?: boolean;
    expandedView?: boolean;
};

/**
 * 360° 全景查看器节点：取上游图片，拖拽环视。
 *
 * 刻意的取舍：
 * 1. **点击才激活 WebGL**。浏览器对同时存在的 WebGL 上下文有硬上限（十几个），
 *    画布上可以有任意多个全景节点，自动激活必然在某个数量后整片黑。默认只显示平面预览，
 *    与既有的 DeferredMediaLoad「点击加载」是同一套交互习惯。
 * 2. **用原生 three 而不是 @react-three/fiber**。这里需要精确控制 dispose——
 *    上下文/纹理/几何体漏一个就逼近上限，节点还会被频繁增删。
 * 3. **性能模式下不提供激活入口**。错题本里多条崩溃出在画布高频渲染，
 *    reduceMediaEffects 时只给静态预览。
 * 4. **截图/四宫格导出走 preserveDrawingBuffer + 同步重渲染**。captureSquare
 *    临时把 renderer 切到方形画幅再恢复，不依赖 rAF 时序；全屏展开时同一时刻
 *    只挂一个 viewer 实例（节点体退回静态预览），上下文数量不翻倍。
 * 5. **节点内不消费滚轮**，滚轮留给画布缩放；全屏覆盖层内画布缩放不存在，
 *    才用滚轮调视场角。
 */
export function PanoramaNodeContent({ node, theme, reduceMediaEffects, expandedView = false }: PanoramaNodeContentProps) {
    const upstream = useUpstreamNodes(node.id);
    const actions = useCanvasNodeActions();
    const inherited = upstream.find((item) => getNodeResourceKind(item) === "image");
    const url = node.metadata?.content || inherited?.metadata?.content || node.metadata?.panoramaConfig?.directImageUrl || "";
    const projection = node.metadata?.panoramaConfig?.projection || "spherical";
    const projectionLabel = projection === "spherical" ? "720° 球体" : "360° 环绕";
    const [active, setActive] = useState(expandedView);
    const [expanded, setExpanded] = useState(false);
    const [failed, setFailed] = useState(false);
    const controllerRef = useRef<PanoramaViewportController | null>(null);
    const lastViewRef = useRef<PanoramaView | null>(null);

    // 上游换图后退出环视，避免旧上下文继续持有已被替换的纹理。
    useEffect(() => {
        setActive(expandedView);
        setExpanded(false);
        setFailed(false);
    }, [url, expandedView]);

    const rememberView = () => {
        const controller = controllerRef.current;
        if (controller) lastViewRef.current = controller.getView();
    };

    const handleScreenshot = async () => {
        const controller = controllerRef.current;
        const exportNode = actions.addPanoramaCaptureNode;
        if (!controller || !exportNode) return;
        const canvas = controller.captureCanvas();
        if (!canvas) return;
        await exportNode(node, canvas.toDataURL("image/png"), `${node.title || "全景"} · 当前视角`);
    };

    const handleQuadExport = async () => {
        const controller = controllerRef.current;
        const exportNode = actions.addPanoramaCaptureNode;
        if (!controller || !exportNode) return;
        const restore = controller.getView();
        const off = document.createElement("canvas");
        off.width = PANORAMA_QUAD_SIZE * 2;
        off.height = PANORAMA_QUAD_SIZE * 2;
        const ctx = off.getContext("2d");
        if (!ctx) return;
        const yaws = [0, 90, 180, 270];
        for (let index = 0; index < yaws.length; index += 1) {
            controller.setView(yaws[index], 0);
            const capture = controller.captureSquare(PANORAMA_QUAD_SIZE);
            if (!capture) {
                controller.setView(restore.lon, restore.lat);
                return;
            }
            ctx.drawImage(capture.canvas, (index % 2) * PANORAMA_QUAD_SIZE, Math.floor(index / 2) * PANORAMA_QUAD_SIZE, PANORAMA_QUAD_SIZE, PANORAMA_QUAD_SIZE);
            capture.release();
        }
        const labels = ["前 (0°)", "右 (90°)", "后 (180°)", "左 (270°)"];
        ctx.font = "bold 36px sans-serif";
        ctx.fillStyle = "rgba(255,255,255,0.85)";
        ctx.strokeStyle = "rgba(0,0,0,0.65)";
        ctx.lineWidth = 4;
        labels.forEach((label, index) => {
            const x = (index % 2) * PANORAMA_QUAD_SIZE + 24;
            const y = Math.floor(index / 2) * PANORAMA_QUAD_SIZE + 56;
            ctx.strokeText(label, x, y);
            ctx.fillText(label, x, y);
        });
        controller.setView(restore.lon, restore.lat);
        await exportNode(node, off.toDataURL("image/png"), `${node.title || "全景"} · 四向视图`);
    };

    const handleViewportError = () => {
        setFailed(true);
        setActive(false);
        setExpanded(false);
    };

    if (!url) {
        return (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center" style={{ color: theme.node.muted }}>
                <Globe className="size-5 opacity-60" />
                <span style={{ fontSize: "var(--fs-label)" }}>连接一张 360° 等距柱状全景图</span>
            </div>
        );
    }

    const previewContent = (
        <div className="relative h-full w-full overflow-hidden" style={{ background: theme.node.fill }}>
            <img src={url} alt={node.title || "全景"} className="h-full w-full object-cover opacity-80" draggable={false} />
            <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 px-3 py-2" style={{ background: "linear-gradient(to top, rgba(0,0,0,.85), rgba(0,0,0,.35))", boxShadow: "0 -1px 0 rgba(0,0,0,.25)" }}>
                <span className="min-w-0 truncate text-white" style={{ fontSize: "var(--fs-label)", textShadow: "0 1px 3px rgba(0,0,0,.85)" }}>
                    {failed ? "全景加载失败（图片可能不允许跨域读取）" : expanded ? "已展开全屏环视" : reduceMediaEffects ? "性能模式下仅显示预览" : `${projectionLabel} · 360° 全景`}
                </span>
                {reduceMediaEffects || expanded ? null : (
                    <button
                        type="button"
                        className="shrink-0 rounded-[var(--r-md)] px-2 py-1 font-medium text-white outline-none transition-colors"
                        style={{ fontSize: "var(--fs-label)", background: "rgba(0,0,0,.78)", boxShadow: "0 1px 4px rgba(0,0,0,.5), inset 0 0 0 1px rgba(255,255,255,.32)" }}
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={() => { setFailed(false); setActive(true); }}
                    >
                        进入环视
                    </button>
                )}
            </div>
        </div>
    );

    if (expanded) {
        // 展开时同一时刻只挂一个 viewer：节点体退回静态预览，viewer 移到全屏 portal。
        return (
            <>
                {previewContent}
                {createPortal(
                    <div
                        className="fixed inset-0 z-[1200] flex items-center justify-center bg-black/[0.88] p-5 backdrop-blur-sm"
                        // portal 挂在 body，React 合成事件仍沿 React 树冒泡回画布容器；不标记
                        // data-canvas-no-zoom 会被 handlePointerDown 判为画布空白并 setPointerCapture，
                        // click 被重定向到 body，覆盖层内所有按钮（含关闭）都收不到点击。
                        data-canvas-no-zoom
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={() => { rememberView(); setExpanded(false); }}
                    >
                        <div className="flex h-[min(88vh,920px)] w-[min(94vw,1440px)] flex-col overflow-hidden rounded-[var(--r-2xl)] border border-white/15 bg-black shadow-2xl" onClick={(event) => event.stopPropagation()}>
                            <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
                                <div className="min-w-0">
                                    <div className="truncate text-sm font-semibold text-white">{node.title || "全景环视"}</div>
                                    <div className="mt-0.5 text-white/45" style={{ fontSize: "var(--fs-tiny)" }}>{projectionLabel} · 拖拽环视 · 方向键旋转 · 滚轮缩放</div>
                                </div>
                                <button
                                    type="button"
                                    aria-label="退出全屏"
                                    className="grid size-8 shrink-0 place-items-center rounded-[var(--r-md)] text-white/60 transition-colors hover:bg-white/10 hover:text-white"
                                    onMouseDown={(event) => event.stopPropagation()}
                                    onClick={() => { rememberView(); setExpanded(false); }}
                                >
                                    <X className="size-4" />
                                </button>
                            </div>
                            <div className="relative min-h-0 flex-1">
                                <PanoramaViewport url={url} controllerRef={controllerRef} initialView={lastViewRef.current} allowWheelZoom autoFocus onError={handleViewportError} />
                                <PanoramaViewerToolbar
                                    canCapture={Boolean(actions.addPanoramaCaptureNode)}
                                    onScreenshot={handleScreenshot}
                                    onQuadExport={handleQuadExport}
                                    onResetView={() => controllerRef.current?.setView(0, 0)}
                                    onClose={() => { rememberView(); setExpanded(false); }}
                                    closeLabel="退出全屏"
                                />
                            </div>
                        </div>
                    </div>,
                    document.body,
                )}
            </>
        );
    }

    if (!active) {
        return previewContent;
    }

    return (
        <div data-node-control className="relative h-full w-full overflow-hidden" style={{ background: "#000" }}>
            <PanoramaViewport url={url} controllerRef={controllerRef} initialView={lastViewRef.current} allowWheelZoom={expandedView} onError={handleViewportError} />
            <PanoramaViewerToolbar
                canCapture={Boolean(actions.addPanoramaCaptureNode)}
                onScreenshot={handleScreenshot}
                onQuadExport={handleQuadExport}
                onResetView={() => controllerRef.current?.setView(0, 0)}
                onExpand={expandedView ? undefined : () => { rememberView(); setExpanded(true); }}
                onClose={() => setActive(false)}
                closeLabel="退出环视"
            />
            <div className="pointer-events-none absolute bottom-2 left-2 rounded bg-black/55 px-2 py-0.5 text-[var(--fs-label)] text-white/70 backdrop-blur-sm">
                {projectionLabel} · 拖动或用方向键环视
            </div>
        </div>
    );
}

function PanoramaViewerToolbar({ canCapture, onScreenshot, onQuadExport, onResetView, onExpand, onClose, closeLabel }: {
    canCapture: boolean;
    onScreenshot: () => void | Promise<void>;
    onQuadExport: () => void | Promise<void>;
    onResetView: () => void;
    onExpand?: () => void;
    onClose: () => void;
    closeLabel: string;
}) {
    return (
        <div role="group" aria-label="全景视角工具" data-canvas-no-zoom className="absolute right-2.5 top-2.5 flex gap-2 text-white" onMouseDown={(event) => event.stopPropagation()}>
            {onExpand ? <ViewerToolbarButton title="全屏环视" onClick={onExpand}><Maximize2 className="size-4" /></ViewerToolbarButton> : null}
            {canCapture ? <ViewerToolbarButton title="截图当前视角" onClick={() => void onScreenshot()}><Camera className="size-4" /></ViewerToolbarButton> : null}
            {canCapture ? <details className="relative">
                <summary className="grid size-8 cursor-pointer list-none place-items-center rounded-[var(--r-md)] bg-black/60 hover:bg-black/80 focus-visible:ring-2" aria-label="更多导出选项" title="更多导出选项"><Grid3x3 className="size-4" /></summary>
                <button type="button" className="absolute top-full right-0 mt-2 whitespace-nowrap rounded-[var(--r-md)] bg-black/90 px-3 py-2 text-xs hover:bg-black focus-visible:ring-2" onClick={(event) => {
                    event.stopPropagation();
                    const menu = event.currentTarget.closest("details");
                    if (menu) menu.open = false;
                    void onQuadExport();
                }}>导出四向视图</button>
            </details> : null}
            <ViewerToolbarButton title="重置视角" onClick={onResetView}><RotateCcw className="size-4" /></ViewerToolbarButton>
            <ViewerToolbarButton title={closeLabel} danger onClick={onClose}><X className="size-4" /></ViewerToolbarButton>
        </div>
    );
}

function ViewerToolbarButton({ title, danger, onClick, children }: { title: string; danger?: boolean; onClick: () => void; children: ReactNode }) {
    return (
        <button
            type="button"
            aria-label={title}
            title={title}
            className={`grid size-8 place-items-center rounded-[var(--r-md)] text-white outline-none transition-colors focus-visible:ring-2 focus-visible:ring-white/40 ${danger ? "bg-black/70 hover:bg-red-500/90" : "bg-black/70 hover:bg-black/90"}`}
            style={{ boxShadow: "0 1px 4px rgba(0,0,0,.5), inset 0 0 0 1px rgba(255,255,255,.22)" }}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => { event.stopPropagation(); onClick(); }}
        >
            {children}
        </button>
    );
}
