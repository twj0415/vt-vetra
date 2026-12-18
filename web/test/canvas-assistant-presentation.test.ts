import { describe, expect, test } from "bun:test";

import {
    assistantChangeSummary,
    assistantChangedNodeIds,
    assistantContinuation,
    assistantCompactionNote,
    assistantLifecycleText,
    assistantTurnCanContinue,
    assistantProposalText,
    assistantUndoFailureText,
    assistantUnresolvedFailures,
    canvasReplyContent,
} from "@/pages/canvas/canvas-assistant-copy";
import { assistantNodeTargets } from "@/pages/canvas/canvas-assistant-highlight";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { assistantActivityLabel } from "@/lib/assistant-activity-copy";
import { creativeCopy } from "@/constants/creative-copy";
import { ASSISTANT_UNAVAILABLE_FALLBACK, assistantStatusNotice } from "@/lib/assistant-status";
import { ASSISTANT_DEFAULT_WIDTH, ASSISTANT_MAX_WIDTH, ASSISTANT_MIN_WIDTH, clampAssistantWidth, dismissedProposalKey } from "@/pages/canvas/use-canvas-assistant";
import { agentAssistantFailureText, type AssistantTurnChange } from "@/services/api/agent-assistant";

test("定位历史引用时高亮折叠的外层分组，选中组内多个节点只需展开每个容器一次", () => {
    const image = { type: CanvasNodeType.Image, title: "图片", position: { x: 0, y: 0 }, width: 120, height: 80 };
    const nodes: CanvasNodeData[] = [
        { ...image, id: "frame", type: CanvasNodeType.Frame, metadata: { frame: { collapsed: true, expandedWidth: 640, expandedHeight: 480 } } },
        { ...image, id: "batch", parentId: "frame", metadata: { isBatchRoot: true, imageBatchExpanded: false } },
        { ...image, id: "a", metadata: { batchRootId: "batch" } },
        { ...image, id: "b", metadata: { batchRootId: "batch" } },
        { ...image, id: "c" },
    ];
    const targets = assistantNodeTargets(["a", "b", "deleted", "c"], new Map(nodes.map(node => [node.id, node])));
    expect([...targets.visibleIds]).toEqual(["frame", "c"]);
    expect([...targets.collapsedFrames]).toEqual(["frame"]);
    expect([...targets.collapsedBatches]).toEqual(["batch"]);
});

describe("助手不可用原因映射成一句用户语加一个出路", () => {
    test("没配置模型时给出开始创作的入口", () => {
        const notice = assistantStatusNotice("model_not_configured");
        expect(notice.text).toBe("配置模型后即可开始创作");
        expect(notice.action).toBe("model-settings");
        expect(notice.actionLabel).toBe("去配置");
    });

    test("协议不支持时提示更换模型", () => {
        const notice = assistantStatusNotice("model_protocol_unsupported");
        expect(notice.text).toBe("当前模型不支持助手，请更换模型");
        expect(notice.action).toBe("model-settings");
    });

    test("缺密钥指向配置", () => {
        const notice = assistantStatusNotice("credential_missing");
        expect(notice.text).toBe("请先配置模型的 API Key");
        expect(notice.action).toBe("model-settings");
    });

    test("正在启动只报告进展，没有按钮，并要求更快复查", () => {
        const notice = assistantStatusNotice("host_starting");
        expect(notice.text).toBe("助手正在启动…");
        expect(notice.action).toBeUndefined();
        expect(notice.starting).toBe(true);
    });

    test("启动失败和连不上都给重试", () => {
        for (const reason of ["host_start_failed", "host_unreachable"]) {
            const notice = assistantStatusNotice(reason);
            expect(notice.text).toBe("助手连接失败，请重试");
            expect(notice.action).toBe("retry");
        }
    });

    test("原因缺失或还不认识时走兜底，不显示原始值", () => {
        for (const reason of [undefined, "", "something_new_from_backend"]) {
            const notice = assistantStatusNotice(reason);
            expect(notice.text).toBe(ASSISTANT_UNAVAILABLE_FALLBACK);
            expect(notice.text).not.toContain("something_new_from_backend");
        }
    });
});

describe("失败提示与过程区同一种说法", () => {
    test("画布操作失败沿用过程区的失败文案", () => {
        for (const tool of ["canvas.nodes.create", "canvas.storyboard_group.create", "canvas.node.update", "canvas.timeline.update", "canvas.edge.create", "canvas.generation.propose", "media.overview", "media.check"]) {
            expect(assistantUnresolvedFailures([{ tool, args: {}, isError: true }])).toEqual([assistantActivityLabel(tool, "failed")]);
        }
        expect(assistantActivityLabel("canvas.node.update", "failed")).toBe("未能修改节点");
        expect(assistantActivityLabel("canvas.edge.create", "failed")).toBe("未能连接节点");
        expect(assistantActivityLabel("canvas_storyboard_group_create", "failed")).toBe("未能创建图片分镜组");
    });

    test("没有明确对象的工具不在失败提示里单列，也不露出内部名字", () => {
        expect(assistantUnresolvedFailures([{ tool: "canvas.get", args: {}, isError: true }])).toEqual([]);
        expect(assistantActivityLabel("canvas.something.new", "failed")).toBe("未能修改画布");
    });
});

describe("按轮改动摘要", () => {
    const change = (patch: Partial<AssistantTurnChange>): AssistantTurnChange => ({
        revisionBefore: 1,
        revisionAfter: 2,
        createdNodeIds: [],
        updatedNodeIds: [],
        createdEdgeIds: [],
        ...patch,
    });

    test("只报告真实落地的对象", () => {
        expect(assistantChangeSummary(change({ createdNodeIds: ["a", "b"], updatedNodeIds: ["a", "a", "b", "c"] }))).toBe("已新建 2 个节点，修改 1 个节点");
        expect(assistantChangeSummary(change({ createdNodeIds: ["a", "b", "c"], createdEdgeIds: ["e1", "e2"] }))).toBe("已新建 3 个节点，连接 2 条线");
        expect(assistantChangeSummary(change({ updatedNodeIds: ["a", "b"] }))).toBe("已修改 2 个节点");
        expect(assistantChangeSummary(change({ timelineUpdated: true }))).toBe("已修改时间线");
        expect(assistantChangeSummary(change({ timelineUpdated: false }))).toBeNull();
    });

    test("没有改动时不出卡片", () => {
        expect(assistantChangeSummary(null)).toBeNull();
        expect(assistantChangeSummary(undefined)).toBeNull();
        expect(assistantChangeSummary(change({}))).toBeNull();
    });

    test("跨画布摘要按全部真实回执计数，定位仍只使用主画布未删除的节点", () => {
        const receipt = change({ createdNodeIds: ["main"], deletedNodeIds: ["gone"], canvasChanges: [
            { ...change({ createdNodeIds: ["main"], deletedNodeIds: ["gone"], deletedEdgeIds: ["edge"] }), canvasId: "c1", operationIds: ["op1"] },
            { ...change({ createdNodeIds: ["other"], updatedNodeIds: ["existing"], timelineUpdated: true }), canvasId: "c2", operationIds: ["op2"] },
        ] });
        expect(assistantChangeSummary(receipt)).toBe("修改了 2 个画布，新建 2 个节点，修改 1 个节点，删除 1 个节点，删除 1 条线，修改时间线");
        expect(assistantChangedNodeIds(receipt)).toEqual(["main"]);
        expect(assistantChangedNodeIds(change({ updatedNodeIds: ["gone", "kept"], deletedNodeIds: ["gone"] }))).toEqual(["kept"]);
        expect(assistantChangeSummary(change({ revisionAfter: 0, canvasChanges: [
            { ...change({ documentUpdated: true }), canvasId: "other", operationIds: ["op3"] },
        ] }))).toBe("已修改画布内容");
    });

    test("定位的对象包含新建和被改过的，且不重复", () => {
        expect(assistantChangedNodeIds(change({ createdNodeIds: ["a"], updatedNodeIds: ["a", "b"] })).sort()).toEqual(["a", "b"]);
        expect(assistantChangedNodeIds(null)).toEqual([]);
    });
});

describe("撤销失败原因映射", () => {
    test("画布又改过之后说明不能直接撤销", () => {
        expect(assistantUndoFailureText("canvas_changed")).toBe("这之后画布又改过，不能直接撤销");
    });

    test("其余原因各有一句话，不出现机器可读值", () => {
        expect(assistantUndoFailureText("already_undone")).toBe("这一轮已经撤销过了");
        expect(assistantUndoFailureText("no_change")).toBe("这一轮没有改动画布");
        expect(assistantUndoFailureText("unknown")).toBe("撤销没有成功，请再试一次");
    });
});

describe("付费生成确认", () => {
    test("说清数量、用哪个模型、谁扣款", () => {
        const text = assistantProposalText({ proposalId: "p1", kind: "image", nodeIds: ["a", "b"], model: "seedream-4", modelKey: "ch::seedream-4", note: "" });
        expect(text).toBe("生成 2 张图片 · seedream-4\n确认后开始，按所选渠道计费。");
        // 不能把带渠道前缀的内部值显示出来。
        expect(text).not.toContain("ch::");
    });

    test("视频提议说的是视频", () => {
        const text = assistantProposalText({ proposalId: "p2", kind: "video", nodeIds: ["a"], model: "seedance-1", modelKey: "ch::seedance-1" });
        expect(text).toContain("生成 1 段视频");
    });

    test("旧真人模型提议显示统一名称与当前渠道报价", () => {
        const text = assistantProposalText({ proposalId: "portrait", kind: "video", nodeIds: ["a"], model: "seedance-2.0-portrait", modelKey: "byok::seedance-2.0-portrait" }, ["720p：无视频输入 ¥69，含视频输入 ¥42 / 百万视频 Token"]);
        expect(text).toContain("Seedance 2.0");
        expect(text).not.toContain("Seedance 2.0-真人");
        expect(text).toContain("¥69");
        expect(text).toContain("¥42");
        expect(text).not.toContain("byok::");
    });
});

test("版本记录已经移到左侧，右侧助手由自己的打开状态控制", async () => {
    const project = await Bun.file(import.meta.dir + "/../src/pages/canvas/project.tsx").text();
    expect(project).toContain("const assistantPanelOpen = assistant.open;");
    expect(project).toContain("versionsOpen={versions.open}");
});

describe("官方生命周期进度", () => {
    test("媒体工具显示真实进行中的工作，结束不伪造已成功", () => {
        expect(assistantLifecycleText({ phase: "tool", toolName: "media_overview" })).toBe("正在浏览素材，确认画面和声音。");
        expect(assistantLifecycleText({ phase: "tool", toolName: "media_inspect" })).toBe("正在查看和听取选定片段。");
        expect(assistantLifecycleText({ phase: "tool", toolName: "media_check" })).toBe("正在检查黑屏、音轨和文件信息。");
        expect(assistantLifecycleText({ phase: "tool", toolName: "unknown_tool" })).toBeNull();
        expect(assistantLifecycleText({ phase: "tool_end", toolName: "media_check" })).toBeNull();
    });
    test("压缩生效的那一轮留一句结果说明，失败原因区分本轮内容过多与历史过长", () => {
        expect(assistantCompactionNote({ status: "compacted", mode: "model" })).toBe("较早的对话已自动整理，助手仍能查看之前的原话和交付内容。");
        expect(assistantCompactionNote({ status: "compacted", mode: "fallback", omitted: 2 })).toBe(assistantCompactionNote({ status: "compacted", mode: "model" }));
        expect(assistantCompactionNote(undefined)).toBeNull();
        expect(agentAssistantFailureText("context_history_exceeded")).not.toContain("减少素材");
        expect(agentAssistantFailureText("context_history_exceeded")).not.toBe(agentAssistantFailureText("context_window_exceeded"));
        expect(assistantTurnCanContinue("context_compaction_failed")).toBe(true);
        expect(assistantTurnCanContinue("context_history_exceeded")).toBe(false);
    });
    test("压缩和重试各用一句完整的话，结束事件不再显示进度", () => {
        expect(assistantLifecycleText({ phase: "compaction" })).toBe("正在整理对话内容，方便继续。");
        expect(assistantLifecycleText({ phase: "retry" })).toBe("模型暂时没响应，正在再试一次。");
        expect(assistantLifecycleText({ phase: "compaction_end" })).toBeNull();
        expect(assistantLifecycleText({ phase: "retry_end" })).toBeNull();
        expect(assistantLifecycleText({ phase: "compaction" })).not.toContain("compaction");
        expect(assistantLifecycleText({ phase: "retry" })).not.toContain("retry");
    });
});

describe("中断后继续的范围", () => {
    test("阶段中断和模型响应失败提供继续要求入口，永久配置问题不重试", () => {
        for (const reason of ["turn_timeout", "turn_interrupted", "model_request_failed", "turn_request_budget_exhausted", "turn_tool_step_budget_exhausted"]) {
            expect(assistantTurnCanContinue(reason)).toBe(true);
        }
        for (const reason of ["request_budget_exhausted", "request_budget_storage_unavailable", "forbidden", "credential_missing", undefined]) {
            expect(assistantTurnCanContinue(reason)).toBe(false);
        }
    });
});

describe("停靠宽度", () => {
    test("越界宽度被收回可用范围", () => {
        expect(clampAssistantWidth(10)).toBe(ASSISTANT_MIN_WIDTH);
        expect(clampAssistantWidth(9999)).toBe(ASSISTANT_MAX_WIDTH);
        expect(clampAssistantWidth(Number.NaN)).toBe(ASSISTANT_DEFAULT_WIDTH);
        expect(clampAssistantWidth(420)).toBe(420);
    });
});

describe("空态起步提示", () => {
    test("集中配置的每个入口都有短标签和一句能直接用的话", () => {
        expect(creativeCopy.canvasStarters.length).toBeGreaterThan(0);
        for (const starter of creativeCopy.canvasStarters) {
            expect(starter.label.length).toBeGreaterThan(1);
            expect(starter.label.length).toBeLessThanOrEqual(8);
            expect(starter.prompt.length).toBeGreaterThan(5);
            expect(starter.prompt.length).toBeLessThan(20);
        }
    });
});

describe("生成提议的两种结果不会互相冒充", () => {
    test("同意与谢绝各记一个键", () => {
        expect(dismissedProposalKey("p1")).toBe("p1:skipped");
        const decided = new Set(["p1", dismissedProposalKey("p2")]);
        expect(decided.has("p1")).toBe(true);
        expect(decided.has(dismissedProposalKey("p1"))).toBe(false);
        expect(decided.has("p2")).toBe(false);
        expect(decided.has(dismissedProposalKey("p2"))).toBe(true);
    });
});

test("画布连续进度只显示在过程内，最终回复和多行作品保留正文样式", () => {
    const first = { type: "text" as const, id: "first", text: "我会另建一套环境微动版视频节点。" };
    const read = { type: "tool" as const, id: "read", toolCallId: "read", toolName: "canvas_get", state: "completed" as const };
    const next = { type: "text" as const, id: "next", text: "原版的分镜和声线连线都已核对。接下来我会确认剩余几段的当前稿，避免新副本带回旧台词。" };
    const turn = { reply: first.text + next.text, contentParts: [first, read, next] };
    const live = canvasReplyContent(turn, true);
    expect(live.reply).toBe("");
    expect([...live.stageNotes.values()]).toEqual([first.text, next.text]);
    expect(canvasReplyContent(turn).reply).toBe(next.text);

    const result = { type: "text" as const, id: "answer", text: "接下来是逐镜提示词。\n\n**镜头一**：光线渐暗。" };
    const finished = { reply: result.text, contentParts: [...turn.contentParts, { ...read, id: "again" }, result] };
    expect(canvasReplyContent(finished, true).reply).toBe(result.text);
    expect(canvasReplyContent(finished).reply).toBe(result.text);
    expect(canvasReplyContent({ reply: next.text, contentParts: [next] }, true).reply).toBe(next.text);
});

describe("assistantVisibleReply", () => {
    test("去掉闭合与未闭合的思考片段", async () => {
        const { assistantVisibleReply } = await import("@/pages/canvas/canvas-assistant-copy");
        expect(assistantVisibleReply("<think>先想想</think>\n已经建好三个镜头。")).toBe("已经建好三个镜头。");
        expect(assistantVisibleReply("已完成<think>还在写")).toBe("已完成");
        expect(assistantVisibleReply("<think>只有草稿")).toBe("");
    });

    test("正文里的 thinking 标记不显示，代码示例和普通答复保留", async () => {
        const { assistantVisibleReply } = await import("@/pages/canvas/canvas-assistant-copy");
        expect(assistantVisibleReply("<thinking>先核对节点</thinking>\n已为这个节点登记提议。")).toBe("已为这个节点登记提议。");
        expect(assistantVisibleReply("<thinking>English draft.这是一段超过八个字的中文草稿。\n\n另一段中文仍然属于思考。")).toBe("");
        expect(assistantVisibleReply("<thinking>English draft.这是一段超过八个字的中文草稿。</thinking>")).toBe("");
        expect(assistantVisibleReply("我先读取画布。\n<thinking>The node state is unchanged")).toBe("我先读取画布。");
        expect(assistantVisibleReply("<thinking>The node state is unchanged")).toBe("");
        expect(assistantVisibleReply("已改好<thinking")).toBe("已改好");
        expect(assistantVisibleReply("<thinking>已改好三个镜头，可以继续。</thinking>")).toBe("");
        const example = "示例：\n```\n<thinking>keep this</thinking>\n<think>also keep</think>\n```\n正文还在";
        expect(assistantVisibleReply(example)).toBe(example);
        expect(assistantVisibleReply("标签 `<thinking>` 只是示例")).toBe("标签 `<thinking>` 只是示例");
        expect(assistantVisibleReply("准备生成没有成功")).toBe("准备生成没有成功");
        expect(assistantVisibleReply("The canvas is unchanged. 我只读取了画布，没有改动。")).toBe("The canvas is unchanged. 我只读取了画布，没有改动。");
        expect(assistantVisibleReply(assistantVisibleReply("<thinking>draft</thinking>\n已核对。"))).toBe("已核对。");
    });

    test("每个流式前缀都不会漏出标签或未闭合思考", async () => {
        const { assistantVisibleReply } = await import("@/pages/canvas/canvas-assistant-copy");
        for (const tag of ["think", "thinking", "THINKING"]) {
            const hidden = `<${tag}>English draft.中文草稿超过八个字。</${tag}>`;
            for (let length = 1; length <= hidden.length; length += 1) {
                expect(assistantVisibleReply(`正文${hidden.slice(0, length)}`)).toBe("正文");
            }
            expect(assistantVisibleReply(`正文${hidden}Final answer. 最终答复。`)).toBe("正文Final answer. 最终答复。");
        }
        expect(assistantVisibleReply("正文 <thing")).toBe("正文 <thing");
    });

    test("代码示例不改变标签状态，思考中的代码也隐藏", async () => {
        const { assistantVisibleReply } = await import("@/pages/canvas/canvas-assistant-copy");
        for (const code of [
            "`<thinking>示例</thinking>`",
            "``<think>含 ` 单个反引号</think>``",
            "`````\n```xml\n<thinking>嵌套围栏示例</thinking>\n```\n`````",
            "`` 含 ``` 和 <thinking> 的示例 ``",
            "```xml\n<thinking>示例</thinking>\n```",
            "~~~xml\n<think>示例</think>\n~~~",
            "```\n<thinking>未闭合示例",
        ]) {
            expect(assistantVisibleReply(`示例：\n${code}`)).toBe(`示例：\n${code}`);
        }
        const draft = "<thinking>草稿 `</thinking>` 仍是草稿\n```\n<think>代码示例</think>\n```\n继续思考";
        expect(assistantVisibleReply(`前言${draft}`)).toBe("前言");
        expect(assistantVisibleReply(`${draft}</thinking>已完成。`)).toBe("已完成。");
        expect(assistantVisibleReply("<thinking>外层<think>内层</think>仍是草稿</thinking>正文")).toBe("正文");
    });
});

describe("assistantUnresolvedFailures", () => {
    test("连续两次尝试同一分镜组只显示一次，其他字段成功不能消除正文冲突", () => {
        const failed = { tool: "canvas_storyboard_group_create", args: { images: [{ assetId: "a" }], expectedRevision: 41 }, isError: true };
        const retry = { ...failed, args: { ...failed.args, expectedRevision: 42 } };
        expect(assistantUnresolvedFailures([failed, retry])).toEqual(["未能创建图片分镜组"]);
        expect(assistantUnresolvedFailures([failed, { ...retry, isError: false }])).toEqual([]);
        expect(assistantUnresolvedFailures([
            { tool: "canvas.node.update", args: { nodeId: "a", patch: { content: "新正文" } }, isError: true },
            { tool: "canvas.node.update", args: { nodeId: "a", patch: { title: "新标题" } }, isError: false },
        ])).toEqual(["未能修改节点"]);
    });
    test("继续处理恢复最初的选区、要求及补充附件，重复续做不会叠加要求", () => {
        const image = { resourceId: "img", assetId: "asset", kind: "image", name: "1.png", mimeType: "image/png", bytes: 10, purpose: "analysis" } as const;
        const turn = { turnId: "t", createdAt: "", selectedNodeIds: ["a"], userText: "导入图片", reply: "", attachments: [image],
            supplementInputs: [{ message: "再加上剧本", attachments: [image, { ...image, resourceId: "text", assetId: "script" }] }],
            change: null, proposals: [], error: null, cancelled: true, toolCalls: [] };
        const restored = assistantContinuation(turn);
        expect(restored.selectedNodeIds).toEqual(["a"]);
        expect(restored.attachments.map(item => item.resourceId)).toEqual(["img", "text"]);
        expect(restored.text).toContain("导入图片\n再加上剧本");
        expect(assistantContinuation({ ...turn, userText: restored.text, supplementInputs: [] }).text).toBe(restored.text);
    });
    test("同一素材 overview 补齐资源重试成功不留下误报，其他素材仍报告", async () => {
        const { assistantUnresolvedFailures } = await import("@/pages/canvas/canvas-assistant-copy");
        for (const tool of ["media.overview", "media_overview"]) {
            const failed = { tool, args: { canvasId: "canvas", nodeId: "video" }, isError: true };
            const success = { tool, args: { resourceId: "resource", nodeId: "video", canvasId: "canvas" }, isError: false };
            expect(assistantUnresolvedFailures([failed, success])).toEqual([]);
            expect(assistantUnresolvedFailures([failed, { ...success, args: { ...success.args, nodeId: "other" } }])).toEqual(["未能读取素材"]);
            expect(assistantUnresolvedFailures([failed, { ...success, args: { ...success.args, startMs: 1000 } }])).toEqual(["未能读取素材"]);
            expect(assistantUnresolvedFailures([failed, { ...success, tool: "media_inspect" }])).toEqual(["未能读取素材"]);
            expect(assistantUnresolvedFailures([{ ...failed, args: { ...failed.args, resourceId: "old" } }, success])).toEqual(["未能读取素材"]);
        }
    });
    test("媒体工具仍未成功时如实报告，后来成功则不留下旧失败", async () => {
        const { assistantUnresolvedFailures } = await import("@/pages/canvas/canvas-assistant-copy");
        const failed = { tool: "media.inspect", args: { nodeId: "a", start: 2, end: 4 }, isError: true };
        expect(assistantUnresolvedFailures([failed])).toEqual(["有素材的画面查看未完成"]);
        expect(assistantUnresolvedFailures([failed, { ...failed, isError: false }])).toEqual([]);
    });
    test("图片 inspect 失败不冒充另两个素材的原生视频和音频失败，overview 不清掉失败", async () => {
        const { assistantUnresolvedFailures } = await import("@/pages/canvas/canvas-assistant-copy");
        const failed = { tool: "media.inspect", args: { assetId: "image", mode: "frames" }, isError: true, error: "media_version_required" };
        const calls = [
            failed,
            { tool: "media.overview", args: { assetId: "image" }, isError: false },
            { tool: "media.inspect", args: { assetId: "video", mode: "video", startMs: 0, endMs: 3000, expectedVersion: "video-version" }, isError: false },
            { tool: "media.inspect", args: { assetId: "audio", mode: "audio", startMs: 0, endMs: 6611, expectedVersion: "audio-version" }, isError: false },
        ];
        expect(assistantUnresolvedFailures(calls)).toEqual(["有素材的画面查看未完成"]);
        expect(calls[0]).toEqual(failed);
        expect(assistantUnresolvedFailures(calls.map(call => ({ ...call, tool: call.tool.replace(".", "_") })))).toEqual(["有素材的画面查看未完成"]);
    });
    test("失败媒体按实际模式提示，并保留其它素材、区间及版本的失败", async () => {
        const { assistantUnresolvedFailures } = await import("@/pages/canvas/canvas-assistant-copy");
        const failed = { tool: "media.inspect", args: { assetId: "video", mode: "video", startMs: 0, endMs: 3000, expectedVersion: "v1" }, isError: true };
        for (const args of [{ ...failed.args, assetId: "other" }, { ...failed.args, endMs: 6000 }, { ...failed.args, expectedVersion: "v2" }]) {
            expect(assistantUnresolvedFailures([failed, { ...failed, args, isError: false }])).toEqual(["有视频片段查看未完成"]);
        }
        expect(assistantUnresolvedFailures([failed, { ...failed, isError: false }])).toEqual([]);
        expect(assistantUnresolvedFailures([{ tool: "media_inspect", args: { mode: "audio" }, isError: true }])).toEqual(["有音频片段听取未完成"]);
        for (const details of [{ errorReason: "media_input_unsupported" }, { error: "media_input_unsupported: 当前模型连接不能读取原生音视频" }]) {
            const call = { tool: "media.inspect", args: { mode: "audio" }, isError: true, ...details };
            expect(assistantUnresolvedFailures([call])[0]).toContain("当前模型连接无法听取音频");
        }
    });
    test("重试成功的步骤不提示，仍失败的同类合并计数", async () => {
        const { assistantUnresolvedFailures } = await import("@/pages/canvas/canvas-assistant-copy");
        const calls = [
            { tool: "canvas.node.update", args: { nodeId: "a" }, isError: true },
            { tool: "canvas.node.update", args: { nodeId: "b" }, isError: true },
            { tool: "canvas.node.update", args: { nodeId: "a" }, isError: false },
            { tool: "canvas.edge.create", args: { fromNodeId: "a", toNodeId: "c" }, isError: true },
            { tool: "canvas.edge.create", args: { fromNodeId: "b", toNodeId: "c" }, isError: true },
            { tool: "canvas.get", args: {}, isError: true },
        ];
        expect(assistantUnresolvedFailures(calls)).toEqual(["未能修改节点", "未能连接节点（2 处）"]);
        expect(assistantUnresolvedFailures([])).toEqual([]);
    });
});
