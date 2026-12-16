import type { ReactNode } from "react";
import { Volume2, VolumeX } from "lucide-react";
import { RatioIcon, VideoSettingsPanel, videoResolutionLabel, videoSecondsLabel, videoSizeLabel } from "@/components/video-settings-panel";
import { canvasThemes } from "@/lib/canvas-theme";
import { modelCapabilityConfigFor, resolveVideoRatioValue, resolveVideoResolutionValue } from "@/lib/model-capabilities";
import { boolConfig } from "@/lib/seedance-video";
import { isMetasoVideoUpgrade } from "@/lib/generation-parameters";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import type { AiConfig } from "@/stores/use-config-store";
import type { VideoSettingsConstraints } from "@/lib/video-settings-constraints";
import { CanvasMediaSettingsPopover, type MediaPopoverProps } from "./canvas-media-settings-popover";

type CanvasVideoSettingsPopoverProps = MediaPopoverProps & {
    children?: ReactNode;
    taskConstraints?: VideoSettingsConstraints;
    config: AiConfig;
    onConfigChange: (key: keyof AiConfig, value: string) => void;
};

export function CanvasVideoSettingsPopover({ config, onConfigChange, summaryOverride, taskConstraints, children, ...popover }: CanvasVideoSettingsPopoverProps) {
    const theme = canvasThemes[useActiveTheme()];
    const video = modelCapabilityConfigFor(config, config.model).video!;
    const resolution = resolveVideoResolutionValue(video, config.vquality);
    const size = resolveVideoRatioValue(video, config.size);
    const ratio = taskConstraints?.ratioLabel || videoSizeLabel(size);
    const quality = video.resolutions.length ? videoResolutionLabel(resolution) : "";
    const seconds = taskConstraints?.durationLocked ? "随原视频时长" : video.durationSupported === false ? "" : videoSecondsLabel(config.videoSeconds, video, resolution);
    const override = summaryOverride || (isMetasoVideoUpgrade(config) ? "升级至 2K" : "");
    const audio = boolConfig(config.videoGenerateAudio, video.generateAudio.default);
    const Sound = audio ? Volume2 : VolumeX;
    const summary = override || [quality, ratio, seconds, video.generateAudio.supported && (audio ? "有声" : "静音")].filter(Boolean).join(" · ");
    return <CanvasMediaSettingsPopover {...popover} title="视频设置" theme={theme} summary={summary}
        icon={<span className="generation-ratio-icon" aria-hidden><RatioIcon value={override || taskConstraints?.ratioLabel ? "adaptive" : size} /></span>}
        trigger={!override && <>
            <span className="truncate">{[ratio, quality, seconds].filter(Boolean).join("  ")}</span>
            {video.generateAudio.supported && <Sound size={14} aria-hidden />}
        </>}>
        <VideoSettingsPanel config={config} onConfigChange={onConfigChange} theme={theme} taskConstraints={taskConstraints}>
            {children}
        </VideoSettingsPanel>
    </CanvasMediaSettingsPopover>;
}
