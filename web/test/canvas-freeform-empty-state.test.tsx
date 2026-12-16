import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { CanvasFreeformEmptyState } from "@/components/canvas/canvas-empty-state";
import { CanvasNodeContent } from "@/components/canvas/canvas-node-content";
import { canvasThemes } from "@/lib/canvas-theme";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { resolveAddNodeMenuCommands, type AddNodeMenuContext } from "@/lib/canvas/tool-registry";
import { createRef } from "react";

describe("vetra freeform canvas empty state", () => {
    test("keeps only the double-click hint in the center of the freeform canvas", () => {
        const markup = renderToStaticMarkup(<CanvasFreeformEmptyState />);
        expect(markup).toContain("双击画布");
        expect(markup).toContain("自由生成节点");
        expect(markup).toContain("点击可显示/隐藏画布上的连线");
        expect(markup).toContain('aria-label="关闭连线提示"');
        for (const label of ["图片生成", "视频生成", "音频生成", "剧本生成", "智能剪辑", "或让助手搭个草案"]) {
            expect(markup).not.toContain(label);
        }
        // 中心提示要让双击事件传到画布。
        expect(markup).not.toContain("data-canvas-no-zoom");
    });

    test("renders the minimal empty text node state", () => {
        const node: CanvasNodeData = { id: "text-1", type: CanvasNodeType.Text, title: "文本节点 1", position: { x: 0, y: 0 }, width: 350, height: 350, metadata: { content: "", status: "idle" } };
        const markup = renderToStaticMarkup(<CanvasNodeContent node={node} theme={canvasThemes.dark} isEditingContent={false} textareaRef={createRef<HTMLTextAreaElement>()} isBatchRoot={false} batchCount={0} batchExpanded={false} batchOpening={false} batchRecovering={false} onContentChange={() => {}} onStopEditing={() => {}} mentionReferences={[]} />);
        for (const label of ["自己编写内容", "文生视频", "图片反推提示词", "文字生音乐"]) expect(markup).not.toContain(label);
        for (const label of ["GVLM 3.1", "GVLM3.1", "6 积分", "6积分"]) expect(markup).not.toContain(label);
        expect(markup).toContain("双击编辑文字");
        expect(markup).toContain("data-canvas-browse");
        expect(markup).toContain("pointer-events-none");
        expect(markup).toContain("aria-hidden");
    });

    test("does not invent a model or price when empty text metadata names one", () => {
        const node: CanvasNodeData = { id: "text-2", type: CanvasNodeType.Text, title: "文本节点 2", position: { x: 0, y: 0 }, width: 350, height: 350, metadata: { content: "", status: "idle", model: "GVLM 3.1" } };
        const markup = renderToStaticMarkup(<CanvasNodeContent node={node} theme={canvasThemes.dark} isEditingContent={false} textareaRef={createRef<HTMLTextAreaElement>()} isBatchRoot={false} batchCount={0} batchExpanded={false} batchOpening={false} batchRecovering={false} onContentChange={() => {}} onStopEditing={() => {}} mentionReferences={[]} />);
        expect(markup).not.toContain("GVLM 3.1");
        expect(markup).not.toContain("6 积分");
    });

    test("keeps the primary add-node order and omits the developing entries", () => {
        const noop = () => {};
        const context: AddNodeMenuContext = {
            workspaceMode: "professional",
            isProjectLinked: false,
            handlers: {
                onAddText: noop, onAddImage: noop, onAddVideo: noop, onAddAudio: noop, onAddCharacter: noop,
                onAddFolder: noop, onAddDrawing: noop, onAddWorkflow: noop, onAddExtensionNode: noop,
                onChooseStyle: noop, onUpload: noop, onOpenMyAssets: noop, onOpenProjectCharacters: noop, onOpenGenerationHistory: noop,
            },
        };
        const commands = resolveAddNodeMenuCommands(context);
        expect(commands.filter((command) => command.section === "node").slice(0, 5).map((command) => command.label)).toEqual(["文本", "图片", "视频", "音频", "角色卡"]);
        const commandIds = commands.map((command) => command.id);
        expect(commandIds).not.toContain(CanvasNodeType.Script);
        expect(commandIds).toContain(CanvasNodeType.Markdown);
        for (const type of [CanvasNodeType.MediaConversion, CanvasNodeType.Frame]) {
            expect(commandIds).not.toContain(type);
        }
    });
});
