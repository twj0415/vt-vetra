import { IMAGE_RESOLUTIONS, imagePresetForRatio, imageQualityForSelection, imageSizePresets, imageTierAvailable } from "@/lib/image-size-presets";
import type { ImageResolutionTier } from "@/lib/image-resolution-tiers";
import { normalizeImageValue, videoDurationOptions, type ImageCapabilityConfig, type VideoCapabilityConfig } from "@/lib/model-capabilities";
import { gifFrameDurationLabel, imageAnimatedGifSupported, normalizeImageAnimation } from "@/lib/image-animation";
import type { CreationProposalOptions, CreationProposalQuality } from "@/services/api/agent-assistant";

export type ProposalOptionsResult = { options: Record<string, string>; applied: string[]; skipped: string[] };
/** 图片模式当前的取值；GIF 字段取用户保存的原值，不经模型规范化。 */
export type ImageProposalCurrent = { size: string; quality: string; imageOutputFormat?: string; gifFrameCount?: string; gifFrameDurationMs?: string };

export const proposalQualityLabels: Record<CreationProposalQuality, string> = { standard: "标准", high: "高清", max: "最高" };

/** 卡片上展示的建议参数标签，只描述意图，不代表当前模型一定支持。 */
export function proposalOptionLabels(options?: CreationProposalOptions) {
    if (!options) return [];
    return [
        options.aspectRatio,
        options.gif && "GIF",
        options.frameCount && `${options.frameCount} 帧`,
        options.frameDurationMs && `每帧 ${gifFrameDurationLabel(options.frameDurationMs)}`,
        options.quality && proposalQualityLabels[options.quality],
        options.seconds && `${options.seconds} 秒`,
    ].filter((value): value is string => Boolean(value));
}

/**
 * GIF 是图片的输出格式，方案是不是动图决定开关：静态方案会关掉此前打开的 GIF，
 * 按卡片生成时不会意外得到动图。返回 true 表示已按动图应用。
 */
function applyImageAnimation(profile: ImageCapabilityConfig, current: ImageProposalCurrent, intent: CreationProposalOptions, result: ProposalOptionsResult) {
    const supported = imageAnimatedGifSupported(profile);
    if (!intent.gif) {
        if (current.imageOutputFormat === "gif") {
            result.options.imageOutputFormat = "";
            if (supported) result.applied.push("关闭动图 GIF");
        }
        return false;
    }
    if (!supported) {
        result.skipped.push("动图 GIF");
        return false;
    }
    const animation = normalizeImageAnimation(profile, {
        imageOutputFormat: "gif",
        gifFrameCount: intent.frameCount ? String(intent.frameCount) : current.gifFrameCount,
        gifFrameDurationMs: intent.frameDurationMs ? String(intent.frameDurationMs) : current.gifFrameDurationMs,
    });
    result.options.imageOutputFormat = "gif";
    if (animation.gifFrameCount) result.options.gifFrameCount = animation.gifFrameCount;
    if (animation.gifFrameDurationMs) result.options.gifFrameDurationMs = animation.gifFrameDurationMs;
    result.applied.push("动图 GIF");
    if (intent.frameCount) result.applied.push(`${animation.gifFrameCount} 帧`);
    if (intent.frameDurationMs) result.applied.push(`每帧 ${gifFrameDurationLabel(Number(animation.gifFrameDurationMs))}`);
    return true;
}

function pickTier(intent: CreationProposalQuality, tiers: ImageResolutionTier[]) {
    const sorted = IMAGE_RESOLUTIONS.filter(tier => tiers.includes(tier));
    if (!sorted.length) return undefined;
    if (intent === "max") return sorted.at(-1);
    if (intent === "high") return sorted.includes("2k") ? "2k" : sorted.at(-1);
    return sorted.includes("1k") ? "1k" : sorted[0];
}

// 非像素档位的质量值（如 low/medium/high、standard/hd）按语义取最接近的一项。
function pickQualityValue(intent: CreationProposalQuality, values: string[]) {
    const candidates = { standard: ["standard", "medium", "auto"], high: ["high", "hd"], max: ["max", "xhigh", "high", "hd"] }[intent];
    return candidates.map(value => values.find(item => item.toLowerCase() === value)).find(Boolean);
}

/**
 * 把生成方案里的意图参数（比例、清晰度档位、GIF）映射到当前图片模型的真实取值。
 * 不支持的项不写入，保留用户原设置并记入 skipped。
 */
export function applyImageProposalOptions(profile: ImageCapabilityConfig, current: ImageProposalCurrent, intent: CreationProposalOptions = {}): ProposalOptionsResult {
    const result: ProposalOptionsResult = { options: {}, applied: [], skipped: [] };
    const ratio = intent.aspectRatio, quality = intent.quality;
    // 动图的帧尺寸由模型决定：只映射质量参数，静态图保存的尺寸保持不变。
    if (applyImageAnimation(profile, current, intent, result)) {
        if (quality) {
            const value = profile.quality.supported ? pickQualityValue(quality, profile.quality.values) : undefined;
            if (value) { result.options.quality = value; result.applied.push(`质量 ${proposalQualityLabels[quality]}`); }
            else result.skipped.push(`清晰度${proposalQualityLabels[quality]}`);
        }
        return result;
    }
    if (!ratio && !quality) return result;
    if (profile.size.parameter === "none") {
        if (ratio) result.skipped.push(`比例 ${ratio}`);
    } else if (profile.size.parameter === "aspect_ratio") {
        if (ratio && (profile.size.allowCustom || profile.size.values.includes(ratio))) { result.options.size = ratio; result.applied.push(`比例 ${ratio}`); }
        else if (ratio) result.skipped.push(`比例 ${ratio}`);
    }
    let qualityHandled = false;
    if (profile.size.parameter === "aspect_ratio" && quality) {
        const tier = pickTier(quality, IMAGE_RESOLUTIONS.filter(value => imageQualityForSelection(profile, value)));
        const value = tier && imageQualityForSelection(profile, tier);
        if (tier && value) { result.options.quality = value; result.applied.push(`清晰度 ${tier.toUpperCase()}`); qualityHandled = true; }
    }
    if (profile.size.parameter === "size") {
        const presets = imageSizePresets(profile).filter(preset => imageTierAvailable(profile, preset.tier));
        const currentPreset = presets.find(preset => preset.size === current.size);
        const targetRatio = ratio || currentPreset?.ratio;
        const tiers = profile.size.allowCustom ? [...IMAGE_RESOLUTIONS] : [...new Set(presets.map(preset => preset.tier))];
        const tier = (quality && pickTier(quality, tiers)) || currentPreset?.tier || pickTier("standard", tiers);
        const custom = (value: ImageResolutionTier, r: string) => { try { return imagePresetForRatio(value, r); } catch { return undefined; } };
        const exact = targetRatio && tier ? presets.find(preset => preset.tier === tier && preset.ratio === targetRatio) || (profile.size.allowCustom ? custom(tier, targetRatio) : undefined) : undefined;
        const ratioOnly = !exact && ratio ? presets.find(preset => preset.ratio === ratio && (!currentPreset || preset.tier === currentPreset.tier)) || presets.find(preset => preset.ratio === ratio) : undefined;
        const chosen = exact || ratioOnly;
        if (chosen) {
            result.options.size = chosen.size;
            if (ratio) result.applied.push(`比例 ${ratio}`);
            if (quality && exact) { result.applied.push(`清晰度 ${chosen.tier.toUpperCase()}`); qualityHandled = true; }
        } else if (ratio) result.skipped.push(`比例 ${ratio}`);
    }
    if (quality && !qualityHandled && profile.quality.supported) {
        const value = pickQualityValue(quality, profile.quality.values);
        if (value) { result.options.quality = value; result.applied.push(`质量 ${proposalQualityLabels[quality]}`); qualityHandled = true; }
    }
    if (quality && !qualityHandled) result.skipped.push(`清晰度${proposalQualityLabels[quality]}`);
    // 以模型规范化结果为准：被规范化改掉的值视为不支持，回退到原设置。
    const normalized = normalizeImageValue(profile, { size: result.options.size ?? current.size, quality: result.options.quality ?? current.quality });
    if (result.options.size && normalized.size !== result.options.size) { delete result.options.size; result.applied = result.applied.filter(item => !item.startsWith("比例")); if (ratio) result.skipped.push(`比例 ${ratio}`); }
    if (result.options.quality && normalized.quality !== result.options.quality) { delete result.options.quality; result.applied = result.applied.filter(item => !item.startsWith("清晰度") && !item.startsWith("质量")); if (quality) result.skipped.push(`清晰度${proposalQualityLabels[quality]}`); }
    return result;
}

function resolutionHeight(value: string) {
    const text = value.trim().toLowerCase();
    if (text === "4k") return 2160;
    if (text === "2k") return 1440;
    if (text === "1k") return 1080;
    const match = text.match(/^(\d{3,4})p?$/);
    return match ? Number(match[1]) : NaN;
}

/** 视频同理：比例需在模型比例内，清晰度按分辨率高度取最接近档，时长取最接近的可选值。 */
export function applyVideoProposalOptions(profile: VideoCapabilityConfig, intent: CreationProposalOptions, currentResolution = profile.defaultResolution): ProposalOptionsResult {
    const result: ProposalOptionsResult = { options: {}, applied: [], skipped: [] };
    if (intent.aspectRatio) {
        if (profile.ratios.includes(intent.aspectRatio)) { result.options.size = intent.aspectRatio; result.applied.push(`比例 ${intent.aspectRatio}`); }
        else result.skipped.push(`比例 ${intent.aspectRatio}`);
    }
    if (intent.quality) {
        const ranked = profile.resolutions.map(value => ({ value, height: resolutionHeight(value) })).filter(item => Number.isFinite(item.height)).sort((a, b) => a.height - b.height);
        const target = intent.quality === "max" ? Infinity : intent.quality === "high" ? 1080 : 720;
        const chosen = intent.quality === "max" ? ranked.at(-1) : ranked.reduce<typeof ranked[number] | undefined>((best, item) => !best || Math.abs(item.height - target) < Math.abs(best.height - target) ? item : best, undefined);
        if (chosen) { result.options.vquality = chosen.value; result.applied.push(`分辨率 ${chosen.value}`); }
        else result.skipped.push(`清晰度${proposalQualityLabels[intent.quality]}`);
    }
    if (intent.seconds) {
        const durations = profile.durationSupported === false ? [] : videoDurationOptions(profile, result.options.vquality || currentResolution);
        const chosen = durations.reduce<number | undefined>((best, value) => best === undefined || Math.abs(value - intent.seconds!) < Math.abs(best - intent.seconds!) ? value : best, undefined);
        if (chosen !== undefined) { result.options.videoSeconds = String(chosen); result.applied.push(`时长 ${chosen} 秒`); }
        else result.skipped.push(`时长 ${intent.seconds} 秒`);
    }
    return result;
}

/** 应用后的操作提示，明确告诉用户哪些参数被改、哪些保留原设置。 */
export function proposalOptionsFeedback(result: ProposalOptionsResult) {
    const parts = [result.applied.length ? `已把生成设置调整为：${result.applied.join("、")}` : "", result.skipped.length ? `当前模型不支持${result.skipped.join("、")}，已保留原设置` : ""].filter(Boolean);
    return parts.length ? `已带入提示词。${parts.join("；")}。` : "";
}
