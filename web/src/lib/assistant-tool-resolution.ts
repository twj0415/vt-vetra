// 判断一次失败的工具调用后来有没有被同一步的重试补上。
// 过程区与画布失败提示共用这一处规则：一边已不再提示的失败，另一边也不能算“未完成”。
import type { AgentToolCall } from "@/services/api/agent-assistant";

// 宿主给模型的工具名把操作 ID 里的点换成下划线（canvas_node_update），记录里两种写法都会出现。
const toolKey = (tool: string) => tool.replace(/[._-]/g, "").toLowerCase();
export const isCreationQuestion = (tool: string) => toolKey(tool) === "creationquestion";
export const isGenerationContextSubmit = (tool: string) => toolKey(tool) === "generationcontextsubmit";

const MEDIA_TOOLS = new Set(["mediaoverview", "mediainspect", "mediacheck"]);
// 重试时必然变化的画布版本和幂等键，不属于这一步的身份。
const RETRY_KEYS = new Set(["expectedRevision", "operationId", "opId"]);
// 媒体重试可以补上第一次缺的资源或版本；改掉已有的值就是另一份素材或另一个版本。
const MEDIA_FILLABLE_KEYS = new Set(["resourceId", "expectedVersion"]);

/** 同一步的身份：修改看节点，连线看两端，媒体按完整参数；没有明确身份的工具返回 null。 */
export function assistantToolTarget(call: Pick<AgentToolCall, "tool" | "args">): string | null {
    const args = call.args || {};
    const tool = toolKey(call.tool);
    if (MEDIA_TOOLS.has(tool)) return `media:${stableJson(args)}`;
    switch (tool) {
        case "canvasnodeupdate":
            return `update:${stableJson([args.canvasId, args.nodeId, Object.keys(args.patch ?? {}).sort()])}`;
        case "canvasassetsimport":
        case "canvasnodesupdate":
        case "canvasnodesconfigure":
        case "canvasscriptrowsappend":
        case "canvasscriptrowremove":
        case "canvasnodesarrange":
        case "canvasedgescreate":
        case "canvascharactersave":
        case "canvasscriptcreate":
        case "canvasbatchrowsappend":
        case "canvasstoryboardgroupcreate":
            return `${tool}:${stableJson(withoutRetryKeys(args))}`;
        case "canvasscriptrowupdate":
            return typeof args.nodeId === "string" && Array.isArray(args.patches) && args.patches.length
                ? `rows:${stableJson([args.canvasId, args.nodeId, args.patches])}`
                : null;
        case "canvasnodemove":
            return `move:${String(args.nodeId ?? "")}`;
        case "canvastimelineupdate":
            return "timeline";
        case "canvasedgecreate":
            return `edge:${String(args.fromNodeId ?? "")}>${String(args.toNodeId ?? "")}`;
        case "canvasgenerationpropose":
            // 节点顺序不同仍是同一组节点的生成建议。
            return `propose:${Array.isArray(args.nodeIds) ? args.nodeIds.map(String).sort().join("|") : ""}`;
        case "creationquestion":
            // 问题改了措辞或选项后发出成功，就是这一步完成了。
            return "question";
        default:
            return null;
    }
}

function stableJson(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
    if (value && typeof value === "object") {
        const record = value as Record<string, unknown>;
        return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
    }
    return JSON.stringify(value) ?? "null";
}

function withoutRetryKeys(args: Record<string, unknown>) {
    const target = Object.fromEntries(Object.entries(args).filter(([key]) => !RETRY_KEYS.has(key)));
    if (target.readView && typeof target.readView === "object") {
        target.readView = Object.fromEntries(Object.entries(target.readView).filter(([key]) => key !== "expectedRevision"));
    }
    return target;
}

/** 同一素材补上第一次缺的资源或版本后成功；不合并不同素材、片段或已有版本。 */
function mediaRetryFilledMissing(before: Record<string, unknown>, after: Record<string, unknown>) {
    if (!before.nodeId && !before.assetId) return false;
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    return [...keys].every(key => stableJson(before[key]) === stableJson(after[key])
        || MEDIA_FILLABLE_KEYS.has(key) && before[key] === undefined && after[key] !== undefined);
}

function retriedSuccessfully(call: AgentToolCall, later: AgentToolCall, generationContextAccepted: boolean): boolean {
    const tool = toolKey(call.tool);
    if (later.isError || toolKey(later.tool) !== tool) return false;
    // 生成准备是每轮一次的结果提交。宿主结算后才能确认重试成功。
    if (isGenerationContextSubmit(call.tool)) return generationContextAccepted && later.isError === false;
    const target = assistantToolTarget(call);
    // 添加节点、设置生成参数和读取等操作按完整参数匹配，版本和幂等键除外。
    if (target === null) return stableJson(withoutRetryKeys(call.args || {})) === stableJson(withoutRetryKeys(later.args || {}));
    if (assistantToolTarget(later) === target) return true;
    // 工具相同才会走到这里，所以 overview 不会替 inspect 补上失败。
    return MEDIA_TOOLS.has(tool) && mediaRetryFilledMissing(call.args || {}, later.args || {});
}

/** 第 index 次调用失败，且之后有同一步的成功重试。 */
export function assistantFailureResolved(calls: AgentToolCall[], index: number, generationContextAccepted = false): boolean {
    const call = calls[index];
    return Boolean(call?.isError) && calls.slice(index + 1).some(later => retriedSuccessfully(call, later, generationContextAccepted));
}

/** 已被重试补上的失败调用 ID；没有调用 ID 的旧记录无法对应，保持原样显示。 */
export function assistantResolvedFailureIds(calls: AgentToolCall[] | undefined, generationContextAccepted = false): Set<string> {
    const list = calls || [];
    return new Set(list.flatMap((call, index) => call.toolCallId && assistantFailureResolved(list, index, generationContextAccepted) ? [call.toolCallId] : []));
}
