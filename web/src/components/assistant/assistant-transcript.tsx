import { ArrowDown } from "lucide-react";
import { useCallback, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import "./assistant-transcript.css";

export type AssistantTranscriptHandle = {
    jumpToLatest: () => void;
    pauseFollowing: () => void;
    getViewport: () => HTMLDivElement | null;
};

type Props = {
    ref?: Ref<AssistantTranscriptHandle>;
    conversationKey: string;
    scrollable?: boolean;
    agentRunning: boolean;
    viewportClassName: string;
    contentClassName: string;
    children: ReactNode;
};

const FOLLOW_DISTANCE = 48;
const SCROLL_END_FALLBACK_MS = 1200;

export function AssistantTranscript({ ref, conversationKey, scrollable = true, agentRunning, viewportClassName, contentClassName, children }: Props) {
    const viewport = useRef<HTMLDivElement>(null);
    const content = useRef<HTMLDivElement>(null);
    const following = useRef(true);
    const pinned = useRef<{ element: HTMLElement; top: number; until: number } | null>(null);
    const [awayFromLatest, setAwayFromLatest] = useState(false);
    const jumping = useRef(false);
    const jumpTimer = useRef<number>(undefined);

    const syncPosition = useCallback((element: HTMLDivElement) => {
        following.current = element.scrollHeight - element.clientHeight - element.scrollTop < FOLLOW_DISTANCE;
        setAwayFromLatest(!following.current);
    }, []);

    const jumpToLatest = useCallback(() => {
        window.clearTimeout(jumpTimer.current);
        jumping.current = false;
        pinned.current = null;
        following.current = true;
        setAwayFromLatest(false);
        const element = viewport.current;
        if (element) element.scrollTo({ top: element.scrollHeight, behavior: "instant" });
    }, []);

    const finishJump = () => {
        if (jumping.current) jumpToLatest();
    };

    const startJump = () => {
        const element = viewport.current;
        if (!element || jumping.current) return;
        element.focus({ preventScroll: true });
        if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
            jumpToLatest();
            return;
        }
        pinned.current = null;
        jumping.current = true;
        element.scrollTo({ top: element.scrollHeight, behavior: "smooth" });
        // 兼容未触发 scrollend 的 WebView。
        jumpTimer.current = window.setTimeout(finishJump, SCROLL_END_FALLBACK_MS);
    };

    const cancelJump = () => {
        const element = viewport.current;
        if (!element || !jumping.current) return;
        window.clearTimeout(jumpTimer.current);
        jumping.current = false;
        element.scrollTo({ top: element.scrollTop, behavior: "instant" });
        syncPosition(element);
    };

    useImperativeHandle(ref, () => ({
        jumpToLatest,
        pauseFollowing: () => { following.current = false; },
        getViewport: () => viewport.current,
    }), [jumpToLatest]);

    useLayoutEffect(() => {
        jumpToLatest();
        return () => window.clearTimeout(jumpTimer.current);
    }, [conversationKey, scrollable, jumpToLatest]);

    useLayoutEffect(() => {
        const element = viewport.current, thread = content.current;
        if (!scrollable || !element || !thread) return;
        const observer = new ResizeObserver(() => {
            if (jumping.current) return;
            const pin = pinned.current;
            if (pin && thread.contains(pin.element) && performance.now() < pin.until) {
                element.scrollTop += pin.element.getBoundingClientRect().top - pin.top;
                syncPosition(element);
                return;
            }
            pinned.current = null;
            if (following.current) element.scrollTop = element.scrollHeight;
            else syncPosition(element);
        });
        observer.observe(element);
        observer.observe(thread);
        return () => observer.disconnect();
    }, [scrollable, syncPosition]);

    // 展开或收起处理过程时，保持被操作的标题在原位，直到折叠动画结束。
    const pinDisclosure = ({ target }: { target: EventTarget }) => {
        const head = target instanceof Element ? target.closest<HTMLElement>(".assistant-process-head[aria-expanded]") : null;
        if (head) pinned.current = { element: head, top: head.getBoundingClientRect().top, until: performance.now() + 500 };
    };

    return <div className="assistant-transcript" data-scrollable={scrollable}>
        <div ref={viewport} className={`assistant-transcript-viewport ${viewportClassName}`}
            role={scrollable ? "region" : undefined} aria-label={scrollable ? "对话记录" : undefined} tabIndex={scrollable ? -1 : undefined}
            data-canvas-wheel-scroll onScroll={scrollable ? event => { if (!jumping.current) syncPosition(event.currentTarget); } : undefined}
            onScrollEnd={finishJump} onWheel={cancelJump} onPointerDown={cancelJump}
            onClickCapture={pinDisclosure} onKeyDownCapture={event => {
                if (event.key === "Enter" || event.key === " ") pinDisclosure(event);
                if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) cancelJump();
            }}>
            <div ref={content} className={contentClassName}>{children}</div>
        </div>
        {scrollable && awayFromLatest && <button className="assistant-transcript-jump" type="button" aria-label="回到底部" onClick={startJump}>
            {agentRunning ? <span className="assistant-transcript-jump-dots" aria-hidden="true"><i /><i /><i /></span>
                : <ArrowDown size={16} aria-hidden="true" />}
        </button>}
    </div>;
}
