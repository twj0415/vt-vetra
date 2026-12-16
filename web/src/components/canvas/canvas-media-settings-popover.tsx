import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown } from "lucide-react";
import { canvasPopoverLayer } from "@/lib/canvas/canvas-popover-layer";
import type { CanvasTheme } from "@/lib/canvas-theme";
import "../generation-settings.css";

export type MediaPopoverProps = {
    buttonClassName?: string;
    placement?: "topLeft" | "top" | "topRight" | "bottomLeft" | "bottom" | "bottomRight";
    onOpenChange?: (open: boolean) => void;
    summaryOverride?: string;
};

export function CanvasMediaSettingsPopover({ buttonClassName, placement = "topLeft", onOpenChange, theme, title, summary, icon, children, trigger }: MediaPopoverProps & {
    theme: CanvasTheme;
    title: string;
    summary: string;
    icon: ReactNode;
    trigger?: ReactNode;
    children: ReactNode;
}) {
    const id = useId();
    const anchor = useRef<HTMLButtonElement>(null);
    const panel = useRef<HTMLDivElement>(null);
    const [rect, setRect] = useState<DOMRect>();
    const open = Boolean(rect);
    const close = () => {
        if (document.activeElement instanceof HTMLElement && panel.current?.contains(document.activeElement)) document.activeElement.blur();
        setRect(undefined);
        onOpenChange?.(false);
    };
    useLayoutEffect(() => {
        if (!open || !anchor.current) return;
        const sync = () => setRect(anchor.current?.getBoundingClientRect());
        const observer = new ResizeObserver(sync);
        observer.observe(anchor.current);
        const onScroll = (event: Event) => {
            if (event.target instanceof Node && panel.current?.contains(event.target)) return;
            sync();
        };
        window.addEventListener("resize", sync);
        window.addEventListener("scroll", onScroll, true);
        return () => {
            observer.disconnect();
            window.removeEventListener("resize", sync);
            window.removeEventListener("scroll", onScroll, true);
        };
    }, [open]);
    useEffect(() => {
        if (!open) return;
        const outside = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node) || anchor.current?.contains(target) || panel.current?.contains(target)) return;
            if (target instanceof Element && target.closest(".canvas-h3-option-popup")) return;
            close();
        };
        const escape = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || event.defaultPrevented) return;
            if (document.querySelector(".canvas-h3-option-popup:not(.ant-select-dropdown-hidden)")) return;
            event.stopPropagation();
            close();
            anchor.current?.focus({ preventScroll: true });
        };
        window.addEventListener("pointerdown", outside, true);
        window.addEventListener("keydown", escape, true);
        return () => {
            window.removeEventListener("pointerdown", outside, true);
            window.removeEventListener("keydown", escape, true);
        };
    }, [open, onOpenChange]);

    const vars = {
        "--gen-ink": theme.node.text, "--gen-muted": theme.node.muted, "--gen-surface": theme.node.panel,
        "--gen-trigger": theme.composer.control, "--gen-trigger-hover": theme.composer.hover,
    } as CSSProperties;
    return <>
        <button type="button" ref={anchor} className={`canvas-generation-settings-trigger canvas-media-trigger ${buttonClassName || ""}`} style={vars} data-canvas-no-zoom
            aria-expanded={open} aria-haspopup="dialog" aria-controls={open ? id : undefined} aria-label={`高级设置：${summary}`} title={summary}
            onClick={event => {
                if (open) return close();
                setRect(event.currentTarget.getBoundingClientRect());
                onOpenChange?.(true);
                if (!event.detail) requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>('button[aria-pressed="true"], input, summary')?.focus({ preventScroll: true }));
            }}>
            {icon}{trigger || <span className="truncate">{summary}</span>}<ChevronDown size={13} aria-hidden />
        </button>
        {rect && createPortal(<div ref={panel} role="dialog" id={id} aria-label={title} className="canvas-image-settings-popover canvas-media-settings"
            data-canvas-no-zoom data-canvas-wheel-scroll style={{ ...vars, ...panelPosition(rect, placement), zIndex: canvasPopoverLayer(anchor.current) }}
            onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
            {children}
        </div>, document.body)}
    </>;
}

function panelPosition(rect: DOMRect, placement: NonNullable<MediaPopoverProps["placement"]>): CSSProperties {
    const margin = 12;
    const gap = 6;
    const width = Math.min(342, window.innerWidth - margin * 2);
    const left = placement.endsWith("Right") ? rect.right - width : placement.endsWith("Left") ? rect.left : rect.left + (rect.width - width) / 2;
    const above = rect.top - gap - margin;
    const below = window.innerHeight - rect.bottom - gap - margin;
    const top = placement.startsWith("top") ? above >= 490 || above >= below : below < 490 && above > below;
    return {
        width,
        left: Math.max(margin, Math.min(window.innerWidth - width - margin, left)),
        maxHeight: Math.min(window.innerHeight - margin * 2, top ? above : below),
        ...(top ? { bottom: Math.max(margin, window.innerHeight - rect.top + gap) } : { top: Math.max(margin, rect.bottom + gap) }),
    };
}
