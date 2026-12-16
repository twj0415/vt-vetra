import { Image as ImageIcon } from "lucide-react";
import { ImageSettingsPanel, imageQualityLabel, imageSizeLabel } from "@/components/image-settings-panel";
import { canvasThemes } from "@/lib/canvas-theme";
import { modelCapabilityConfigFor, normalizeImageValue } from "@/lib/model-capabilities";
import { imageAnimatedGifSupported, normalizeImageAnimation } from "@/lib/image-animation";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import { resolveModelRequestConfig, type AiConfig } from "@/stores/use-config-store";
import { seedreamProtocolFamily } from "@/lib/seedream-image";
import { CanvasMediaSettingsPopover, type MediaPopoverProps } from "./canvas-media-settings-popover";

type CanvasImageSettingsPopoverProps = MediaPopoverProps & {
    config: AiConfig;
    onConfigChange: (key: keyof AiConfig, value: string) => void;
    onMissingConfig?: () => void;
    getPopupContainer?: (triggerNode: HTMLElement) => HTMLElement;
    autoAdjustOverflow?: boolean;
    showCount?: boolean;
    showAnimation?: boolean;
};

export function CanvasImageSettingsPopover({ config, onConfigChange, showCount = true, showAnimation = false, summaryOverride, ...popover }: CanvasImageSettingsPopoverProps) {
    const theme = canvasThemes[useActiveTheme()];
    const model = config.model || config.imageModel;
    const profile = modelCapabilityConfigFor(config, model).image!;
    const normalized = normalizeImageValue(profile, config);
    const animation = showAnimation ? normalizeImageAnimation(profile, config) : undefined;
    const animated = animation?.imageOutputFormat === "gif";
    const seedream = seedreamProtocolFamily(model, resolveModelRequestConfig(config, model).interfaceType);
    const summaryParts = [
        ...(seedream && config.seedreamMode === "layers" ? ["图层拆分"] : []),
        ...(animated ? ["GIF", `${animation?.gifFrameCount} 帧`] : profile.size.parameter !== "none" ? [imageSizeLabel(normalized.size, profile.size.maxPixels)] : []),
        ...(profile.quality.supported ? [imageQualityLabel(normalized.quality)] : []),
        ...(seedream && seedream !== "pro" && seedream !== "flash" && Number(config.seedreamMaxImages) > 1 ? [`每批最多 ${config.seedreamMaxImages} 张`] : []),
        ...(showCount ? [`${normalized.count} ${seedream ? "批" : "张"}`] : []),
        ...(!animated && profile.transparentBackground.supported && normalized.transparentBackground === "true" ? ["透明"] : []),
    ];
    const hasSettings = profile.size.parameter !== "none" || profile.quality.supported || profile.transparentBackground.supported || showCount || (showAnimation && imageAnimatedGifSupported(profile));
    if (!hasSettings) return null;
    return <CanvasMediaSettingsPopover {...popover} title="图像设置" theme={theme} summary={summaryOverride || summaryParts.join(" · ")} icon={<ImageIcon size={14} aria-hidden />}>
        <ImageSettingsPanel config={config} onConfigChange={onConfigChange} theme={theme} showTitle={false} showCount={showCount} showAnimation={showAnimation} className="" />
    </CanvasMediaSettingsPopover>;
}
