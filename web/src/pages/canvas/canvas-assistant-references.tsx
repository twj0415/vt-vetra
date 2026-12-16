import { Button, Input, Popover, Tooltip } from "antd";
import { ChevronDown, FileText, Folder, ImageIcon, Music2, Video, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { ReferencePreview } from "@/components/canvas/canvas-resource-mention-textarea";
import { useResolvedCanvasResourceReferences } from "@/components/canvas/use-resolved-canvas-resource-references";
import { canvasNodeMentionToken, type CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import type { AssistantReferenceLabel } from "@/services/api/agent-assistant";

export type MessageReferences = ReadonlyMap<string, CanvasResourceReference>;
export type ReferenceItem = {
    key: string;
    title: string;
    kind: string;
    preview: ReactNode;
    chip: ReactNode;
    issue?: string;
};

const kinds: Record<string, string> = { image: "图片", video: "视频", audio: "音频", file: "文件", frame: "分组", character: "角色", script: "分镜", text: "文本" };
const icons: Record<string, typeof FileText> = { frame: Folder, image: ImageIcon, video: Video, audio: Music2 };

function NodePreview({ reference }: { reference: CanvasResourceReference }) {
    const [resolved] = useResolvedCanvasResourceReferences([reference]);
    return <div className="assistant-attachment-expanded">
        <span className="assistant-attachment-expanded-name">{reference.title || reference.label}</span>
        {reference.kind !== "text" && resolved.previewUrl ? <img src={resolved.previewUrl} alt={reference.title || reference.label} /> : null}
        {reference.kind === "text" && reference.text && <span className="line-clamp-4 max-w-64 whitespace-pre-wrap break-words text-xs">{reference.text}</span>}
    </div>;
}

export function canvasReferenceItem(token: string, references?: MessageReferences, options: {
    label?: AssistantReferenceLabel;
    onLocate?: (ids: string[]) => void;
    onRemove?: () => void;
    onSelectMembers?: (ids: string[]) => void;
} = {}): ReferenceItem {
    const reference = references?.get(token);
    const { label, onLocate, onRemove, onSelectMembers } = options;
    const isNode = token.startsWith("@[node:");
    const memberCount = label?.memberCount ?? reference?.memberCount;
    const kind = memberCount != null ? "frame" : reference?.sourceType === "script" ? "script" : reference?.kind || label?.kind || "text";
    const title = label?.title || reference?.title || reference?.label || (isNode ? "画布节点" : "素材");
    const Icon = icons[kind] ?? FileText;
    const memberIds = reference?.memberIds;
    const covers = memberIds?.flatMap(id => {
        const member = references?.get(canvasNodeMentionToken(id));
        return member && ["image", "video", "character"].includes(member.kind) ? [member] : [];
    }).slice(0, 3);
    const preview = covers?.length ? <span className="canvas-ref-stack" aria-hidden>{covers.map(item => <span key={item.nodeId}><ReferencePreview reference={item} /></span>)}</span>
        : reference && kind !== "frame" ? <ReferencePreview reference={reference} /> : <Icon size={15} aria-hidden />;
    const locate = reference?.nodeId && onLocate ? () => onLocate([reference.nodeId]) : undefined;
    const canPreview = reference && (["image", "video", "character"].includes(reference.kind) || (kind === "text" && reference.text && reference.text !== title));
    const source = isNode ? "画布" : "资产库";
    const description = `${source} · ${title}${memberCount != null ? ` · ${memberCount} 个成员` : ""}${!reference ? " · 当前不可用" : ""}`;
    const content = <>{preview}<span className="canvas-ref-title">{title}</span></>;
    const trigger = locate || canPreview ? <button type="button" className="canvas-ref-trigger" title={description}
        aria-label={`${locate ? "定位" : "预览"} ${title}`} onClick={locate}>{content}</button>
        : <span className="canvas-ref-trigger" title={description}>{content}</span>;
    return {
        key: token, title, kind, preview,
        chip: <span className="canvas-ref-chip" data-source={source}>
            {canPreview && reference ? <Popover trigger={locate ? ["hover", "focus"] : "click"} placement="top" destroyOnHidden
                content={<NodePreview reference={reference} />}>{trigger}</Popover> : trigger}
            {onSelectMembers && memberIds?.length ? <Tooltip title="选中组内全部节点">
                <button type="button" className="canvas-ref-count" aria-label={`选中组内 ${memberIds.length} 个节点`} onClick={() => onSelectMembers(memberIds)}>{memberIds.length}</button>
            </Tooltip> : memberCount != null && <span className="canvas-ref-count">{memberCount}</span>}
            {onRemove && <Tooltip title="取消选中此节点"><Button type="text" size="small" className="canvas-ref-remove" aria-label={`移除 ${title}`} onClick={onRemove} icon={<X size={13} aria-hidden />} /></Tooltip>}
        </span>,
    };
}

export function selectedReferenceItems(ids: string[], references?: MessageReferences, options: {
    labels?: ReadonlyMap<string, AssistantReferenceLabel>;
    onLocate?: (ids: string[]) => void;
    onRemove?: (id: string) => void;
    onSelectMembers?: (ids: string[]) => void;
} = {}) {
    return ids.map(id => {
        const token = canvasNodeMentionToken(id);
        return canvasReferenceItem(token, references, { label: options.labels?.get(token), onLocate: options.onLocate, onSelectMembers: options.onSelectMembers,
            onRemove: options.onRemove ? () => options.onRemove?.(id) : undefined });
    });
}

function ReferenceList({ items }: { items: ReferenceItem[] }) {
    const [query, setQuery] = useState("");
    const [limit, setLimit] = useState(50);
    const grouped = new Map<string, ReferenceItem[]>();
    const filter = query.trim().toLowerCase();
    const searchable = items.length > 16 || query.length > 0;
    let count = 0;
    for (const item of items) {
        const group = searchable ? kinds[item.kind] || "其他" : "";
        if (!`${group} ${item.title}`.toLowerCase().includes(filter)) continue;
        if (count++ >= limit) continue;
        if (!grouped.has(group)) grouped.set(group, []);
        grouped.get(group)!.push(item);
    }
    return <div className="canvas-ref-list" data-canvas-no-zoom data-canvas-wheel-scroll>
        {searchable && <Input size="small" allowClear placeholder="搜索名称或类型" aria-label="搜索引用" value={query}
            onChange={event => { setQuery(event.target.value); setLimit(50); }} />}
        <div className="canvas-ref-scroll thin-scrollbar">
            {[...grouped].map(([name, entries]) => <div key={name} className="canvas-ref-group">
                {name && <span className="canvas-assistant-meta">{name}</span>}
                <div className="canvas-ref-items">{entries.map(item => <div className="canvas-ref-item" key={item.key}>{item.chip}</div>)}</div>
            </div>)}
            {!count && <span className="canvas-assistant-meta" role="status">没有匹配的引用</span>}
            {count > limit && <Button size="small" type="text" onClick={() => setLimit(limit + 50)}>显示更多（剩余 {count - limit}）</Button>}
        </div>
    </div>;
}

/** 按标签的实际宽度排满两行，溢出时给 +N 留出位置。 */
function twoRowCount(row: HTMLDivElement) {
    const width = row.clientWidth;
    const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
    const chips = Array.from(row.querySelectorAll<HTMLElement>(":scope > .canvas-ref-item"));
    const more = row.querySelector<HTMLElement>(":scope > .canvas-ref-more")!;
    let line = 1;
    let used = 0;
    let withMore = 0;
    for (const [index, chip] of chips.entries()) {
        const size = chip.getBoundingClientRect().width;
        if (used && used + gap + size > width) {
            if (line === 2) return withMore;
            line++;
            used = 0;
        }
        used += (used ? gap : 0) + size;
        if (line === 1 || used + gap + more.offsetWidth <= width) withMore = index + 1;
    }
    return chips.length;
}

/** 小批量直接换行；中等批量按可用宽度留出两行；大批量只挂载封面和展开后的可见页。 */
export function CanvasReferenceShelf({ items, editing = false }: { items: ReferenceItem[]; editing?: boolean }) {
    const row = useRef<HTMLDivElement>(null);
    const [capacity, setCapacity] = useState(items.length);
    const [expanded, setExpanded] = useState(false);
    const medium = items.length > 6 && items.length <= 16;
    useLayoutEffect(() => {
        const container = row.current;
        if (!medium || !container) return;
        const measure = () => setCapacity(twoRowCount(container));
        measure();
        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(measure);
        observer.observe(container);
        for (const child of container.children) observer.observe(child);
        return () => observer.disconnect();
    }, [medium, items.length]);
    if (!items.length) return null;
    const large = items.length > 16;
    const fold = medium && items.length > capacity;
    const visibleCount = fold && !expanded ? capacity : items.length;
    const hiddenIssue = !expanded && (large ? items : items.slice(visibleCount)).find(item => item.issue)?.issue;
    const singleKind = large && items.every(item => item.kind === items[0].kind);
    const totalText = singleKind && items[0].kind === "image" ? `${items.length} 张图片` : `${items.length} 项引用`;
    return <div className={`canvas-ref-shelf${editing ? " canvas-assistant-composer-attachments" : ""}`} role="group"
        aria-label={editing ? "参考附件" : "随消息发送的引用"} data-canvas-wheel-scroll>
        {large ? <>
            <button type="button" className="canvas-ref-summary" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                <span className="canvas-ref-stack" aria-hidden>{items.slice(0, 3).map(item => <span key={item.key}>{item.preview}</span>)}</span>
                {totalText}<ChevronDown size={14} aria-hidden />
            </button>
            {expanded && <ReferenceList items={items} />}
        </> : <div className="canvas-ref-items" ref={row}>
            {items.map((item, index) => <div className="canvas-ref-item" key={item.key} inert={index >= visibleCount}>{item.chip}</div>)}
            {medium && <button className="canvas-ref-more" type="button" inert={!fold} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                {expanded ? "收起" : `+${items.length - visibleCount}`}
            </button>}
        </div>}
        {hiddenIssue && <button type="button" className="canvas-ref-more" onClick={() => setExpanded(true)}>{hiddenIssue}，展开查看</button>}
    </div>;
}
