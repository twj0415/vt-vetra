import { Popover } from "antd";
import { Keyboard } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { CANVAS_SHORTCUTS, canvasShortcutModifier } from "@/lib/canvas/canvas-shortcuts";
import { canvasThemes } from "@/lib/canvas-theme";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import "./canvas-shortcuts-popover.css";

export function CanvasShortcutsPopover({ requestNonce = 0 }: { requestNonce?: number }) {
    const theme = canvasThemes[useActiveTheme()];
    const modifier = canvasShortcutModifier();
    const trigger = useRef<HTMLButtonElement>(null);
    const scroll = useRef<HTMLDivElement>(null);
    const lastRequest = useRef(requestNonce);
    const [open, setOpen] = useState(false);
    useEffect(() => {
        if (lastRequest.current === requestNonce) return;
        lastRequest.current = requestNonce;
        trigger.current?.scrollIntoView({ block: "nearest" });
        setOpen(true);
    }, [requestNonce]);

    useEffect(() => {
        if (!open) return;
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
            event.preventDefault();
            setOpen(false);
            trigger.current?.focus({ preventScroll: true });
        };
        document.addEventListener("keydown", closeOnEscape);
        return () => document.removeEventListener("keydown", closeOnEscape);
    }, [open]);
    const content = (
        <div
            role="dialog"
            aria-label="画布快捷键"
            data-canvas-no-zoom
            data-canvas-wheel-scroll
            className="canvas-shortcuts-popover pointer-events-auto"
            style={{ color: theme.node.text }}
            onWheel={(event) => event.stopPropagation()}
        >
            <div ref={scroll} className="canvas-shortcuts-scroll" tabIndex={0} aria-label={`${CANVAS_SHORTCUTS.length} 个常用快捷键，向下滚动查看全部`}>
                {CANVAS_SHORTCUTS.map((shortcut) => (
                    <div className="canvas-shortcut-entry" key={shortcut.id}>
                        <span>{shortcut.title}</span>
                        <kbd>{shortcut.keys.map((keys) => keys.map((key) => key === "⌘" ? modifier : key).join(" + ")).join(" / ")}</kbd>
                    </div>
                ))}
            </div>
        </div>
    );
    return (
        <Popover trigger="click" placement="rightBottom" arrow={false} open={open} onOpenChange={setOpen}
            destroyOnHidden content={content} styles={{ container: { background: theme.spatial.elevated, padding: "var(--space-2)" } }}
            afterOpenChange={(visible) => { if (visible) scroll.current?.focus({ preventScroll: true }); }}>
            <button ref={trigger} type="button" className="canvas-side-rail-button" aria-label="快捷键" aria-expanded={open} aria-haspopup="dialog"
                aria-keyshortcuts="?">
                <span className="canvas-side-rail-icon"><Keyboard aria-hidden /></span>
                <span className="canvas-side-rail-label" aria-hidden>快捷键</span>
            </button>
        </Popover>
    );
}
