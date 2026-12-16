import { useRef, useState } from "react";
import { Columns2, RotateCcw } from "lucide-react";

import { useUpstreamNodes } from "@/components/canvas/canvas-node-graph-context";
import { getNodeResourceKind } from "@/lib/canvas/node-registry";
import type { CanvasTheme } from "@/lib/canvas-theme";
import type { CanvasNodeData } from "@/types/canvas";

type CompareNodeContentProps = {
    node: CanvasNodeData;
    theme: CanvasTheme;
};

export function CompareNodeContent({ node, theme }: CompareNodeContentProps) {
    const upstream = useUpstreamNodes(node.id);
    const images = upstream.filter((item) => getNodeResourceKind(item) === "image" && item.metadata?.content);
    const [split, setSplit] = useState(50);
    const hostRef = useRef<HTMLDivElement | null>(null);
    const draggingRef = useRef(false);

    const before = images[0]?.metadata?.content || "";
    const after = images[1]?.metadata?.content || "";

    if (!before || !after) {
        return (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center" style={{ color: theme.node.muted }}>
                <Columns2 className="size-5 opacity-60" />
                <span style={{ fontSize: "var(--fs-label)" }}>{images.length === 1 ? "再接入一张有内容的图片" : "接入两张有内容的图片进行对比"}</span>
            </div>
        );
    }

    const moveTo = (clientX: number) => {
        const rect = hostRef.current?.getBoundingClientRect();
        if (!rect?.width) return;
        setSplit(Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100)));
    };

    const stopDragging = () => { draggingRef.current = false; };

    return (
        <div className="flex size-full flex-col overflow-hidden" style={{ background: theme.node.fill }}>
            <div
                ref={hostRef}
                data-node-control
                className="relative min-h-0 flex-1 cursor-ew-resize touch-none select-none overflow-hidden"
                data-canvas-no-zoom
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => {
                    if (event.button !== 0) return;
                    draggingRef.current = true;
                    event.currentTarget.setPointerCapture(event.pointerId);
                    moveTo(event.clientX);
                }}
                onPointerMove={(event) => { if (draggingRef.current) moveTo(event.clientX); }}
                onPointerUp={stopDragging}
                onPointerCancel={stopDragging}
                onLostPointerCapture={stopDragging}
            >
                <img src={after} alt="B" className="absolute inset-0 h-full w-full object-contain" draggable={false} />
                <img src={before} alt="A" className="absolute inset-0 h-full w-full object-contain" draggable={false} style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }} />
                <div className="pointer-events-none absolute inset-y-0 w-px bg-white/90 shadow-[0_0_0_1px_rgba(0,0,0,.35)]" style={{ left: `${split}%` }} />
            </div>
            <div className="flex shrink-0 items-center gap-2 border-t border-border px-2 py-1 text-muted-foreground"
                data-canvas-no-zoom onMouseDown={(event) => event.stopPropagation()}>
                <span aria-hidden="true" className="text-[var(--fs-tiny)]">B</span>
                <input type="range" min="0" max="100" step="1" aria-label="图片对比位置"
                    className="min-w-0 flex-1 accent-current" value={Math.round(split)}
                    onChange={(event) => setSplit(event.currentTarget.valueAsNumber)} />
                <span aria-hidden="true" className="text-[var(--fs-tiny)]">A</span>
                <button type="button" title="恢复居中" aria-label="恢复居中"
                    className="grid size-6 shrink-0 place-items-center rounded-[var(--r-sm)] hover:bg-muted focus-visible:ring-2 focus-visible:ring-primary"
                    disabled={split === 50} onClick={() => setSplit(50)}>
                    <RotateCcw className="size-3.5" />
                </button>
            </div>
        </div>
    );
}
