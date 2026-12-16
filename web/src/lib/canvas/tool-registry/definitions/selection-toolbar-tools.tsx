import { Columns3, Copy, Download, Film, FolderPlus, FolderTree, Grid3X3, Group, LayoutTemplate, Link2, LoaderCircle, Rows3, Sparkles, Workflow } from "lucide-react";
import { registerToolbarTools, type ToolContext, type ToolDefinition } from "@/lib/canvas/tool-registry";
import { CanvasNodeType } from "@/types/canvas";

const commands: Omit<ToolDefinition, "toolbar" | "defaultVisible" | "defaultOrder">[] = [
    ...([
        ["grid", "宫格排列", Grid3X3], ["row", "水平排列", Columns3],
        ["column", "垂直排列", Rows3], ["flow", "按连线整理", Workflow],
    ] as const).map(([arrangement, label, Icon]) => ({
        id: `selection-arrange-${arrangement}`, category: "arrange" as const, label, icon: <Icon />,
        run: (ctx: ToolContext) => ctx.handlers.onArrange(arrangement, ctx.arrangementSpacing),
    })),
    {
        id: "selection-ask-assistant", category: "selection", label: "问助手", icon: <Sparkles />,
        applicable: (ctx) => Boolean(ctx.handlers.onAskAssistant), run: (ctx) => ctx.handlers.onAskAssistant?.(),
    },
    {
        id: "selection-save", category: "selection", label: ctx => ctx.isProjectLinked ? "加入作品资产" : "加入我的素材", icon: <FolderPlus />,
        applicable: (ctx) => Boolean(ctx.handlers.onSaveSelection), run: (ctx) => ctx.handlers.onSaveSelection?.(),
    },
    {
        id: "selection-duplicate", category: "selection", label: "创建副本", icon: <Copy />,
        run: (ctx) => ctx.handlers.onDuplicateSelection?.(),
    },
    {
        id: "selection-group", category: "create", label: "打组", icon: <Group />,
        run: (ctx) => ctx.handlers.onGroup?.(),
    },
    {
        id: "selection-create-reference-group", category: "create", label: "创建引用组", icon: <FolderTree />,
        applicable: (ctx) => ctx.selectedCount >= 2 && [...ctx.selectedNodeTypes].every((type) => type === CanvasNodeType.Image || type === CanvasNodeType.Video),
        run: (ctx) => ctx.handlers.onCreateReferenceGroup(),
    },
    {
        id: "selection-create-storyboard", category: "create", label: "创建分镜组", icon: <LayoutTemplate />,
        applicable: (ctx) => ctx.selectedNodeTypes.size === 1 && ctx.selectedNodeTypes.has(CanvasNodeType.Image),
        run: (ctx) => ctx.handlers.onCreateStoryboard(),
    },
    {
        id: "selection-download", category: "resource", label: "下载", icon: <Download />,
        applicable: (ctx) => Boolean(ctx.handlers.onDownloadSelection), run: (ctx) => ctx.handlers.onDownloadSelection?.(),
    },
    {
        id: "selection-batch-connect", category: "resource", label: "批量连接", icon: <Link2 />,
        applicable: (ctx) => !ctx.selectedNodeTypes.has(CanvasNodeType.Frame), run: (ctx) => ctx.handlers.onBatchConnect(),
    },
    {
        id: "selection-merge-videos", category: "layout", label: (ctx) => `合并选中视频（${ctx.selectedVideoCount}）`,
        icon: (ctx) => ctx.mergingVideos ? <LoaderCircle className="animate-spin" /> : <Film />,
        applicable: (ctx) => ctx.selectedVideoCount >= 2, disabled: (ctx) => ctx.mergingVideos,
        run: (ctx) => ctx.handlers.onMergeVideos(),
    },
];

export const selectionToolbarTools: ToolDefinition[] = commands.map((tool, index) => ({
    ...tool, toolbar: "selection", defaultVisible: true, defaultOrder: index,
}));

registerToolbarTools(selectionToolbarTools);
