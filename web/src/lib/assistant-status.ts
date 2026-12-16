import { creativeCopy } from "@/constants/creative-copy";

export type AssistantStatusAction = "model-settings" | "retry";

export type AssistantStatusNotice = {
    text: string;
    actionLabel?: string;
    action?: AssistantStatusAction;
    starting?: boolean;
    tone?: "error" | "warning" | "loading";
};

const ASSISTANT = creativeCopy.assistantName;

export const ASSISTANT_UNAVAILABLE_FALLBACK = `${ASSISTANT}暂时用不了，请稍后再试`;

export function assistantStatusNotice(reason: string | undefined): AssistantStatusNotice {
    switch (reason) {
        case "model_not_configured":
            return { text: "配置模型后即可开始创作", actionLabel: "去配置", action: "model-settings" };
        case "model_protocol_unsupported":
            return { text: `当前模型不支持${ASSISTANT}，请更换模型`, actionLabel: "去配置", action: "model-settings" };
        case "credential_missing":
            return { text: "请先配置模型的 API Key", actionLabel: "去配置", action: "model-settings" };
        case "model_limits_invalid":
            return { text: "模型的上下文窗口或输出上限配置无效，请重新保存", actionLabel: "去配置", action: "model-settings" };
        case "model_tool_parameter_mode_invalid":
            return { text: "工具参数模式配置无效，请重新保存该文本模型的设置", actionLabel: "去配置", action: "model-settings" };
        // 模型已经配好，是本机运行时没能初始化：重试或重启，而不是去改配置。
        case "model_runtime_init_failed":
            return { text: `${ASSISTANT}的模型没有初始化成功，请重试；仍不行请重启应用`, actionLabel: "重试", action: "retry", tone: "error" };
        case "host_starting":
            return { text: `${ASSISTANT}正在启动…`, starting: true, tone: "loading" };
        case "host_busy":
            return { text: `${ASSISTANT}正在处理任务，请稍后重试`, actionLabel: "重试", action: "retry" };
        case "host_start_failed":
        case "host_unreachable":
            return { text: `${ASSISTANT}连接失败，请重试`, actionLabel: "重试", action: "retry", tone: "error" };
        default:
            return { text: ASSISTANT_UNAVAILABLE_FALLBACK, actionLabel: "重试", action: "retry", tone: "error" };
    }
}
