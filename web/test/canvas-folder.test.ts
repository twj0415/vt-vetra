import { describe, expect, test } from "bun:test";

import { applyFrameDrop, buildCanvasFrameDropIndex, canFolderContain, canLinkedFolderArchive, findFrameDropTarget, findFrameDropTargetFromIndex, isCanvasFolderNode, isCanvasGroup } from "@/lib/canvas/canvas-frame";
import { resolveCanvasFolderTheme, resolveCanvasFolderThemeCover } from "@/lib/canvas/canvas-folder-theme";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function folder(id: string, linked = false): CanvasNodeData {
    return {
        id,
        type: CanvasNodeType.Frame,
        title: linked ? "素材目录" : "我的文件",
        position: { x: 100, y: 100 },
        width: 360,
        height: 280,
        metadata: {
            frame: { collapsed: true, expandedWidth: 760, expandedHeight: 520 },
            folder: {
                style: "glass",
                createdAt: "2026-08-20T00:00:00.000Z",
                ...(linked ? { assetFolderId: "asset-folder", projectId: "project" } : {}),
            },
        },
    };
}

function image(id: string, content = "resource:image"): CanvasNodeData {
    return {
        id,
        type: CanvasNodeType.Image,
        title: id,
        position: { x: 150, y: 150 },
        width: 180,
        height: 120,
        metadata: { content },
    };
}

describe("canvas folders", () => {
    test("普通组、分镜组和引用组共享分组操作，文件夹、其他工作流背板和脚本各自独立", () => {
        const frame = { ...folder("group"), metadata: {} };
        expect(isCanvasGroup(frame)).toBe(true);
        expect(isCanvasGroup({ ...frame, metadata: { workflowKind: "storyboard" } })).toBe(true);
        expect(isCanvasGroup({ ...frame, metadata: { workflowKind: "reference_set" } })).toBe(true);
        expect(isCanvasGroup(folder("folder"))).toBe(false);
        expect(isCanvasGroup({ ...frame, metadata: { workflowKind: "styleboard" } })).toBe(false);
        expect(isCanvasGroup({ ...frame, type: CanvasNodeType.Script, metadata: { workflowKind: "storyboard" } })).toBe(false);
    });

    test("跨组拖动和移出只更新分组归属，保留镜号、素材引用和其他成员的顺序", () => {
        const group: CanvasNodeData = { ...folder("ref"), metadata: { workflowKind: "reference_set", referenceAssetNodeIds: ["b", "a", "c"] } };
        const storyboard: CanvasNodeData = { ...folder("shots"), metadata: { workflowKind: "storyboard" } };
        const shot = image("a");
        shot.metadata = { ...shot.metadata, workflowKind: "shot", shotIndex: 3, referenceAssetNodeIds: ["ref-image"] };
        const ids = new Set([shot.id]);
        const grouped = applyFrameDrop([group, storyboard, shot], ids, group.id);
        expect(grouped[2].metadata?.referenceSetId).toBe(group.id);
        const moved = applyFrameDrop(grouped, ids, storyboard.id);
        expect(moved[0].metadata?.referenceAssetNodeIds).toEqual(["b", "c"]);
        expect(moved[2]).toEqual({ ...shot, parentId: storyboard.id });
        expect(applyFrameDrop(moved, ids, null)[2]).toEqual(shot);
    });

    test("普通分组能容纳混合节点，拖入和移出保留颜色、位置和原始内容", () => {
        const frame = folder("group");
        const background = { color: "#568AFF", opacity: 30 };
        frame.metadata = { frame: { collapsed: false, expandedWidth: frame.width, expandedHeight: frame.height, background } };
        const members = [CanvasNodeType.Audio, CanvasNodeType.Text, CanvasNodeType.Image, CanvasNodeType.Video].map((type) => ({
            id: type, title: type, type, width: 100, height: 100, position: { x: 60, y: 90 }, metadata: { content: type },
        }));
        const ids = new Set(members.map((node) => node.id));
        const result = applyFrameDrop([frame, ...members], ids, frame.id);
        expect(result[0].metadata?.frame?.background).toEqual(background);
        expect(result.slice(1).every((node) => node.parentId === frame.id)).toBe(true);
        expect(applyFrameDrop(result, ids, null).slice(1)).toEqual(members);
    });

    test("文件夹样式与主题皮肤独立解析", () => {
        expect(resolveCanvasFolderTheme("ember")).toBe("ember");
        expect(resolveCanvasFolderTheme("unknown")).toBe("aurora");
        expect(resolveCanvasFolderThemeCover("obsidian")).toContain("folder-theme-obsidian.png");
        expect(resolveCanvasFolderThemeCover("pearl", "resource:custom-cover")).toBe("resource:custom-cover");
    });

    test("识别文件夹并允许非容器节点进入本地文件夹", () => {
        const target = folder("folder");
        expect(isCanvasFolderNode(target)).toBe(true);
        expect(canFolderContain(image("image"))).toBe(true);
        expect(canFolderContain(folder("nested"))).toBe(false);
    });

    test("折叠文件夹仍可成为拖放目标并保存展开布局", () => {
        const target = folder("folder");
        const dragged = image("image");
        const nodes = [target, dragged];

        expect(findFrameDropTarget(nodes, new Set([dragged.id]))).toBe(target.id);
        const next = applyFrameDrop(nodes, new Set([dragged.id]), target.id);
        const nextFolder = next.find((node) => node.id === target.id)!;
        const nextImage = next.find((node) => node.id === dragged.id)!;

        expect(nextImage.parentId).toBe(target.id);
        expect(nextFolder.metadata?.frame?.collapsed).toBe(true);
        expect(nextFolder.metadata?.frame?.expandedWidth).toBeGreaterThan(dragged.width);
        expect(nextFolder.metadata?.frame?.expandedHeight).toBeGreaterThan(dragged.height);
    });

    test("空间索引画框落点与常规落点一致", () => {
        const target = folder("folder");
        const dragged = image("image");
        const nodes = [target, dragged];
        const index = buildCanvasFrameDropIndex(nodes);

        expect(findFrameDropTargetFromIndex(index, [dragged], new Set([dragged.id]), { x: 0, y: 0 })).toBe(findFrameDropTarget(nodes, new Set([dragged.id])));
        expect(findFrameDropTargetFromIndex(index, [dragged], new Set([dragged.id]), { x: 400, y: 400 })).toBeNull();
    });

    test("素材库链接文件夹只接收可归档的真实内容节点", () => {
        const target = folder("linked", true);
        const ready = image("ready");
        const empty = image("empty", "");
        const existing = { ...image("existing", ""), metadata: { content: "", assetId: "asset-existing" } };
        const config: CanvasNodeData = { id: "config", type: CanvasNodeType.Config, title: "配置", position: { x: 150, y: 150 }, width: 180, height: 120 };

        expect(canLinkedFolderArchive(ready)).toBe(true);
        expect(canLinkedFolderArchive(empty)).toBe(false);
        expect(canLinkedFolderArchive(existing)).toBe(true);
        expect(canLinkedFolderArchive(config)).toBe(false);
        expect(findFrameDropTarget([target, ready], new Set([ready.id]))).toBe(target.id);
        expect(findFrameDropTarget([target, empty], new Set([empty.id]))).toBeNull();
    });

    test("拖出本地文件夹会解除父子关系", () => {
        const child = { ...image("image"), parentId: "folder" };
        const next = applyFrameDrop([folder("folder"), child], new Set([child.id]), null);
        expect(next.find((node) => node.id === child.id)?.parentId).toBeUndefined();
    });
});
