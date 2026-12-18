import { useEffect, useRef } from "react";
import { captureUserScope, userScopeMatches } from "@/lib/user-scope-guard";
import { http } from "@/services/api/request";
import { isTauriWorkspaceDocument } from "@/services/desktop/tauri-runtime";

type ViewState = {
    conversationId: string;
    busy: boolean;
    loading: boolean;
    mode: string;
    open: (id: string) => Promise<void>;
};

type ViewRequest = { ticket?: string; conversationId: string; open: boolean; screenshot: boolean };
const privateNodes = "input,textarea,select,[contenteditable],.creation-title-editor,[class*=thinking],[class*=reasoning],img,video,audio,canvas,iframe,object,embed,script,style,link";

function inspect(root: HTMLElement, state: ViewState) {
    const page = root.getBoundingClientRect();
    const scroll = root.querySelector<HTMLElement>(".creation-chat-scroll");
    const controls = Array.from(root.querySelectorAll<HTMLElement>("button,[role=button],[role=tab]")).flatMap(element => {
        const rect = element.getBoundingClientRect();
        if (!rect.width || !rect.height || element.closest(privateNodes) || !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return [];
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        if (rect.bottom < page.top || rect.top > page.bottom) return [];
        const label = element.closest(".creation-mode-tabs") ? element.innerText : element.getAttribute("aria-label") || element.title || (element.closest(".creation-chat-input") ? "" : element.innerText);
        return [{ label: label.slice(0, 80), disabled: element.matches(":disabled,[aria-disabled=true]"), hit: element.contains(hit),
            rect: [rect.left - page.left, rect.top - page.top, rect.width, rect.height].map(Math.round) }];
    });
    const replyParagraphs = Array.from(root.querySelectorAll<HTMLElement>(".creation-chat-answer .ai-message-markdown-paragraph")).filter(element => {
        const rect = element.getBoundingClientRect();
        return rect.bottom > page.top && rect.top < page.bottom && rect.height > 0;
    }).slice(0, 20).map(element => ({
        sourceLines: (element.textContent || "").split("\n").length,
        visibleLines: element.innerText.split("\n").length,
        height: Math.round(element.getBoundingClientRect().height),
    }));
    return {
        conversationId: state.conversationId, mode: state.mode, busy: state.busy, loading: state.loading,
        theme: document.documentElement.classList.contains("dark") ? "dark" : "light",
        width: root.clientWidth, height: root.clientHeight, turns: root.querySelectorAll(".creation-chat-turn").length,
        scroll: scroll && { top: scroll.scrollTop, height: scroll.clientHeight, total: scroll.scrollHeight, overflowX: scroll.scrollWidth - scroll.clientWidth },
        controls: controls.slice(0, 100), replyParagraphs,
    };
}

// Serialize a detached, URL-free copy. Keep the measured space of masked and
// offscreen turns so text wrapping and the transcript scroll offset survive.
async function preview(root: HTMLElement) {
    const { width, height, left, top } = root.getBoundingClientRect();
    if (!width || !height) throw new Error("empty_view");
    const viewport = root.querySelector(".creation-chat-scroll")?.getBoundingClientRect();
    let remaining = 1800;
    function copy(element: Element): Element {
        const rect = element.getBoundingClientRect();
        const outside = viewport && element.matches(".creation-chat-turn") && (rect.bottom < viewport.top || rect.top > viewport.bottom);
        if (outside || --remaining < 0 || element.matches(privateNodes)) {
            const mask = document.createElement("div");
            mask.style.cssText = `flex:none;width:${rect.width}px;height:${rect.height}px;`;
            return mask;
        }
        const clone = element.namespaceURI === "http://www.w3.org/2000/svg"
            ? document.createElementNS(element.namespaceURI, element.localName) : document.createElement(element.localName);
        for (const name of ["viewBox", "d", "points", "cx", "cy", "r", "x1", "y1", "x2", "y2"]) {
            const value = element.getAttribute(name);
            if (value) clone.setAttribute(name, value);
        }
        const style = getComputedStyle(element);
        for (const name of Array.from(style)) {
            if (name.startsWith("--") || name.startsWith("animation") || name.startsWith("transition") || name === "content") continue;
            const value = style.getPropertyValue(name);
            if (!/url\(|image-set\(/i.test(value)) clone.style.setProperty(name, value);
        }
        if (element.matches(".creation-chat-scroll")) clone.style.overflow = "hidden";
        if (element === root || element.matches(".creation-chat-input,.creation-chat-scroll")) {
            Object.assign(clone.style, { position: "absolute", margin: "0", inset: "auto", left: `${rect.left - left}px`, top: `${rect.top - top}px`,
                boxSizing: "border-box", width: `${rect.width}px`, height: `${rect.height}px` });
        }
        if (element.parentElement?.scrollTop) clone.style.translate = `0 -${element.parentElement.scrollTop}px`;
        for (const node of element.childNodes) {
            if (node instanceof Element) clone.append(copy(node));
            else if (node instanceof Text && (!element.closest(".creation-chat-input") || element.closest(".creation-mode-tabs"))) clone.append(node.data);
        }
        return clone;
    }
    const html = new XMLSerializer().serializeToString(copy(root));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%">${html}</foreignObject></svg>`;
    const image = new Image();
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1600 / width, 1200 / height);
    canvas.width = width * scale;
    canvas.height = height * scale;
    const context = canvas.getContext("2d")!;
    context.fillStyle = getComputedStyle(document.body).backgroundColor;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.85).split(",")[1];
}

export function useCreationView(accountId: string, state: ViewState) {
    const current = useRef(state);
    current.current = state;
    useEffect(() => {
        if (!import.meta.env.DEV || !accountId || !isTauriWorkspaceDocument()) return;
        const expectedScope = captureUserScope();
        const controller = new AbortController();
        const options = { signal: controller.signal, expectedScope };
        const available = () => !controller.signal.aborted && userScopeMatches(expectedScope);
        async function execute(request: ViewRequest) {
            const view = current.current;
            if (request.open) {
                await view.open(request.conversationId);
                return { conversationId: request.conversationId, requested: true };
            }
            const root = document.querySelector<HTMLElement>(".creation-chat");
            if (!root || (request.conversationId && request.conversationId !== view.conversationId)) return { error: true };
            const result = inspect(root, view);
            if (!request.screenshot) return result;
            try { return { ...result, image: await preview(root) }; }
            catch { return { ...result, previewUnavailable: true }; }
        }
        async function listen() {
            while (available()) {
                try {
                    const request = await http.get<ViewRequest>("/desktop/creation-view/next", options);
                    if (!available() || !request.ticket) continue;
                    const result = await execute(request).catch(() => ({ error: true }));
                    if (available()) await http.post(`/desktop/creation-view/reply/${request.ticket}`, result, options);
                } catch {
                    if (available()) await new Promise(resolve => window.setTimeout(resolve, 2000));
                }
            }
        }
        void listen();
        return () => controller.abort();
    }, [accountId]);
}
