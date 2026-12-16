import { configureApiRuntime } from "./fixtures/browser-api-runtime";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

/**
 * NDJSON 回合流的确定性边界用例：分片切割、末尾无换行、中途断流。
 * 全部用内存流，不调用模型。
 */

test("参考素材读取失败显示具体恢复方向", () => {
    expect(agentAssistantFailureText("media_probe_failed")).toContain("媒体工具");
    expect(agentAssistantFailureText("media_image_invalid")).toContain("无法解码");
    expect(agentAssistantFailureText("scope_denied")).toContain("对话不能使用所引用的内容");
    expect(agentAssistantFailureText("scope_denied")).not.toContain("助手暂时不可用");
});

const requests: Array<{ url: string; method: string; body: string }> = [];

test("生成准备失败显示具体原因，不误报助手不可用", () => {
    expect(agentAssistantFailureText("generation_context_raw_prompt_changed")).toContain("改写了你的原文");
    expect(agentAssistantFailureText("generation_context_changed")).toContain("对话内容已更新");
    expect(agentAssistantFailureText("generation_context_conflict")).toContain("与本次请求不一致");
    expect(agentAssistantFailureText("generation_context_too_large")).toContain("减少");
    for (const reason of ["generation_context_raw_prompt_changed", "generation_context_invalid", "generation_context_invalid_reference",
        "generation_context_incompatible_reference", "generation_context_ambiguous_reference", "generation_context_invalid_operation",
        "generation_context_invalid_constraints", "generation_context_changed", "generation_context_conflict", "generation_context_too_large"]) {
        expect(agentAssistantFailureText(reason)).toContain("还没开始生成");
        expect(agentAssistantFailureText(reason)).not.toContain("助手暂时不可用");
    }
});
let chatResponse: (() => Response | Promise<Response>) | null = null;
let sessionResponse: (() => Response) | null = null;

const { ApiError, http, apiClient } = await import("@/services/api/request");
const requestRuntime = await import("@/services/api/request");
let previousFetch: typeof fetch;
let previousBaseURL: string;
let previousDesktopToken: unknown, previousBootstrapToken: unknown;
let httpGetSpy: ReturnType<typeof spyOn>, httpPostSpy: ReturnType<typeof spyOn>;
const { setActiveUserScope } = await import("@/lib/user-scope");
const {
    AgentChatNotAdmittedError,
    AgentObserverInterruptedError,
    AGENT_STREAM_INCOMPLETE_MESSAGE,
    assistantUndoFailure,
    agentAssistantFailureText,
    cancelAgentChat,
    steerAgentChat,
    ensureAgentUiSession,
    resetAgentUiSession,
    streamAgentChat,
} = await import("@/services/api/agent-assistant");

test("stalled tool output explains the incomplete round without promising retry or generation success", () => {
    const text = agentAssistantFailureText("model_output_stalled");
    expect(text).toContain("模型中途停止响应");
    expect(text).toContain("已经完成的内容会保留");
    expect(text).not.toContain("自动重试");
});

/** 把整段 NDJSON 按给定分片切开发成流，模拟真实网络分片（可切到单个字节）。 */
function streamOf(chunks: Array<string | Uint8Array>): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    return new ReadableStream({
        start(controller) {
            for (const chunk of chunks) controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
            controller.close();
        },
    });
}

function chatResponseOf(chunks: string[]): Response {
    return new Response(streamOf(chunks), { status: 200, headers: { "Content-Type": "application/x-ndjson" } });
}

function installFetch() {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        requests.push({ url, method: init?.method || "GET", body: String(init?.body || "") });
        if (url.includes("/api/assistant/chat")) return chatResponse ? chatResponse() : new Response(null, { status: 500 });
        if (url.includes("/api/assistant/cancel")) return cancelResponse();
        if (url.includes("/api/assistant/steer")) return steerResponse();
        if (url.includes("/api/assistant/ui-session")) return new Response(JSON.stringify({ code: 0, data: { token: "ui-token" } }), { status: 200 });
        return new Response("{}", { status: 200 });
    }) as typeof fetch;
}

let cancelResponse: () => Response = () => new Response(JSON.stringify({ code: 0, accepted: true }), { status: 202 });
let steerResponse = () => new Response(JSON.stringify({ code: 0, data: { accepted: true } }), { status: 200 });

beforeEach(() => {
    previousFetch = globalThis.fetch;
    previousBaseURL = requestRuntime.apiBaseURL;
    previousDesktopToken = apiClient.defaults.headers.common["X-Desktop-Token"];
    previousBootstrapToken = apiClient.defaults.headers.common["X-vetra-UI-Bootstrap"];
    configureApiRuntime("http://127.0.0.1:54321/api", "");
    httpGetSpy = spyOn(http, "get").mockImplementation(async () => ({ available: true }) as never);
    httpPostSpy = spyOn(http, "post").mockImplementation(async () => {
        const response = sessionResponse ? sessionResponse() : new Response(JSON.stringify({ code: 0, data: { token: "ui-token" } }), { status: 200, headers: { "Content-Type": "application/json" } });
        if (!response.ok) throw new ApiError("session failed", { status: response.status });
        const payload = await response.json();
        return payload.data;
    });
    requests.length = 0;
    chatResponse = null;
    sessionResponse = null;
    cancelResponse = () => new Response(JSON.stringify({ code: 0, accepted: true }), { status: 202 });
    resetAgentUiSession();
    steerResponse = () => new Response(JSON.stringify({ code: 0, data: { accepted: true } }), { status: 200 });
    installFetch();
});

afterEach(() => {
    resetAgentUiSession();
    globalThis.fetch = previousFetch;
    httpGetSpy.mockRestore();
    httpPostSpy.mockRestore();
    configureApiRuntime(previousBaseURL, String(previousDesktopToken || ""), previousBootstrapToken ? String(previousBootstrapToken) : undefined);
    if (previousDesktopToken === undefined) delete apiClient.defaults.headers.common["X-Desktop-Token"];
});

const TURN_END = JSON.stringify({ type: "turn_end", reply: "完成", toolCalls: [], error: null, cancelled: false });

test("已采纳回答与已保存画布进度均早于最终回执", async () => {
    const progress = { revisionBefore: 10, revisionAfter: 11, createdNodeIds: ["n1"], updatedNodeIds: [], createdEdgeIds: [] };
    chatResponse = () => chatResponseOf([
        JSON.stringify({ type: "questions_accepted", turnId: "t1" }) + "\n",
        JSON.stringify({ type: "lifecycle", phase: "tool_end", success: true, canvasProgress: progress }) + "\n",
        TURN_END,
    ]);
    const events: unknown[] = [];
    await streamAgentChat("c1", "确定", {
        onQuestionsAccepted: () => events.push("accepted"),
        onLifecycle: event => events.push(event.canvasProgress),
        onTurnEnd: () => events.push("end"),
    });
    expect(events).toEqual(["accepted", progress, "end"]);
});

test("上下文用量流在分片后独立更新，不把用量事件当成轮次结束", async () => {
    const usage = { sessionId: "s1", modelId: "m", usedTokens: 67000, contextWindow: 128000, outputReserveTokens: 16384, estimated: true };
    const line = JSON.stringify({ type: "context_usage", sessionId: "s1", usage });
    chatResponse = () => chatResponseOf([line.slice(0, 19), line.slice(19) + "\n", TURN_END + "\n"]);
    const updates: unknown[] = [];
    let ended = false;
    await streamAgentChat("c1", "hello", { onContextUsage: value => { expect(ended).toBe(false); updates.push(value); }, onTurnEnd: () => { ended = true; } });
    expect(updates).toEqual([usage]);
    expect(ended).toBe(true);
});

describe("创作助手回合流边界", () => {
    test("观察流失败保留原因和已收到文字，不伪造结束或自动重发", async () => {
        const deltas: string[] = [];
        let ended = false;
        chatResponse = () => chatResponseOf([
            JSON.stringify({ type: "text_delta", delta: "已经收到的内容" }) + "\n",
            JSON.stringify({ type: "observer_error", reason: "session_store_closed" }) + "\n",
        ]);
        const cause = await streamAgentChat({ kind: "creation", id: "chat" }, "你好", {
            onDelta: delta => deltas.push(delta),
            onTurnEnd: () => { ended = true; },
        }, { clientRequestId: "same-request" }).catch(error => error);
        expect(cause).toBeInstanceOf(AgentObserverInterruptedError);
        expect(cause.reason).toBe("session_store_closed");
        expect(deltas).toEqual(["已经收到的内容"]);
        expect(ended).toBe(false);
        expect(requests.filter(item => item.url.includes("/assistant/chat"))).toHaveLength(1);
    });
    test("交接会话身份在 observer_error 和断流前交给界面，不能冒充回合完成", async () => {
        let sessionId = "legacy-session";
        let ended = false;
        chatResponse = () => chatResponseOf([
            JSON.stringify({ type: "session", sessionId: "durable:successor" }) + "\n",
            JSON.stringify({ type: "observer_error", reason: "interrupted" }) + "\n",
        ]);
        await expect(streamAgentChat("c1", "继续", {
            onSession: value => { sessionId = value; },
            onTurnEnd: () => { ended = true; },
        })).rejects.toThrow(AGENT_STREAM_INCOMPLETE_MESSAGE);
        expect(sessionId).toBe("durable:successor");
        expect(ended).toBe(false);
    });
    test("运行中补充只发文字和当前会话，不创建新回合或附加素材", async () => {
        await steerAgentChat("c1", "s1", "结尾换成蛋糕");
        const calls = requests.filter(item => item.url.includes("/assistant/steer"));
        expect(calls).toHaveLength(1);
        expect(JSON.parse(calls[0]!.body)).toEqual({ canvasId: "c1", sessionId: "s1", message: "结尾换成蛋糕", skillMode: "default" });
        expect(requests.some(item => item.url.includes("/assistant/chat"))).toBe(false);
    });
    test("附件和技能只发送保存后的描述，chat 与 steer 不携带本地预览或内容", async () => {
        const attachment = { resourceId: "r1", assetId: "a1", kind: "image" as const, name: "参考.png", mimeType: "image/png", bytes: 100, purpose: "style" as const, dataUrl: "data:image/png;base64,DO_NOT_SEND", file: "local-file" };
        const skill = { skillId: "s1", versionId: "v1", contentHash: "a".repeat(64), skillName: "分镜", version: "1" };
        chatResponse = () => chatResponseOf([`${TURN_END}\n`]);
        await streamAgentChat("c1", "", {}, { attachments: [attachment], skills: [skill], references: [{ kind: "asset", id: "a1" }] });
        const body = JSON.parse(requests.find(item => item.url.includes("/assistant/chat"))!.body);
        expect(body.message).toBe(""); expect(body.attachments[0].dataUrl).toBeUndefined(); expect(body.attachments[0].file).toBeUndefined();
        expect(body.skills).toEqual([{ skillId: "s1", versionId: "v1", contentHash: "a".repeat(64) }]);
        await steerAgentChat("c1", "current", "", { attachments: [attachment], skills: [skill], references: [{ kind: "asset", id: "a1" }] });
        const supplement = JSON.parse(requests.find(item => item.url.includes("/assistant/steer"))!.body);
        expect(supplement.attachments).toEqual(body.attachments); expect(supplement.skills).toEqual(body.skills); expect(supplement.references).toEqual(body.references);
    });

    test("补充要求只有明确收到才报告成功，拒绝或断线不自动重发", async () => {
        for (const response of [
            () => new Response(JSON.stringify({ code: 409, reason: "session_not_running" }), { status: 409 }),
            () => new Response(JSON.stringify({ code: 0, data: {} }), { status: 200 }),
            () => new Response("not JSON", { status: 200 }),
        ]) {
            requests.length = 0;
            steerResponse = response;
            await expect(steerAgentChat("c1", "s1", "只改结尾")).rejects.toThrow();
            expect(requests.filter(item => item.url.includes("/assistant/steer"))).toHaveLength(1);
        }
    });
    test("身份切换后不会复用凭据，旧签发也不能跨身份回写", async () => {
        let issued = 0;
        sessionResponse = () => new Response(JSON.stringify({ data: { token: `token-${++issued}`, expiresAt: new Date(Date.now() + 1_800_000).toISOString() } }));
        try {
            setActiveUserScope("a");
            expect(await ensureAgentUiSession()).toBe("token-1");
            setActiveUserScope("b");
            const stale = ensureAgentUiSession().catch((error: Error) => error);
            setActiveUserScope("a");
            expect(await ensureAgentUiSession()).toBe("token-3");
            expect(await stale).toBeInstanceOf(Error);
            expect((await stale as Error).message).toContain("账号已切换");
            expect(await ensureAgentUiSession()).toBe("token-3");
        } finally { setActiveUserScope(null); }
    });

    test("临近30分钟过期前续签，并发调用共用一次签发", async () => {
        let now = Date.parse("2026-10-02T00:00:00Z");
        const clock = spyOn(Date, "now").mockImplementation(() => now);
        let issued = 0;
        sessionResponse = () => new Response(JSON.stringify({ data: { token: `token-${++issued}`, expiresAt: new Date(now + 30 * 60_000).toISOString() } }));
        try {
            expect(await Promise.all([ensureAgentUiSession(), ensureAgentUiSession()])).toEqual(["token-1", "token-1"]);
            now += 29 * 60_000;
            expect(await ensureAgentUiSession()).toBe("token-1");
            now += 30_000;
            expect(await ensureAgentUiSession()).toBe("token-2");
            expect(issued).toBe(2);
        } finally { clock.mockRestore(); }
    });

    test("reset 后旧签发不能回写或返回旧凭据", async () => {
        let issued = 0;
        sessionResponse = () => new Response(JSON.stringify({ data: { token: `token-${++issued}`, expiresAt: new Date(Date.now() + 1_800_000).toISOString() } }));
        const stale = ensureAgentUiSession().catch((error: Error) => error);
        resetAgentUiSession();
        expect(await ensureAgentUiSession()).toBe("token-2");
        expect(await stale).toBeInstanceOf(Error);
        expect((await stale as Error).message).toContain("当前页面会话已更新");
        expect(await ensureAgentUiSession()).toBe("token-2");
    });

    test("明确的403接纳拒绝清除旧凭据但绝不自动重放消息", async () => {
        let issued = 0;
        sessionResponse = () => new Response(JSON.stringify({ data: { token: `token-${++issued}`, expiresAt: new Date(Date.now() + 1_800_000).toISOString() } }));
        chatResponse = () => new Response(JSON.stringify({ reason: "unauthenticated" }), { status: 403, headers: { "X-vetra-Turn-Admission": "rejected" } });
        await expect(streamAgentChat("c1", "hi", {})).rejects.toBeInstanceOf(AgentChatNotAdmittedError);
        expect(requests.filter((r) => r.url.endsWith("/chat"))).toHaveLength(1);
        expect(await ensureAgentUiSession()).toBe("token-2");
    });

    test("签发失败没有发送chat，按未接纳处理", async () => {
        sessionResponse = () => new Response("", { status: 403 });
        await expect(streamAgentChat("c1", "hi", {})).rejects.toBeInstanceOf(AgentChatNotAdmittedError);
        expect(requests).toHaveLength(0);
    });

    test("引用素材拒绝保留具体恢复方向，不冒充助手不可用或自动重发", async () => {
        for (const reason of ["invalid_media_target", "media_not_referenced", "asset_not_found", "resource_not_ready", "assistant_reference_invalid", "invalid_argument"]) {
            chatResponse = () => new Response(JSON.stringify({ reason, msg: "private diagnostic" }), { status: 400, headers: { "X-vetra-Turn-Admission": "rejected" } });
            const error = await streamAgentChat({ kind: "creation", id: "chat" }, "参考这张图生成图片", {}, { clientRequestId: "image-reference", attachments: [{ resourceId: "r1", assetId: "a1", kind: "image", name: "生成图片", mimeType: "image/png", bytes: 100, purpose: "analysis" }] }).catch(error => error);
            expect(error).toBeInstanceOf(AgentChatNotAdmittedError);
            expect(error.reason).toBe(reason);
            expect(error.status).toBe(400);
            expect(error.message).toContain("素材");
            expect(error.message).not.toContain("暂时不可用");
            expect(error.message).not.toContain("private diagnostic");
        }
        expect(requests.filter(item => item.url.endsWith("/chat"))).toHaveLength(6);
    });

    test("冲突回执只接受已验证的身份和明确状态，不自动重发", async () => {
        for (const receipt of [{ turnId: "a".repeat(64), state: "settled" }, { turnId: "b".repeat(64), state: "open" }, { turnId: "bad-id", state: "settled" }, { turnId: "c".repeat(64), state: "unknown" }]) {
            chatResponse = () => new Response(JSON.stringify({ reason: "turn_id_conflict", details: { conflictingTurn: receipt }, msg: "private diagnostic" }), { status: 409, headers: { "X-vetra-Turn-Admission": "rejected" } });
            const error = await streamAgentChat({ kind: "creation", id: "chat" }, "当前修改", {}, { clientRequestId: "original" }).catch(error => error);
            expect(error).toBeInstanceOf(AgentChatNotAdmittedError);
            expect(error.reason).toBe("turn_id_conflict");
            expect(error.conflictingTurn).toEqual(receipt.turnId.length === 64 && receipt.state !== "unknown" ? receipt : undefined);
            expect(error.message).not.toContain("private diagnostic");
        }
        expect(requests.filter(item => item.url.endsWith("/chat"))).toHaveLength(4);
    });

    test("签发失败保留结构化原因并明确消息未发送", async () => {
        const failure = new ApiError("private diagnostic", { status: 403, reason: "desktop_token_required" });
        httpPostSpy.mockRejectedValue(failure);
        const error = await ensureAgentUiSession().catch(error => error);
        expect(error.message).toContain("桌面连接已失效");
        expect(error.cause).toBe(failure);
        expect(error.message).not.toContain("private diagnostic");
        expect(requests).toHaveLength(0);
        httpPostSpy.mockRejectedValue(new ApiError("private diagnostic", { status: 503 }));
        await expect(streamAgentChat("c1", "hi", {})).rejects.toThrow("消息尚未发送");
        expect(requests).toHaveLength(0);
        httpPostSpy.mockRejectedValue(new ApiError("private diagnostic", { status: 403, reason: "invalid_argument" }));
        await expect(ensureAgentUiSession()).rejects.toThrow("授权已失效");
    });

    test("旧请求延迟返回403不会清除已经续签的新凭据", async () => {
        let issued = 0;
        sessionResponse = () => new Response(JSON.stringify({ data: { token: `token-${++issued}`, expiresAt: new Date(Date.now() + 1_800_000).toISOString() } }));
        let rejectResponse!: (response: Response) => void;
        let sent!: () => void;
        const dispatched = new Promise<void>((resolve) => { sent = resolve; });
        chatResponse = () => {
            sent();
            return new Promise<Response>((resolve) => { rejectResponse = resolve; });
        };
        const oldRequest = streamAgentChat("c1", "hi", {}).catch((error: Error) => error);
        await dispatched;
        resetAgentUiSession();
        expect(await ensureAgentUiSession()).toBe("token-2");
        rejectResponse(new Response(JSON.stringify({ reason: "unauthenticated" }), { status: 403, headers: { "X-vetra-Turn-Admission": "rejected" } }));
        expect(await oldRequest).toBeInstanceOf(AgentChatNotAdmittedError);
        expect(await ensureAgentUiSession()).toBe("token-2");
        expect(issued).toBe(2);
    });

    test("业务入场回执在没有session事件时仍提供原轮次身份，不能当作完成", async () => {
        const admitted: Array<string | undefined> = [];
        chatResponse = () => new Response(streamOf([]), { headers: { "X-vetra-Turn-Admission": "admitted", "X-vetra-Turn-Id": "persisted-turn" } });
        await expect(streamAgentChat("c1", "hi", { onAdmitted: id => admitted.push(id) })).rejects.toBeInstanceOf(AgentObserverInterruptedError);
        expect(admitted).toEqual(["persisted-turn"]);
        chatResponse = () => new Response(JSON.stringify({ reason: "host_unreachable" }), { status: 503, headers: { "X-vetra-Turn-Admission": "admitted", "X-vetra-Turn-Id": "failed-turn" } });
        await expect(streamAgentChat("c1", "hi", { onAdmitted: id => admitted.push(id) })).rejects.toBeInstanceOf(Error);
        expect(admitted).toEqual(["persisted-turn", "failed-turn"]);
        expect(requests.filter(request => request.url.endsWith("/chat"))).toHaveLength(2);
    });

    test("没有明确拒绝标记的HTTP错误和已接纳断流继续视为结果未知", async () => {
        for (const admission of [null, "unknown", "admitted"]) {
            chatResponse = () => new Response(JSON.stringify({ reason: "host_unreachable" }), { status: 503, headers: admission ? { "X-vetra-Turn-Admission": admission } : {} });
            const error = await streamAgentChat("c1", "hi", {}).catch((e: unknown) => e);
            expect(error).toBeInstanceOf(Error);
            expect(error).not.toBeInstanceOf(AgentChatNotAdmittedError);
        }
        chatResponse = () => chatResponseOf([`{"type":"text_delta","delta":"半截"}\n`]);
        const error = await streamAgentChat("c1", "hi", {}).catch((e: unknown) => e);
        expect(error).not.toBeInstanceOf(AgentChatNotAdmittedError);
        expect(requests.filter((r) => r.url.endsWith("/chat"))).toHaveLength(4);
    });
	 test("对话和取消连接当前桌面运行时地址", async () => {
		chatResponse = () => chatResponseOf([TURN_END + "\n"]);
		await streamAgentChat("canvas-1", "test", {});
		await cancelAgentChat("canvas-1");
		expect(requests.map((request) => request.url)).toEqual([
			"http://127.0.0.1:54321/api/assistant/chat",
			"http://127.0.0.1:54321/api/assistant/cancel",
		]);
	 });
    test("分片切割（含跨行与多字节中文）仍能完整取回增量与最终回合", async () => {
        const line = JSON.stringify({ type: "text_delta", delta: "雨夜巷口" }) + "\n";
        const bytes = new TextEncoder().encode(line + TURN_END + "\n");
        // 在每个字节边界切一刀：任何依赖「一次读到整行」的实现都会露馅，
        // 同时覆盖中文被切断在多字节序列中间的情况。
        const chunks: Uint8Array[] = [];
        for (let index = 0; index < bytes.length; index += 1) chunks.push(bytes.slice(index, index + 1));
        chatResponse = () => new Response(streamOf(chunks), { status: 200 });

        const deltas: string[] = [];
        let ended = 0;
        await streamAgentChat("c1", "hi", { onDelta: (delta) => deltas.push(delta), onTurnEnd: () => { ended += 1; } });

        expect(deltas.join("")).toBe("雨夜巷口");
        expect(ended).toBe(1);
    });

    test("最后一行没有换行符也要处理（不能丢尾部）", async () => {
        chatResponse = () => chatResponseOf([`${JSON.stringify({ type: "text_delta", delta: "尾" })}\n`, TURN_END]);

        const deltas: string[] = [];
        let reply = "";
        await streamAgentChat("c1", "hi", { onDelta: (delta) => deltas.push(delta), onTurnEnd: (end) => { reply = end.reply; } });

        expect(deltas.join("")).toBe("尾");
        expect(reply).toBe("完成");
    });

    test("流结束但没有最终回合事件 → 显式未完成错误，不当成功", async () => {
        chatResponse = () => chatResponseOf([`${JSON.stringify({ type: "text_delta", delta: "半截" })}\n`]);

        await expect(streamAgentChat("c1", "hi", { onDelta: () => {} })).rejects.toThrow(AGENT_STREAM_INCOMPLETE_MESSAGE);
    });

    test("损坏的 JSON 行 → 显式未完成错误，不再被 continue 吞掉", async () => {
        chatResponse = () => chatResponseOf(["{ this is not json }\n", `${TURN_END}\n`]);

        await expect(streamAgentChat("c1", "hi", {})).rejects.toThrow(AGENT_STREAM_INCOMPLETE_MESSAGE);
    });

    test("中途断流（reader 抛错）向上抛出，不当作正常结束", async () => {
        const encoder = new TextEncoder();
        chatResponse = () => new Response(new ReadableStream({
            start(controller) {
                controller.enqueue(encoder.encode(`${JSON.stringify({ type: "text_delta", delta: "半" })}\n`));
                controller.error(new Error("network down"));
            },
        }), { status: 200 });

        await expect(streamAgentChat("c1", "hi", {})).rejects.toThrow("network down");
    });

    test("宿主返回 error 的回合 → 用户可见失败，且不泄露实现者术语", async () => {
        chatResponse = () => chatResponseOf([`${JSON.stringify({ type: "turn_end", reply: "", toolCalls: [], error: "TypeError: x is not a function", cancelled: false })}\n`]);

        await expect(streamAgentChat("c1", "hi", {})).rejects.toThrow("这一回合没有完成，请再试一次");
    });

    test("文本失败终态透传日志原因和建议", async () => {
        const failureSummary = { reason: "提示词或参考素材未通过内容安全审核", action: "请调整提示词或参考素材后重新生成" };
        chatResponse = () => chatResponseOf([JSON.stringify({ type: "turn_end", reply: "", toolCalls: [], error: "blocked", errorReason: "model_error", failureSummary, cancelled: false }) + "\n"]);
        let received: unknown;
        await expect(streamAgentChat("c1", "hi", { onTurnEnd: end => { received = end.failureSummary; } })).rejects.toThrow();
        expect(received).toEqual(failureSummary);
    });

    test("lifecycle 事件不会把回合当成结束，agent_end 也不结算", async () => {
        const lifecycle = JSON.stringify({ type: "lifecycle", phase: "compaction", reason: "threshold" });
        const agentEnd = JSON.stringify({ type: "agent_end", willRetry: false, messages: [] });
        chatResponse = () => chatResponseOf([`${lifecycle}\n`, `${agentEnd}\n`]);
        const phases: string[] = [];
        await expect(streamAgentChat("c1", "hi", {
            onLifecycle: (event) => { phases.push(event.phase); },
        })).rejects.toThrow(AGENT_STREAM_INCOMPLETE_MESSAGE);
        expect(phases).toEqual(["compaction"]);
    });

    test("cancelled 回合按正常结束处理", async () => {
        chatResponse = () => chatResponseOf([`${JSON.stringify({ type: "turn_end", reply: "已停止", toolCalls: [], error: null, cancelled: true })}\n`]);

        let cancelled = false;
        await streamAgentChat("c1", "hi", { onTurnEnd: (end) => { cancelled = end.cancelled; } });

        expect(cancelled).toBe(true);
    });

    test("停止失败（404 会话不存在）必须抛出，不能当成已停止", async () => {
        cancelResponse = () => new Response(JSON.stringify({ code: 404, reason: "session_not_found" }), { status: 404 });

        await expect(cancelAgentChat("c1")).rejects.toThrow();
    });

    test("停止返回业务失败（HTTP 202 但 code 非 0）也要抛出", async () => {
        cancelResponse = () => new Response(JSON.stringify({ code: 500, reason: "internal_error" }), { status: 202 });

        await expect(cancelAgentChat("c1")).rejects.toThrow();
    });

    test("停止成功时不抛错", async () => {
        await expect(cancelAgentChat("c1")).resolves.toBeUndefined();
    });

    test("最终回合带回 turnId、改动清单与生成提议", async () => {
        const end = {
            type: "turn_end",
            turnId: "turn-7",
            reply: "已经建好三个镜头",
            toolCalls: [{ toolCallId: "t1", tool: "canvas.nodes.create" }],
            change: { revisionBefore: 4, revisionAfter: 5, createdNodeIds: ["n1", "n2", "n3"], updatedNodeIds: [], createdEdgeIds: ["e1", "e2"] },
            proposals: [{ proposalId: "p1", kind: "image", nodeIds: ["n1"], model: "seedream-4", modelKey: "ch::seedream-4" }],
            error: null,
            cancelled: false,
        };
        chatResponse = () => chatResponseOf([`${JSON.stringify(end)}\n`]);

        let received: Record<string, unknown> | null = null;
        await streamAgentChat("c1", "hi", { onTurnEnd: (value) => { received = value as unknown as Record<string, unknown>; } });

        expect(received).not.toBeNull();
        expect(received!.turnId).toBe("turn-7");
        expect(received!.change).toEqual(end.change);
        expect(received!.proposals).toEqual(end.proposals);
    });

    test("旧格式（没有 turnId / change / proposals）仍然按成功结束", async () => {
        chatResponse = () => chatResponseOf([`${TURN_END}\n`]);
        let received: Record<string, unknown> | null = null;
        await streamAgentChat("c1", "hi", { onTurnEnd: (value) => { received = value as unknown as Record<string, unknown>; } });
        expect(received!.turnId).toBeUndefined();
        expect(received!.change).toBeUndefined();
    });

    test("会话不是当前会话时给出可操作的一句话", async () => {
        chatResponse = () => new Response(JSON.stringify({ code: 409, reason: "session_not_current" }), { status: 409 });
        await expect(streamAgentChat("c1", "hi", {}, { sessionId: "stale" })).rejects.toThrow("你已经换到别的对话了，请重新发送这条消息");
    });

    test("指定会话时才把 sessionId 放进请求体", async () => {
        chatResponse = () => chatResponseOf([`${TURN_END}\n`]);
        await streamAgentChat("c1", "hi", {}, { sessionId: "s-1", selectedNodeIds: ["n1"] });
        const chat = requests.find((item) => item.url.includes("/assistant/chat"));
        expect(JSON.parse(chat!.body)).toEqual({ canvasId: "c1", message: "hi", selectedNodeIds: ["n1"], sessionId: "s-1", permissionMode: "canvas", skillMode: "default", agentConfig: { agentSkillLoading: "auto", agentThinkingLevel: "low" } });

        requests.length = 0;
        await streamAgentChat("c1", "hi", {});
        const plain = requests.find((item) => item.url.includes("/assistant/chat"));
        expect(JSON.parse(plain!.body)).toEqual({ canvasId: "c1", message: "hi", selectedNodeIds: [], permissionMode: "canvas", skillMode: "default", agentConfig: { agentSkillLoading: "auto", agentThinkingLevel: "low" } });
    });

    test("每次新回合冻结明确权限，补充不能发送更改权限字段", async () => {
        chatResponse = () => chatResponseOf([`${TURN_END}\n`]);
        for (const permissionMode of ["read-only", "canvas", "full-access"] as const) {
            await streamAgentChat("c1", "hi", {}, { permissionMode });
            expect(JSON.parse(requests.filter(item => item.url.includes("/assistant/chat")).at(-1)!.body).permissionMode).toBe(permissionMode);
        }
        await steerAgentChat("c1", "s1", "补充", { permissionMode: "full-access" } as any);
        expect(JSON.parse(requests.find(item => item.url.includes("/assistant/steer"))!.body)).toEqual({ canvasId: "c1", sessionId: "s1", message: "补充", skillMode: "default" });
    });
});

describe("撤销失败原因", () => {
    test("三种 409 各自可分辨，未知原因归到 unknown", () => {
        // 必须用同一个 ApiError 类，instanceof 才会命中（这里复用真实 API 错误类）。
        const failure = (reason?: string) => new ApiError("failed", { status: 409, reason });
        expect(assistantUndoFailure(failure("canvas_changed_since_turn"))).toBe("canvas_changed");
        expect(assistantUndoFailure(failure("turn_already_undone"))).toBe("already_undone");
        expect(assistantUndoFailure(failure("turn_has_no_change"))).toBe("no_change");
        expect(assistantUndoFailure(failure("brand_new_reason"))).toBe("unknown");
        expect(assistantUndoFailure(new Error("boom"))).toBe("unknown");
    });
});
