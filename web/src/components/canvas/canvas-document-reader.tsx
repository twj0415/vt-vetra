import { useLayoutEffect, useRef, useState } from "react";
import { App, Button, Input } from "antd";
import { Check, ChevronDown, ChevronUp, Copy, Download, Maximize, Minimize, Pencil, Search } from "lucide-react";
import copy from "copy-to-clipboard";
import { AIMessageMarkdown } from "@/components/ai/ai-message-markdown";
import { AppModal } from "@/components/ui/product/app-modal";
import { saveOwnedOrBrowserBlob } from "@/services/desktop-media-save";
import { getErrorMessage } from "@/lib/errors";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

type Props = {
    node: CanvasNodeData;
    source: string;
    readOnly: boolean;
    scrollPositions: Map<string, number>;
    onClose: () => void;
    onSave: (value: string) => void;
};

export function CanvasDocumentReader({ node, source, readOnly, scrollPositions, onClose, onSave }: Props) {
    const { message } = App.useApp();
    const [edit, setEdit] = useState(() => !source && !readOnly ? { original: source, value: source } : null);
    const [fullscreen, setFullscreen] = useState(false);
    const [pendingExit, setPendingExit] = useState<"read" | "close" | null>(null);
    const editor = useRef<HTMLTextAreaElement>(null);
    const [query, setQuery] = useState("");
    const [index, setIndex] = useState(0);
    const [matches, setMatches] = useState<Range[]>([]);
    const [headings, setHeadings] = useState<HTMLElement[]>([]);
    const body = useRef<HTMLDivElement>(null);
    const [scroll, setScroll] = useState<HTMLDivElement | null>(null);
    const search = useRef<import("antd").InputRef>(null);
    const reading = !edit;
    const markdown = node.type === CanvasNodeType.Markdown;
    const dirty = edit && edit.value !== edit.original;
    const changed = edit && edit.original !== source;

    useLayoutEffect(() => {
        if (!reading || !body.current || !scroll) return;
        const viewport = scroll;
        const updateHeadings = () => {
            const next = Array.from(body.current?.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6") || []);
            setHeadings(current => current.length === next.length && current.every((heading, i) => heading === next[i]) ? current : next);
        };
        updateHeadings();
        const observer = new MutationObserver(updateHeadings);
        observer.observe(body.current, { childList: true, subtree: true });
        viewport.scrollTop = scrollPositions.get(node.id) || 0;
        return () => {
            observer.disconnect();
            if (viewport.isConnected) scrollPositions.set(node.id, viewport.scrollTop);
        };
    }, [node.id, reading, scroll, scrollPositions, source]);

    useLayoutEffect(() => {
        const found: Range[] = [];
        if (body.current && query.trim()) {
            const walker = document.createTreeWalker(body.current, NodeFilter.SHOW_TEXT);
            const needle = query.toLowerCase();
            for (let text = walker.nextNode(); text; text = walker.nextNode()) {
                const value = text.textContent || "";
                const lower = value.toLowerCase();
                for (let start = lower.indexOf(needle); start >= 0; start = lower.indexOf(needle, start + needle.length)) {
                    if (start + needle.length > value.length) break;
                    const range = new Range();
                    range.setStart(text, start);
                    range.setEnd(text, start + needle.length);
                    found.push(range);
                }
            }
        }
        setIndex(0);
        setMatches(found);
    }, [source, query, reading, headings, scroll]);

    useLayoutEffect(() => {
        const current = matches[index];
        const viewport = scroll;
        if (!current || !viewport || !current.startContainer.isConnected) return;
        viewport.scrollTop += current.getBoundingClientRect().top - viewport.getBoundingClientRect().top - viewport.clientHeight / 3;
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(current);
        return () => { if (selection?.rangeCount && selection.getRangeAt(0) === current) selection.removeAllRanges(); };
    }, [matches, index, scroll]);

    function exit(action: "read" | "close") {
        if (dirty && !pendingExit) { setPendingExit(action); return; }
        setPendingExit(null);
        if (action === "close") onClose();
        else setEdit(null);
    }
    function resumeEditing() {
        setPendingExit(null);
        editor.current?.focus();
    }
    function save() {
        if (!edit || changed || readOnly || pendingExit) return;
        if (dirty) onSave(edit.value);
        setEdit(null);
    }
    async function download() {
        try {
            const extension = markdown ? "md" : "txt";
            await saveOwnedOrBrowserBlob(`${node.title.replace(/\.(md|markdown|txt)$/i, "")}.${extension}`, new Blob([source], { type: markdown ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8" }));
        } catch (error) { message.error(getErrorMessage(error, "导出失败")); }
    }
    const turn = (step: number) => { if (matches.length) setIndex(value => (value + step + matches.length) % matches.length); };
    const fullscreenLabel = fullscreen ? "退出全屏" : "全屏阅读";
    return <AppModal flush open centered={!fullscreen} width={fullscreen ? "100vw" : "min(1160px, 94vw)"}
        style={fullscreen ? { top: 0, margin: 0, paddingBottom: 0, maxWidth: "100vw" } : undefined}
        styles={fullscreen ? { container: { borderRadius: 0, border: 0 } } : undefined}
        title={null} footer={null} onCancel={event => {
            if (pendingExit) return resumeEditing();
            if ("key" in event && event.key === "Escape") {
                if (edit) return exit("read");
                if (fullscreen) return setFullscreen(false);
            }
            exit("close");
        }}>
        <div className={`flex min-h-0 flex-col ${fullscreen ? "h-dvh" : "h-[86vh]"}`} data-canvas-no-zoom onKeyDown={event => {
            if (event.nativeEvent.isComposing) { event.stopPropagation(); return; }
            if (!(event.ctrlKey || event.metaKey)) return;
            if (event.key.toLowerCase() === "f" && reading) { event.preventDefault(); search.current?.focus(); }
            if (event.key.toLowerCase() === "s" && edit) { event.preventDefault(); save(); }
        }}>
            <header className="flex flex-wrap items-center gap-2 border-b border-foreground/10 py-3 pl-5 pr-14">
                <h2 className="min-w-28 flex-1 truncate text-base font-semibold" title={node.title}>{node.title}</h2>
                {reading && <>
                    <Input ref={search} prefix={<Search className="size-4 opacity-50" />} className="max-w-52" allowClear placeholder="查找正文" value={query} onChange={e => setQuery(e.target.value)} onPressEnter={event => turn(event.shiftKey ? -1 : 1)} suffix={query && <span className="text-xs opacity-65">{matches.length ? index + 1 : 0}/{matches.length}</span>} />
                    {query && <><Button aria-label="上一个结果" disabled={!matches.length} icon={<ChevronUp size={15} />} onClick={() => turn(-1)} /><Button aria-label="下一个结果" disabled={!matches.length} icon={<ChevronDown size={15} />} onClick={() => turn(1)} /></>}
                    <Button aria-label="复制原文" title="复制原文" icon={<Copy size={15} />} onClick={async () => await copy(source) ? message.success("已复制原文") : message.warning("请选中正文后复制")} />
                    <Button aria-label="导出文档" title="导出文档" icon={<Download size={15} />} onClick={download} />
                    {!readOnly && <Button icon={<Pencil size={14} />} onClick={() => setEdit({ original: source, value: source })}>编辑</Button>}
                </>}
                {pendingExit && <>
                    <span role="alert">放弃未保存的修改？</span>
                    <Button autoFocus onClick={resumeEditing}>继续编辑</Button>
                    <Button danger onClick={() => exit(pendingExit)}>放弃修改</Button>
                </>}
                {edit && !pendingExit && <><Button onClick={() => exit("read")}>取消编辑</Button><Button type="primary" disabled={Boolean(changed || readOnly)} icon={<Check size={15} />} onClick={save}>保存</Button></>}
                <Button aria-label={fullscreenLabel} title={fullscreenLabel} aria-pressed={fullscreen}
                    icon={fullscreen ? <Minimize size={15} /> : <Maximize size={15} />} onClick={() => setFullscreen(value => !value)} />
            </header>
            {changed && <div role="alert" className="px-5 pt-2 text-sm text-destructive">原稿已更新，请保留编辑内容并返回最新原稿后再操作。</div>}
            {edit && <textarea ref={editor} autoFocus aria-label="文档正文" className="mx-auto min-h-0 w-full max-w-4xl flex-1 resize-none overflow-y-auto bg-transparent p-7 font-mono text-base leading-7 outline-none" value={edit.value} readOnly={readOnly || Boolean(pendingExit)} onChange={event => setEdit({ ...edit, value: event.target.value })} />}
            {reading && <div className="flex min-h-0 flex-1">
                {headings.length > 1 && <nav aria-label="文档目录" className="thin-scrollbar hidden w-60 shrink-0 overflow-auto border-r border-foreground/10 p-3 md:block">
                    {headings.map((heading, i) => <button type="button" key={i} className="block w-full truncate rounded-[var(--r-sm)] px-2 py-2 text-left text-sm hover:bg-foreground/5 focus-visible:outline-2" title={heading.innerText} onClick={() => heading.scrollIntoView({ block: "start" })}>{heading.innerText}</button>)}
                </nav>}
                <div ref={setScroll} data-canvas-wheel-scroll className="thin-scrollbar min-w-0 flex-1 overflow-auto overscroll-contain" onScroll={event => scrollPositions.set(node.id, event.currentTarget.scrollTop)}>
                    <article ref={body} className="mx-auto max-w-4xl select-text px-6 py-8 text-base leading-8 md:px-12 [&_h2]:scroll-mt-6 [&_h3]:scroll-mt-6 [&_h4]:scroll-mt-6">
                        {markdown ? <AIMessageMarkdown>{source}</AIMessageMarkdown> : <div className="whitespace-pre-wrap break-words">{source}</div>}
                    </article>
                </div>
            </div>}
            <footer className="border-t border-foreground/10 px-5 py-2 text-xs opacity-65">{(edit?.value ?? source).length.toLocaleString()} 字{!node.metadata?.content && source && markdown ? " · 引用上游内容，编辑后将保存为本节点正文" : ""}</footer>
        </div>
    </AppModal>;
}
