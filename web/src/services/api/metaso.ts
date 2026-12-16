import { createChannelTransport } from "./channel-transport";
import { servicePresetFor } from "@/lib/model-service-presets";
import type { ModelChannel } from "@/stores/use-config-store";

const api = "https://metaso.cn/api/minimax/v2";
const videoTasks = `${api}/query/video_generation`;

type Response<T> = { errCode: number; data?: T };
type Page<T> = { items: T[]; total: number };
type Transaction = { id: number; taskId?: number; reason: string; amount: number; balanceAfter: number; createTime: string };
type VideoTask = { id: string; status: string; model: string; task_type: string; resolution: string; duration: number; created_at: number };
type Price = { model: string; taskType: string; resolution: string; outputCreditPerSecond: number; longOutputCreditPerSecond?: number; longOutputThresholdSeconds?: number };
type Prices = { videoGeneration: Price[]; contextIr: { creditPerRequest: number }; imageGeneration: { creditPerImage: number } };
type Usage = { credits: { input: number; output: number }; context_ir?: { credits: number }; total_credits: number };
export type MetasoEstimate = {
    model: string;
    taskType: "GENERATION" | "REGENERATION";
    resolution: string;
    outputVideoSeconds: number;
    inputVideoSeconds: number;
    inputImageCount: number;
    fastMode: boolean;
    contextIrEnabled?: boolean;
};

function metasoTransport(channel: ModelChannel) {
    if (servicePresetFor(channel) !== "metaso") throw new Error("请选择秘塔官方渠道");
    return createChannelTransport({ ...channel, apiFormat: "openai" }, "video");
}

export async function estimateMetasoCredits(channel: ModelChannel, body: MetasoEstimate, signal?: AbortSignal) {
    const result = await metasoTransport(channel).postJson<Response<{ totalCreditCost: number }>>(`${api}/credits/estimate`, body, { signal });
    if (result.errCode !== 0 || typeof result.data?.totalCreditCost !== "number") throw new Error("当前参数暂时无法预估积分");
    return result.data.totalCreditCost;
}

export const metasoStatuses: Record<string, string> = { queued: "排队中", running: "运行中", succeeded: "已完成", failed: "失败", cancelled: "已取消" };
export const metasoTaskTypes: Record<string, string> = { generation: "视频生成", regeneration: "升级 2K", h3_context_ir: "提示词增强" };
export type MetasoTaskFilters = { status?: string; taskType?: string; model?: string; ids?: string };
export type AccountView = "balance" | "prices" | "tasks" | "transactions" | "usage";
export type AccountPage = { rows: string[][]; total?: number };

export async function readMetasoAccount(channel: ModelChannel, view: AccountView, page: number, filters: MetasoTaskFilters, taskId: string, signal: AbortSignal): Promise<AccountPage> {
    const transport = metasoTransport(channel);
    const query = new URLSearchParams({ page_num: String(page), page_size: "20" });
    switch (view) {
        case "balance": {
            const result = await transport.get<{ balance: number; lecture_balance?: number }>(`${api}/credits/balance`, { signal });
            if (typeof result.balance !== "number") throw new Error("未能读取秘塔账户余额");
            return { rows: [["可用积分", String(result.balance)], ["赠送积分", String(result.lecture_balance ?? 0)]] };
        }
        case "prices": {
            const { data, errCode } = await transport.get<Response<Prices>>("https://metaso.cn/api/h3/prices", { signal });
            if (errCode !== 0 || !data?.videoGeneration) throw new Error("暂时无法读取秘塔价格表");
            const rows = data.videoGeneration.map(price => [
                `${price.model} ${price.resolution} ${price.taskType === "REGENERATION" ? "升级" : "生成"}`,
                `${price.outputCreditPerSecond} 积分/秒`,
                price.longOutputThresholdSeconds ? `超过 ${price.longOutputThresholdSeconds} 秒为 ${price.longOutputCreditPerSecond} 积分/秒` : "",
            ]);
            if (data.contextIr) rows.push(["独立提示词增强", `${data.contextIr.creditPerRequest} 积分/次`]);
            if (data.imageGeneration) rows.push(["图片生成", `${data.imageGeneration.creditPerImage} 积分/张`]);
            return { rows };
        }
        case "tasks": {
            if (filters.status) query.set("filter.status", filters.status);
            if (filters.model) query.set("filter.model", filters.model);
            if (filters.taskType) query.set("filter.task_type", filters.taskType);
            const ids = filters.ids?.split(/[,，\s]+/).filter(Boolean) || [];
            if (ids.some(id => !/^[\w-]{1,128}$/.test(id))) throw new Error("请填写有效的任务 ID，多个用逗号分隔");
            if (ids.length) query.set("filter.task_ids", ids.join(","));
            const result = await transport.get<Page<VideoTask>>(`${videoTasks}?${query}`, { signal });
            return { total: result.total, rows: result.items.map(item => [
                item.id, [item.model, metasoTaskTypes[item.task_type], item.resolution, item.duration && `${item.duration} 秒`].filter(Boolean).join(" · "),
                metasoStatuses[item.status] || (item.status === "processing" ? "准备中" : item.status), new Date(item.created_at * 1000).toLocaleString(),
            ]) };
        }
        case "transactions": {
            const result = await transport.get<Page<Transaction>>(`${api}/credits/transactions?${query}`, { signal });
            return { total: result.total, rows: result.items.map(item => [String(item.taskId || ""), item.reason, `${item.amount} 积分`, `余额 ${item.balanceAfter}`, new Date(item.createTime).toLocaleString()]) };
        }
        case "usage": {
            if (!/^[\w-]{1,128}$/.test(taskId)) throw new Error("请填写秘塔任务 ID");
            const result = await transport.get<Usage>(`${videoTasks}/${taskId}/usage`, { signal });
            if (!result.credits || typeof result.total_credits !== "number") throw new Error("当前任务暂无用量明细");
            return { rows: [["输入素材", String(result.credits.input)], ["输出视频", String(result.credits.output)], ["提示词增强", String(result.context_ir?.credits ?? 0)], ["合计积分", String(result.total_credits)]] };
        }
    }
}
