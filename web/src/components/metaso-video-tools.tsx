import { Button } from "antd";
import { generationParameters } from "@/lib/generation-parameters";
import { modelCapabilityConfigFor } from "@/lib/model-capabilities";
import type { AiConfig } from "@/stores/use-config-store";

export function MetasoVideoUpgrade({ config, prompt, onPrompt, hasReferences }: {
    config: AiConfig;
    prompt: string;
    onPrompt: (text: string) => void;
    hasReferences: boolean;
}) {
    const { options } = generationParameters(config);
    const byId = options.mode === "regeneration";
    const baseVideo = options.mode === "base_video";
    const video = modelCapabilityConfigFor(config, config.model).video!;
    // An upgrade takes the original clip's duration, independent of the presets for new clips.
    const upgradeLimit = Math.min(15, video.maxDurationByResolution?.["2K"] ?? 15, video.duration.selection === "range" ? video.duration.max ?? 15 : 15);

    return <div className="generation-tools" data-canvas-no-zoom>
        {byId && <p>使用同账号 7 天内成功的 768P 任务（最多 {upgradeLimit} 秒）。请移除参考素材，提示词沿用原任务。</p>}
        {baseVideo && <p>请填原任务最终提示词并保留原参考素材。最后一个视频应为 24 fps、有音轨的 768P 源视频，输出固定为 2K，最长 {upgradeLimit} 秒。</p>}
        {byId && !prompt.trim() && <Button size="small" disabled={!options.source_task_id || hasReferences} onClick={() => onPrompt("将原 768P 视频升级至 2K，沿用原任务提示词和素材。")}>填入升级说明</Button>}
    </div>;
}
