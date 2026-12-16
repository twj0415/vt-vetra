import { useState, type ReactNode, type RefObject } from "react";
import { Dropdown, Popover, Segmented, Slider, Tooltip, type MenuProps } from "antd";
import { ArrowUpFromLine, Check, ChevronDown, ChevronsDownUp, ChevronsUpDown, Ellipsis, Expand, Grid3X3, LoaderCircle, Maximize, Palette, RotateCcw, Trash2, Ungroup } from "lucide-react";

import { CanvasSelectionToolbar } from "@/components/canvas/canvas-workspace-overlays";
import { isCanvasGroup, isFrameNode } from "@/lib/canvas/canvas-frame";
import type { CanvasArrangementSpacing } from "@/lib/canvas/canvas-layout";
import { readToolbarPrefs, resolveToolbarTools, type ToolCategory, type ToolContext, type ToolbarHandlers } from "@/lib/canvas/tool-registry";
import type { CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";

type Background = NonNullable<CanvasNodeMetadata["frame"]>["background"];
type Props = Pick<ToolbarHandlers, "onArrange" | "onCreateStoryboard" | "onCreateReferenceGroup" | "onBatchConnect" | "onMergeVideos" | "onAskAssistant" | "onGroup" | "onDuplicateSelection" | "onSaveSelection" | "onDownloadSelection"> & {
    anchorRef: RefObject<HTMLDivElement | null>;
    containerRef: RefObject<HTMLDivElement | null>;
    nodes: CanvasNodeData[];
    group: CanvasNodeData | null;
    selectedVideoCount: number;
    mergingVideos: boolean;
    savingSelection: boolean;
    isProjectLinked?: boolean;
    onChangeBackground: (background: Background) => void;
    onOpenGroup: (group: CanvasNodeData) => void;
    onToggleGroup: () => void;
    onUngroup: () => void;
    onDetach?: () => void;
    onFitGroup: () => void;
    onDeleteGroup: () => void;
};

const groupColors = [
    ["灰色", "#9096A2"], ["红色", "#EF6262"], ["橙色", "#F49345"], ["黄色", "#E3B532"],
    ["绿色", "#3AB47C"], ["青色", "#28B9C9"], ["蓝色", "#568AFF"], ["紫色", "#9966ED"],
];

function GroupBackground({ value, onChange }: { value: Background; onChange: Props["onChangeBackground"] }) {
    const [opacity, setOpacity] = useState(value?.opacity ?? 15);
    const color = value?.color ?? groupColors[6][1];
    return (
        <div className="w-56 space-y-3" data-canvas-no-zoom onKeyDown={(event) => event.stopPropagation()}>
            <div className="flex items-center justify-between">
                <strong>分组背景</strong>
                <button type="button" className="flex items-center gap-1 text-xs" onClick={() => { setOpacity(15); onChange(undefined); }}>
                    <RotateCcw size={13} />恢复默认
                </button>
            </div>
            <div className="flex justify-between">
                {groupColors.map(([name, hex]) => (
                    <button key={hex} type="button" aria-label={name} aria-pressed={value?.color === hex}
                        className="grid size-6 place-items-center rounded-full" style={{ backgroundColor: hex }}
                        onClick={() => onChange({ color: hex, opacity })}>
                        {value?.color === hex && <Check size={15} />}
                    </button>
                ))}
            </div>
            <label className="flex items-center justify-between">自定义颜色
                <input type="color" value={color} className="h-6 w-9 cursor-pointer" onChange={(event) => onChange({ color: event.target.value, opacity })} />
            </label>
            <div className="flex items-center gap-3">不透明度
                <Slider className="flex-1" aria-label="背景不透明度" value={opacity} onChange={setOpacity} onChangeComplete={(next) => onChange({ color, opacity: next })} />
                <span className="tabular-nums">{opacity}%</span>
            </div>
        </div>
    );
}

function CommandMenu({ label, icon, items, spacingControl }: { label: string; icon: ReactNode; items: MenuProps["items"]; spacingControl?: ReactNode }) {
    if (!items?.length) return null;
    return (
        <Dropdown trigger={["click"]} placement="bottomLeft" menu={{ items }} destroyOnHidden autoFocus
            popupRender={(menu) => <div className={spacingControl ? "canvas-arrangement-menu thin-scrollbar" : undefined} data-canvas-no-zoom data-canvas-wheel-scroll
                onKeyDown={(event) => event.stopPropagation()}>{menu}{spacingControl}</div>}>
            <button type="button" aria-label={label} aria-haspopup="menu">
                {icon}{spacingControl && <><span>{label}</span><ChevronDown size={13} /></>}
            </button>
        </Dropdown>
    );
}

export function CanvasProjectSelectionToolbar(props: Props) {
    const { anchorRef, containerRef, nodes, group, mergingVideos, selectedVideoCount } = props;
    const [spacing, setSpacing] = useState<CanvasArrangementSpacing>("standard");
    const locked = group?.metadata?.locked || nodes.some((node) => node.metadata?.locked);
    const collapsed = group?.metadata?.frame?.collapsed;
    const ctx: ToolContext = {
        selectedCount: nodes.length,
        selectedNodeTypes: new Set(nodes.map((node) => node.type)),
        selectedVideoCount,
        arrangementSpacing: spacing,
        canvasTool: "move",
        workspaceMode: "professional",
        isProjectLinked: Boolean(props.isProjectLinked),
        canUndo: false,
        canRedo: false,
        extractingVideoFrames: false,
        extractingAudio: false,
        trimmingVideo: false,
        mergingVideos,
        addPanelOpen: false,
        appearancePanelOpen: false,
        settingsPanelOpen: false,
        handlers: props as Partial<ToolbarHandlers> as ToolbarHandlers,
    };
    const tools = resolveToolbarTools("selection", ctx, readToolbarPrefs("selection"));
    const commands = tools.map((tool) => ({
        key: tool.id,
        category: tool.category,
        label: typeof tool.label === "function" ? tool.label(ctx) : tool.label,
        icon: typeof tool.icon === "function" ? tool.icon(ctx) : tool.icon,
        disabled: tool.disabled?.(ctx),
        onClick: () => tool.run(ctx),
    }));
    const canGroup = !group && !locked && nodes.length > 1 && nodes.every((node) => !node.parentId && !isFrameNode(node));
    const editableGroup = isCanvasGroup(group) && !group?.metadata?.locked;
    const canArrange = !locked && nodes.length >= 2;
    const arrangements = commands.filter(command => command.category === "arrange")
        .map(({ key, label, icon, disabled, onClick }) => ({ key, label, icon, disabled, onClick }));
    const canCreateSpecialGroup = canGroup && nodes.every(node => node.metadata?.content);
    const more: MenuProps["items"] = commands.filter(command => command.category === "layout" || (canCreateSpecialGroup && command.category === "create" && command.key !== "selection-group"))
        .map(({ key, label, icon, disabled, onClick }) => ({ key, label, icon, disabled, onClick }));
    if (editableGroup) {
        if (!collapsed && nodes.length) more.push({ key: "fit", icon: <Maximize />, label: "适应组内内容", onClick: props.onFitGroup });
        more.push({ key: "delete", danger: true, icon: <Trash2 />, label: "删除分组及内容", disabled: locked, onClick: props.onDeleteGroup });
    }
    const buttons = (category: ToolCategory) => commands.filter(command => command.category === category && (category !== "create" || command.key === "selection-group")).map((command) => {
        const saving = command.key === "selection-save" && props.savingSelection;
        return (
            <Tooltip key={command.key} title={command.label} mouseEnterDelay={0.5}>
                <button type="button" aria-label={command.label} disabled={command.disabled || saving} onClick={command.onClick}>
                    {saving ? <LoaderCircle className="motion-safe:animate-spin" /> : command.icon}<span>{command.label}</span>
                </button>
            </Tooltip>
        );
    });
    return (
        <CanvasSelectionToolbar anchorRef={anchorRef} containerRef={containerRef} count={group ? 1 : nodes.length}>
            <div className="canvas-selection-commands" role="group" aria-label={group ? "分组工具" : "多选节点布局工具"} data-canvas-wheel-scroll>
                {canArrange && <CommandMenu label="排列" icon={<Grid3X3 />} items={arrangements} spacingControl={
                    <div className="canvas-arrangement-spacing">
                        <Segmented<CanvasArrangementSpacing> block size="small" aria-label="排列间距" value={spacing} onChange={setSpacing}
                            options={[{ value: "compact", label: "紧凑" }, { value: "standard", label: "标准" }, { value: "wide", label: "宽松" }]} />
                    </div>
                } />}
                {canGroup && buttons("create")}
                {group && editableGroup && (
                    <Popover trigger="click" placement="bottom" destroyOnHidden content={<GroupBackground value={group.metadata?.frame?.background} onChange={props.onChangeBackground} />}>
                        <button type="button" aria-label="背景色"><Palette style={{ color: group.metadata?.frame?.background?.color }} />背景色</button>
                    </Popover>
                )}
                {buttons("selection")}
                {props.onDetach && <button type="button" onClick={props.onDetach}><ArrowUpFromLine />移出分组</button>}
                {editableGroup && <>
                    <button type="button" onClick={props.onToggleGroup}>{collapsed ? <ChevronsUpDown /> : <ChevronsDownUp />}{collapsed ? "展开" : "折叠"}</button>
                    <button type="button" onClick={props.onUngroup}><Ungroup />取消打组</button>
                </>}
                {!group && buttons("resource")}
                {group && <Tooltip title="查看组内容">
                    <button type="button" aria-label="查看组内容" onClick={() => props.onOpenGroup(group)}><Expand /></button>
                </Tooltip>}
                <CommandMenu label="更多操作" icon={<Ellipsis />} items={more} />
            </div>
        </CanvasSelectionToolbar>
    );
}
