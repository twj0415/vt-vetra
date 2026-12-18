import { describe, expect, test } from "bun:test";

import { applyCanvasArrangement, canvasLayoutLane, layoutCanvasAuto, layoutCanvasFlow, layoutCanvasNodes, spreadCanvasNodes } from "@/lib/canvas/canvas-layout";
import { fitFrameToChildren } from "@/lib/canvas/canvas-frame";
import { getCanvasNodesBounds } from "@/lib/canvas/canvas-viewport";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

function node(id: string, type: CanvasNodeType, width = 320, height = 180, locked = false): CanvasNodeData {
    return { id, type, title: id, position: { x: 100, y: 100 }, width, height, metadata: locked ? { locked: true } : undefined };
}

describe("canvas media-aware layout", () => {
    test("排列 9 个不同尺寸的节点时按行阅读，三种排列都完整可见", () => {
        const items = Array.from({ length: 9 }, (_, index) => ({
            ...node(String(index), CanvasNodeType.Image, 300 + index, 150 + index),
            position: { x: (index % 5) * 340, y: Math.floor(index / 5) * 200 + (index % 2 ? 0 : 4) },
        }));
        for (const mode of ["grid", "row", "column"] as const) {
            const positions = layoutCanvasNodes([...items].reverse(), mode);
            expect([...positions.keys()]).toEqual(items.map((item) => item.id));
            const arranged = applyCanvasArrangement(items, positions);
            expect(new Set(arranged.map((item) => item.position.x)).size).toBe({ grid: 3, row: 9, column: 1 }[mode]);
            for (const [index, first] of arranged.entries()) {
                for (const second of arranged.slice(index + 1)) {
                    expect(first.position.x + first.width < second.position.x || first.position.y + first.height < second.position.y).toBe(true);
                }
            }
        }
    });

    test("重排折叠组时展开并重算边界，保留组色和成员属性", () => {
        const frame = node("frame", CanvasNodeType.Frame);
        const background = { color: "#568AFF", opacity: 15 };
        frame.metadata = { frame: { collapsed: true, expandedWidth: 600, expandedHeight: 500, background } };
        const members = [node("image", CanvasNodeType.Image), node("audio", CanvasNodeType.Audio)].map((item) => ({ ...item, parentId: frame.id }));
        const [result, ...children] = applyCanvasArrangement([frame, ...members], layoutCanvasNodes(members, "row"), frame);
        expect(result.metadata?.frame?.background).toEqual(background);
        expect(result.metadata?.frame?.collapsed).toBe(false);
        expect(result).toEqual(fitFrameToChildren(frame, children));
        expect(children.map((item) => item.metadata)).toEqual(members.map((item) => item.metadata));
        expect(result.width).toBeGreaterThan(640);
    });

    test("自动整理将不同类型和尺寸的连续节点按连接点水平对齐", () => {
        const text = node("text", CanvasNodeType.Text, 300, 120);
        const image = node("image", CanvasNodeType.Image, 420, 260);
        const video = node("video", CanvasNodeType.Video, 500, 280);
        const audio = node("audio", CanvasNodeType.Audio, 360, 100);
        const items = [text, image, video, audio];
        const connections = items.slice(1).map((item, index) => ({ id: item.id, fromNodeId: items[index].id, toNodeId: item.id }));
        const positions = layoutCanvasAuto([video, text, audio, image], connections);
        expect(new Set(items.map((item) => positions.get(item.id)!.y + item.height / 2)).size).toBe(1);
        for (const [index, item] of items.slice(1).entries()) {
            const previous = items[index];
            expect(positions.get(item.id)!.x).toBeGreaterThan(positions.get(previous.id)!.x + previous.width);
        }
    });

    test("手动按连线整理保留从左到右的拓扑层和媒体泳道", () => {
        const text = node("text", CanvasNodeType.Text);
        const image = node("image", CanvasNodeType.Image);
        const video = node("video", CanvasNodeType.Video);
        const connections: CanvasConnection[] = [
            { id: "a", fromNodeId: text.id, toNodeId: image.id },
            { id: "b", fromNodeId: image.id, toNodeId: video.id },
        ];
        const positions = layoutCanvasFlow([video, image, text], connections);

        expect(positions.get("text")!.x).toBeLessThan(positions.get("image")!.x);
        expect(positions.get("image")!.x).toBeLessThan(positions.get("video")!.x);
        expect(positions.get("text")!.y).toBeLessThan(positions.get("image")!.y);
        expect(positions.get("image")!.y).toBeLessThan(positions.get("video")!.y);
    });

    test("共享参考的十对图片和视频分行横排，保留镜号顺序，重复整理位置稳定", () => {
        const source = node("source", CanvasNodeType.Image, 720, 405);
        const images = Array.from({ length: 10 }, (_, index) => ({
            ...node(`image${index}`, CanvasNodeType.Image, 720, 405), metadata: { shotIndex: index },
        }));
        const videos = images.map((_, index) => node(`video${index}`, CanvasNodeType.Video, 720, 405));
        const items = [source, ...images.toReversed(), ...videos];
        const connections = images.flatMap((image, index) => [
            { id: `ref${index}`, fromNodeId: source.id, toNodeId: image.id },
            { id: `extra${index}`, fromNodeId: source.id, toNodeId: videos[index].id },
            { id: `pair${index}`, fromNodeId: image.id, toNodeId: videos[index].id },
        ]);
        const positions = layoutCanvasAuto(items, connections);
        const arranged = applyCanvasArrangement(items, positions);
        const bounds = getCanvasNodesBounds(arranged)!;
        expect(bounds.right - bounds.left).toBeGreaterThan(bounds.bottom - bounds.top);
        expect(new Set(images.map((item) => positions.get(item.id)!.y)).size).toBe(5);
        for (const [index, image] of images.entries()) {
            const start = positions.get(image.id)!;
            const end = positions.get(videos[index].id)!;
            expect(start.x).toBeGreaterThan(positions.get(source.id)!.x + source.width);
            expect(end.x).toBeGreaterThan(start.x + image.width);
            expect(end.y).toBe(start.y);
            if (index === 0) continue;
            const previous = positions.get(videos[index - 1].id)!;
            if (index % 2) expect(start.x).toBeGreaterThan(previous.x + videos[index - 1].width);
            else expect(start.y).toBeGreaterThan(previous.y + videos[index - 1].height);
        }
        expect(layoutCanvasAuto(arranged, connections)).toEqual(positions);
    });

    test("无连线时按可用区域宽高比换行，引用组以引用顺序为准", () => {
        const items = Array.from({ length: 8 }, (_, index) => node(String(index), index % 2 ? CanvasNodeType.Video : CanvasNodeType.Image, 720, 405));
        const group = node("group", CanvasNodeType.Frame);
        group.metadata = { workflowKind: "reference_set", referenceAssetNodeIds: items.map((item) => item.id).reverse() };
        const layout = (width: number) => layoutCanvasAuto(items, [], { group, view: { left: 0, top: 0, right: width, bottom: 800 } });
        const normal = layout(1200);
        const wide = layout(2000);
        expect(new Set([...normal.values()].map((point) => point.x)).size).toBeLessThan(new Set([...wide.values()].map((point) => point.x)).size);
        expect([...wide.keys()]).toEqual(group.metadata.referenceAssetNodeIds);
    });

    test("整组按成员外连移动，组内连线和重复引用不会改变布局", () => {
        const frame = node("frame", CanvasNodeType.Frame, 960, 660);
        frame.position.x = 900;
        const first = { ...node("first", CanvasNodeType.Image), parentId: frame.id, position: { x: 940, y: 250 } };
        const second = { ...node("second", CanvasNodeType.Image), parentId: frame.id, position: { x: 1330, y: 250 } };
        const output = node("result", CanvasNodeType.Video);
        const allNodes = [output, frame, first, second];
        const positions = layoutCanvasAuto([output, frame], [
            { id: "inside", fromNodeId: first.id, toNodeId: second.id },
            { id: "a", fromNodeId: first.id, toNodeId: output.id },
            { id: "b", fromNodeId: second.id, toNodeId: output.id },
        ], { allNodes });
        expect(positions.size).toBe(2);
        const [result, group, a, b] = applyCanvasArrangement(allNodes, positions);
        expect(result.position.x).toBeGreaterThan(group.position.x + group.width);
        expect(result.position.y + result.height / 2).toBe(group.position.y + group.height / 2);
        expect(a.position.x - group.position.x).toBe(first.position.x - frame.position.x);
        expect(b.position.x - group.position.x).toBe(second.position.x - frame.position.x);
        expect(a.position.y - group.position.y).toBe(first.position.y - frame.position.y);
    });

    test("脚本与组内成员互相引用时，下游生成链仍向右排", () => {
        const script = node("script", CanvasNodeType.Script);
        const group = node("group", CanvasNodeType.Frame);
        const child = { ...node("child", CanvasNodeType.Image), parentId: group.id };
        const image = node("image", CanvasNodeType.Image);
        const video = node("video", CanvasNodeType.Video);
        const connections = [
            { id: "ref", fromNodeId: child.id, toNodeId: script.id },
            { id: "shot", fromNodeId: script.id, toNodeId: child.id },
            { id: "generate", fromNodeId: child.id, toNodeId: image.id },
            { id: "animate", fromNodeId: image.id, toNodeId: video.id },
        ];
        const items = [video, image, script, group];
        const positions = layoutCanvasAuto(items, connections, { allNodes: [...items, child] });
        expect(positions.get(image.id)!.x).toBeGreaterThan(positions.get(group.id)!.x + group.width);
        expect(positions.get(video.id)!.x).toBeGreaterThan(positions.get(image.id)!.x + image.width);
        expect(positions.get(video.id)!.y).toBe(positions.get(image.id)!.y);
        expect(connections.map((edge) => edge.fromNodeId)).toEqual([child.id, script.id, child.id, image.id]);
    });

    test("同一拓扑层和媒体泳道中的不同尺寸节点不会重叠", () => {
        const first = node("first", CanvasNodeType.Image, 420, 300);
        const second = node("second", CanvasNodeType.Image, 240, 120);
        const positions = layoutCanvasFlow([first, second], []);

        expect(positions.get("second")!.y).toBeGreaterThanOrEqual(positions.get("first")!.y + first.height);
    });

    test("自动整理只返回可移动节点，并忽略选区外连接", () => {
        const image = node("image", CanvasNodeType.Image);
        const video = node("video", CanvasNodeType.Video);
        const locked = node("locked", CanvasNodeType.Image, 320, 180, true);
        const frame = node("frame", CanvasNodeType.Frame);
        const positions = layoutCanvasAuto([image, video, locked, frame], [{ id: "external", fromNodeId: image.id, toNodeId: "outside" }]);

        expect([...positions.keys()].sort()).toEqual(["frame", "image", "video"]);
        expect(positions).toEqual(layoutCanvasAuto([image, video, frame], []));
        expect(positions.get("image")!.y).toBe(positions.get("video")!.y);
        expect(positions.get("image")!.x + image.width).toBeLessThan(positions.get("video")!.x);
    });

    test("节点类型映射为稳定的四类泳道", () => {
        expect(canvasLayoutLane(node("script", CanvasNodeType.Script))).toBe("text");
        expect(canvasLayoutLane(node("drawing", CanvasNodeType.Drawing))).toBe("image");
        expect(canvasLayoutLane(node("video", CanvasNodeType.Video))).toBe("video");
        expect(canvasLayoutLane(node("audio", CanvasNodeType.Audio))).toBe("audio");
    });
});

describe("canvas relative-layout spread", () => {
    test("keeps relative occupancy and increases the gap between neighbors", () => {
        const left: CanvasNodeData = { ...node("left", CanvasNodeType.Image, 100, 80), position: { x: 0, y: 0 } };
        const right: CanvasNodeData = { ...node("right", CanvasNodeType.Image, 100, 80), position: { x: 120, y: 10 } };
        const positions = spreadCanvasNodes([left, right], { scale: 1.5, minGap: 40 });

        expect(positions.get("left")!.x).toBe(0);
        expect(positions.get("right")!.x).toBeGreaterThan(120);
        expect(positions.get("right")!.x).toBeGreaterThan(positions.get("left")!.x);
        expect(positions.get("right")!.x - (positions.get("left")!.x + left.width)).toBeGreaterThanOrEqual(40);
    });

    test("keeps a left node left of a right node after resolving overlap", () => {
        const first: CanvasNodeData = { ...node("first", CanvasNodeType.Image, 120, 90), position: { x: 40, y: 20 } };
        const second: CanvasNodeData = { ...node("second", CanvasNodeType.Image, 120, 90), position: { x: 80, y: 30 } };
        const positions = spreadCanvasNodes([first, second], { scale: 1, minGap: 48 });

        expect(positions.get("first")!.x).toBeLessThan(positions.get("second")!.x);
        expect(positions.get("second")!.x - (positions.get("first")!.x + first.width)).toBeGreaterThanOrEqual(48);
    });

    test("returns no moves for a single node", () => {
        expect(spreadCanvasNodes([node("only", CanvasNodeType.Text)]).size).toBe(0);
    });
});
