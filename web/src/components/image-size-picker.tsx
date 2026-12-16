import { useState } from "react";
import { Copy } from "lucide-react";
import "./image-size-picker.css";
import { Input, Button } from "antd";
import { ChoiceGroup, RatioShape, type ChoiceOption } from "@/components/choice-group";
import type { ImageCapabilityConfig } from "@/lib/model-capabilities";
import { IMAGE_RATIOS, IMAGE_RESOLUTIONS, imagePresetForRatio, imagePresetValue, imageQualityForSelection, imageQualityForTier, imageResolutionUsesQuality, imageSizePresets, imageTierAvailable } from "@/lib/image-size-presets";
import { buildImageResolutionOptions, type ImageResolutionOption, type ImageResolutionTier } from "@/lib/image-resolution-tiers";

import { resolveImageRequestSize, validateImageSize } from "@/services/api/image-validation";
import { getErrorMessage } from "@/lib/errors";

export function ImageSizePicker({ profile, size, quality, onChange, compact = false }: { profile: ImageCapabilityConfig; size: string; quality?: string; onChange: (size: string, quality?: string) => void; compact?: boolean }) {
    const presets = imageSizePresets(profile).filter((preset) => imageTierAvailable(profile, preset.tier));
    const visibleTiers = IMAGE_RESOLUTIONS.filter((value) => presets.some((preset) => preset.tier === value));
    const [chosenTier, setChosenTier] = useState<ImageResolutionTier>("1k");
    const [customPreset, setCustomPreset] = useState<ImageResolutionOption>();
    const [custom, setCustom] = useState("");
    const [error, setError] = useState("");
    const qualityTier = IMAGE_RESOLUTIONS.find((value) => value === (quality || "").toLowerCase());
    const matches = (preset: ImageResolutionOption) => {
        if (imagePresetValue(profile, preset) !== size) return false;
        if (profile.size.parameter !== "aspect_ratio") return true;
        if (imageResolutionUsesQuality(profile)) return imageQualityForTier(profile, preset.tier) === (quality || profile.quality.default);
        return !qualityTier || qualityTier === preset.tier;
    };
    let resolvedLegacySize: string | undefined;
    if (profile.size.parameter === "size" && size.includes(":")) {
        try {
            resolvedLegacySize = resolveImageRequestSize(profile, quality, size)?.value;
        } catch {
            /* 保留旧值，交由请求校验报告错误。 */
        }
    }
    let restoredCustom: ImageResolutionOption | undefined;
    if (profile.size.allowCustom && size !== "auto") {
        try {
            if (profile.size.parameter === "size") restoredCustom = buildImageResolutionOptions([resolvedLegacySize || size], profile.size.maxPixels)[0];
            else if (profile.size.parameter === "aspect_ratio") {
                const restoredTier = imageResolutionUsesQuality(profile)
                    ? IMAGE_RESOLUTIONS.find((value) => imageQualityForTier(profile, value) === (quality || profile.quality.default)) || "1k"
                    : (qualityTier && visibleTiers.includes(qualityTier) ? qualityTier : visibleTiers[0]) || "1k";
                restoredCustom = imagePresetForRatio(restoredTier, size);
            }
        } catch {
            /* 无效配置不伪装成已选中的有效预设，交由请求校验处理。 */
        }
    }
    const active =
        (profile.size.allowCustom && customPreset && imageTierAvailable(profile, customPreset.tier) && matches(customPreset) ? customPreset : undefined) ||
        presets.find(matches) ||
        presets.find((preset) => preset.size === resolvedLegacySize) ||
        (restoredCustom && imageTierAvailable(profile, restoredCustom.tier) ? restoredCustom : undefined);
    const available = (value: ImageResolutionTier) => imageTierAvailable(profile, value) && (profile.size.allowCustom || presets.some((preset) => preset.tier === value));
    const tier =
        (active && visibleTiers.includes(active.tier) ? active.tier : undefined) ||
        (profile.size.parameter === "aspect_ratio" && imageResolutionUsesQuality(profile) ? visibleTiers.find((value) => imageQualityForTier(profile, value) === (quality || profile.quality.default)) : undefined) ||
        (qualityTier && visibleTiers.includes(qualityTier) ? qualityTier : undefined) ||
        (visibleTiers.includes(chosenTier) ? chosenTier : visibleTiers[0]) ||
        "1k";
    const tierPresets = presets.filter((preset) => preset.tier === tier);
    // 同一档可能同时有多个 16:9 像素规格。比例只显示一次，精确尺寸在选中后切换。
    const byRatio = new Map<string, ImageResolutionOption>();
    for (const preset of tierPresets) {
        const previous = byRatio.get(preset.ratio);
        if (!previous || preset.size === active?.size || (previous.size !== active?.size && preset.size === profile.size.default)) {
            byRatio.set(preset.ratio, preset);
        }
    }
    const ratioOrder = new Set([...IMAGE_RATIOS, ...byRatio.keys()]);
    const choices = Array.from(ratioOrder).flatMap(ratio => byRatio.get(ratio) ?? []);
    const variants = profile.size.parameter === "size" ? tierPresets.filter(preset => preset.ratio === active?.ratio) : [];
    const alternativeSizes = variants.length > 1 && <section className="generation-group">
        <div className="generation-heading">尺寸</div>
        <div className="generation-choices" role="group" aria-label="像素尺寸">
            {variants.map(preset => <button type="button" key={preset.size} aria-pressed={active?.size === preset.size}
                onClick={() => select(preset)}>{preset.width} × {preset.height}</button>)}
        </div>
    </section>;
    const select = (preset: ImageResolutionOption) => {
        if (!available(preset.tier)) return;
        setChosenTier(preset.tier);
        setCustomPreset(preset);
        setError("");
        onChange(imagePresetValue(profile, preset), profile.size.parameter === "aspect_ratio" ? imageQualityForSelection(profile, preset.tier) : undefined);
    };
    const makeCustom = (next: ImageResolutionTier, ratio: string) => {
        const preset = imagePresetForRatio(next, ratio);
        // 精确支持值保持原值；支持值之外的像素仍遵守请求端的 16px 步长。
        if (profile.size.parameter === "size" && !profile.size.values.includes(preset.size)) {
            preset.width = Math.round(preset.width / 16) * 16;
            preset.height = Math.round(preset.height / 16) * 16;
            preset.size = `${preset.width}x${preset.height}`;
            validateImageSize(preset.width, preset.height);
        }
        return preset;
    };
    const changeTier = (next: ImageResolutionTier) => {
        const ratio = active?.ratio || (size.includes(":") ? size : "1:1");
        const candidate = presets.find(preset => preset.tier === next && preset.ratio === ratio && imagePresetValue(profile, preset) === profile.size.default)
            || presets.find(preset => preset.tier === next && preset.ratio === ratio);
        try {
            if (candidate) select(candidate);
            else if (profile.size.allowCustom) select(makeCustom(next, ratio));
            else {
                const first = presets.find((preset) => preset.tier === next);
                if (first) select(first);
            }
        } catch (reason) {
            setError(getErrorMessage(reason, "尺寸格式无效"));
        }
    };
    const applyCustom = () => {
        try {
            if (custom.includes(":") || custom.includes("：")) {
                select(makeCustom(tier, custom));
                return;
            }
            const match = custom.trim().match(/^(\d+)\s*[x×]\s*(\d+)$/i);
            if (!match) throw new Error("输入比例 16:9，或像素 1824x1024");
            const width = Number(match[1]),
                height = Number(match[2]);
            if (profile.size.parameter === "aspect_ratio") {
                select(makeCustom(tier, `${width}:${height}`));
                return;
            }
            const value = `${width}x${height}`;
            validateImageSize(width, height, !profile.size.values.includes(value), profile.size.maxPixels);
            const preset = presets.find((item) => item.size === value) || {
                ...imagePresetForRatio(width * height <= 2_000_000 ? "1k" : width * height <= 4_300_000 ? "2k" : "4k", `${width}:${height}`),
                width,
                height,
                size: value,
            };
            select(preset);
        } catch (reason) {
            setError(getErrorMessage(reason, "尺寸格式无效"));
        }
    };
    if (profile.size.parameter === "none") return null;
    if (compact) {
        // 紧凑版（创作参数面板）：比例与清晰度都是多选一按钮组，不提供自由输入；
        // 已保存的自定义尺寸以只读的"自定义"项选中显示，不会看起来像丢了设置。
        const hasAuto = profile.size.values.includes("auto");
        const ratioValue = size === "auto" ? "auto" : active && choices.some((preset) => preset.size === active.size) ? `${active.ratio}:${active.size}` : "custom";
        const ratioOptions: ChoiceOption<string>[] = [
            ...(hasAuto ? [{ value: "auto", label: "自适应", icon: <Copy size={14} />, ariaLabel: "比例 自动" }] : []),
            ...choices.map((preset) => ({ value: `${preset.ratio}:${preset.size}`, label: preset.ratio, icon: <RatioShape ratio={`${preset.width}:${preset.height}`} />, ariaLabel: `比例 ${preset.ratio}`, title: `${preset.ratio} · ${preset.width} × ${preset.height}` })),
            ...(ratioValue === "custom" ? [{ value: "custom", label: "自定义", icon: <RatioShape ratio={active ? `${active.width}:${active.height}` : "1:1"} />, ariaLabel: `比例 自定义 ${size.replace("x", " × ")}`, title: size.replace("x", " × ") }] : []),
        ];
        return (
            <>
                <div className="creation-parameter-row">
                    <span className="creation-field-title">比例</span>
                    <ChoiceGroup ariaLabel="图片比例" columns={5} className="is-ratio" options={ratioOptions} value={ratioValue} onChange={(next) => {
                        if (next === "custom") return;
                        if (next === "auto") { setError(""); onChange("auto"); return; }
                        const preset = choices.find((item) => `${item.ratio}:${item.size}` === next);
                        if (preset) select(preset);
                    }} />
                </div>
                {visibleTiers.length > 1 ? (
                    <div className="creation-parameter-row">
                        <span className="creation-field-title">清晰度</span>
                        <ChoiceGroup ariaLabel="清晰度" options={visibleTiers.map((value) => ({ value, label: value.toUpperCase(), disabled: !available(value) }))} value={size !== "auto" ? active?.tier : undefined} onChange={changeTier} />
                    </div>
                ) : null}
                {alternativeSizes || <output aria-live="polite" className="creation-parameter-note">
                    {size === "auto" ? "尺寸由模型决定" : active ? `${active.width} × ${active.height} px` : size.replace("x", " × ")}
                    {profile.size.parameter === "aspect_ratio" && size !== "auto" ? "（预估）" : ""}
                </output>}
                {error ? <p role="alert" className="image-size-error">{error}</p> : null}
            </>
        );
    }
    const tierControls = visibleTiers.length ? (
        <>
            <div className="image-size-label">清晰度</div>
            <div className="image-size-tiers">
                {visibleTiers.map((value) => (
                    <button type="button" key={value} aria-pressed={size !== "auto" && active?.tier === value} onClick={() => changeTier(value)}>
                        {value.toUpperCase()}
                    </button>
                ))}
            </div>
        </>
    ) : null;
    return (
        <div className="image-size-picker">
            {choices.length ? <div className="image-size-label">比例</div> : null}
            <div className="image-size-ratios">
                {profile.size.values.includes("auto") && (
                    <button type="button" className="image-size-auto" title="自动尺寸" aria-pressed={size === "auto"}
                        onClick={() => { setError(""); onChange("auto"); }}>
                        <Copy size={14} aria-hidden />自适应
                    </button>
                )}
                {choices.map((preset) => (
                    <button
                        type="button"
                        key={`${preset.ratio}:${preset.size}`}
                        title={`${preset.ratio} · ${preset.width} × ${preset.height}`}
                        aria-pressed={size !== "auto" && active?.size === preset.size && active?.tier === tier}
                        onClick={() => select(preset)}
                    >
                        <span className="generation-ratio-icon" aria-hidden><RatioShape ratio={`${preset.width}:${preset.height}`} size={15} /></span>
                        <span>{preset.ratio}</span>
                    </button>
                ))}
            </div>
            {tierControls}
            {alternativeSizes || <output aria-live="polite" className="image-size-output">
                {size === "auto" ? "尺寸由模型决定" : active ? `${active.ratio} · ${active.width} × ${active.height} px` : size.replace("x", " × ")}
                {profile.size.parameter === "aspect_ratio" && active ? "（换算参考）" : ""}
            </output>}
            {profile.size.allowCustom ? (
                <details className="image-size-custom">
                    <summary>自定义比例或尺寸</summary>
                    <div className="image-size-custom-input">
                        <Input aria-label="自定义比例或尺寸" placeholder="16:9 或 1824x1024" value={custom} onChange={(event) => setCustom(event.target.value)} onPressEnter={applyCustom} />
                        <Button onClick={applyCustom}>应用</Button>
                    </div>
                </details>
            ) : null}
            {error ? (
                <p role="alert" className="image-size-error">
                    {error}
                </p>
            ) : null}
        </div>
    );
}
