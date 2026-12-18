import { ImageSizePresetsEditor } from "./image-size-presets-editor";
import { ImageSizePicker } from "./image-size-picker";
import { imageQualityLabel } from "./image-settings-panel";
import { VideoOutputControls } from "./video-settings-panel";
import { ChevronDown } from "lucide-react";
import { imagePresetValue, imageResolutionUsesQuality, imageSizeConfigWithPresets, imageSizePresets } from "@/lib/image-size-presets";
import { Button, Input, InputNumber, Select } from "antd";
import { Switch } from "@/components/ui/base/switch";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import type { ReactNode } from "react";

import { DEFAULT_CONTEXT_WINDOW, textModelLimits, defaultImageCapabilityConfig, defaultModelCapabilityConfig, imageGenerationEnabled, imageLayerDecompositionEnabled, normalizeModelCapabilityConfig, normalizeVideoValue, type ImageCapabilityConfig, type ModelCapabilityConfig, type TextCapabilityConfig, type VideoCapabilityConfig } from "@/lib/model-capabilities";
import type { ModelProtocol } from "@/lib/model-protocols";
import type { CapabilityLimits } from "@/lib/channel-model-catalog";
import { VIDEO_RESOLUTION_CAPABILITY_OPTIONS } from "@/lib/video-generation-options";

const ratioOptions = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"];
const operationOptions = [
    { label: "文生视频", value: "text_to_video" },
    { label: "首尾帧", value: "image_to_video" },
    { label: "全能参考", value: "reference_to_video" },
    { label: "视频续写", value: "extend" },
    { label: "局部修改", value: "inpaint" },
    { label: "元素替换", value: "replace_element" },
    { label: "运镜调整", value: "camera_motion" },
    { label: "风格迁移", value: "style_transfer" },
    { label: "全能参考 · 纯音频", value: "audio_to_video" },
];

function ImageSizeHelp() {
    return <p className="text-[var(--fs-label)] leading-relaxed text-foreground/60">按分辨率配置支持的比例，尺寸自动换算。size 发送像素，aspect_ratio 发送比例；独立分辨率由模型协议适配。实际输出尺寸以上游为准。</p>;
}

type Props = {
    children?: ReactNode;
    value?: ModelCapabilityConfig;
    limits?: CapabilityLimits;
    onChange?: (value: ModelCapabilityConfig) => void;
    protocol?: ModelProtocol;
    capability?: "text" | "image" | "video";
    model?: string;
    disabled?: boolean;
    section?: "all" | "protocol" | "references";
};

export function ModelCapabilityEditor({ value, limits, onChange, protocol, capability = "video", model = "", disabled = false, section = "all", children }: Props) {
    if (capability === "text") {
        return <><TextCapabilityEditor value={value} onChange={onChange} protocol={protocol} disabled={disabled} section={section} />{children}</>;
    }
    if (capability === "image") {
        return <ImageCapabilityEditor value={value} limits={limits} onChange={onChange} protocol={protocol} model={model} disabled={disabled} section={section}>{children}</ImageCapabilityEditor>;
    }
    const contract = limits?.video;
    const durationLimit = limits?.duration || contract?.duration;
    const defaults = contract || defaultModelCapabilityConfig(protocol, model).video!;
    const profile = normalizeModelCapabilityConfig(value || { version: 1, video: defaults }).video!;
    const update = (patch: Partial<VideoCapabilityConfig>) => {
        const video = { ...profile, ...patch };
        if (patch.defaultResolution !== undefined || patch.maxDurationByResolution || patch.duration) {
            const { seconds } = normalizeVideoValue(video, { resolution: video.defaultResolution, seconds: String(video.duration.default) });
            video.duration = { ...video.duration, default: Number(seconds) };
        }
        onChange?.({ version: 1, video });
    };
    const updateReferences = (patch: Partial<VideoCapabilityConfig["references"]>) => update({ references: { ...profile.references, ...patch } });
    const updateDuration = (patch: Partial<VideoCapabilityConfig["duration"]>) => {
        const duration = { ...profile.duration, ...patch };
        if (durationLimit && duration.selection === "range") {
            const min = duration.min || durationLimit.min || 1;
            const step = duration.step || 1;
            const target = Math.max(min, Math.min(duration.default, duration.max || min));
            duration.default = min + Math.floor((target - min) / step) * step;
        }
        update({ duration });
    };
    const durationValues = (profile.duration.values || []).join(",");
    const durationMode = durationLimit?.selection !== "enum" && <SegmentedControl
        block
        disabled={disabled}
        value={profile.duration.selection}
        options={[
            { label: "范围", value: "range" },
            { label: "固定值", value: "enum" },
        ]}
        onChange={value => updateDuration(value === "enum"
            ? { selection: "enum", values: profile.duration.values?.length ? profile.duration.values : [profile.duration.default] }
            : { selection: "range", min: profile.duration.min || durationLimit?.min || 1, max: profile.duration.max || durationLimit?.max || 15, step: profile.duration.step || durationLimit?.step || 1 })}
    />;
    const fixedDurations = (
        <Field label="固定时长（秒）">
            <Input key={durationValues} disabled={disabled} defaultValue={durationValues} placeholder="例如 5,10"
                onPressEnter={event => event.currentTarget.blur()}
                onBlur={event => {
                    const values = parseIntegerList(event.currentTarget.value);
                    if (!values.length || values.join(",") === durationValues) {
                        event.currentTarget.value = durationValues;
                        return;
                    }
                    updateDuration({ values, default: values.includes(profile.duration.default) ? profile.duration.default : values[0] });
                }} />
        </Field>
    );
    const resolutionLimits = Object.entries(contract?.maxDurationByResolution || {}).filter(([resolution]) => profile.resolutions.includes(resolution));
    const supportedResolutions = limits?.resolutions || contract?.resolutions;
    const resolutionOptions = supportedResolutions || Array.from(new Set([...VIDEO_RESOLUTION_CAPABILITY_OPTIONS, ...profile.resolutions]));
    const supportedOperations = operationOptions.filter(item => (limits?.operations || contract?.operations)?.includes(item.value) ?? true);

    if (section === "references") {
        return (
            <div className="admin-capability-reference-editor">
                <div className="admin-capability-reference-grid">
                    <ReferenceCard title="图片引用" description="首帧、参考图与多图输入限制">
                        <NumberField label="最少图片引用" value={profile.references.minImages} min={0} max={profile.references.maxImages} disabled={disabled} onChange={(value) => updateReferences({ minImages: value || 0 })} />
                        <NumberField
                            label="最大图片引用"
                            value={profile.references.maxImages}
                            min={0}
                            disabled={disabled}
                            onChange={(value) => {
                                const maxImages = value || 0;
                                updateReferences({ maxImages, minImages: Math.min(profile.references.minImages, maxImages) });
                            }}
                        />
                        <NumberField label="单张图片上限 MB" value={bytesToMB(profile.references.maxImageBytes)} min={0} disabled={disabled} onChange={(value) => updateReferences({ maxImageBytes: mbToBytes(value) })} />
                    </ReferenceCard>
                    <ReferenceCard title="音频引用" description="音频输入与同步输出限制">
                        <NumberField label="最大音频引用" value={profile.references.maxAudios} min={0} disabled={disabled} onChange={(value) => updateReferences({ maxAudios: value || 0 })} />
                        <NumberField label="单个音频上限 MB" value={bytesToMB(profile.references.maxAudioBytes)} min={0} disabled={disabled} onChange={(value) => updateReferences({ maxAudioBytes: mbToBytes(value) })} />
                        <NumberField label="单个音频最长秒数" value={profile.references.maxAudioDurationSeconds} min={0} disabled={disabled} onChange={(value) => updateReferences({ maxAudioDurationSeconds: value || 0 })} />
                        <BooleanField label="同步音频" value={profile.generateAudio} disabled={disabled} onChange={(generateAudio) => update({ generateAudio })} />
                    </ReferenceCard>
                    <ReferenceCard title="视频引用" description="视频数量、大小与时长限制">
                        <NumberField label="最大视频引用" value={profile.references.maxVideos} min={0} disabled={disabled} onChange={(value) => updateReferences({ maxVideos: value || 0 })} />
                        <NumberField label="单个视频上限 MB" value={bytesToMB(profile.references.maxVideoBytes)} min={0} disabled={disabled} onChange={(value) => updateReferences({ maxVideoBytes: mbToBytes(value) })} />
                        <NumberField label="单个视频最长秒数" value={profile.references.maxVideoDurationSeconds} min={0} disabled={disabled} onChange={(value) => updateReferences({ maxVideoDurationSeconds: value || 0 })} />
                    </ReferenceCard>
                    <ReferenceCard title="通用限制" description="所有视频请求共用的基础约束">
                        <VideoPromptLimitFields references={profile.references} defaults={defaults.references} disabled={disabled} onChange={updateReferences} />
                        <BooleanField label="水印" value={profile.watermark} disabled={disabled} onChange={(watermark) => update({ watermark })} />
                    </ReferenceCard>
                </div>
            </div>
        );
    }

    if (section === "protocol") {
        return (
            <div className="admin-capability-protocol-editor">
                <div className="admin-capability-protocol-grid">
                    <ProtocolParameterCard step="01" title="生成方式" description="允许的任务类型与默认任务">
                        <Field label="支持模式">
                            <Select
                                mode="multiple"
                                className="w-full"
                                disabled={disabled}
                                value={profile.operations}
                                options={supportedOperations}
                                onChange={(operations) => update({ operations, defaultOperation: operations.includes(profile.defaultOperation) ? profile.defaultOperation : operations[0] || "text_to_video" })}
                            />
                        </Field>
                        <Field label="默认模式">
                            <Select
                                className="w-full"
                                disabled={disabled}
                                value={profile.defaultOperation}
                                options={operationOptions.filter((item) => profile.operations.includes(item.value))}
                                onChange={(defaultOperation) => update({ defaultOperation })}
                            />
                        </Field>
                    </ProtocolParameterCard>
                    <ProtocolParameterCard step="02" title="输出时长" description="定义可用秒数及默认时长">
                        {durationMode}
                        {profile.duration.selection === "enum" ? fixedDurations : (
                            <div className="admin-capability-duration-grid">
                                <NumberField label="最短" value={profile.duration.min} min={1} disabled={disabled} onChange={(value) => updateDuration({ min: value || 1 })} />
                                <NumberField label="最长" value={profile.duration.max} min={1} disabled={disabled} onChange={(value) => updateDuration({ max: value || 1 })} />
                                <NumberField label="步长" value={profile.duration.step} min={1} disabled={disabled} onChange={(value) => updateDuration({ step: value || 1 })} />
                                <NumberField label="默认" value={profile.duration.default} min={1} disabled={disabled} onChange={(value) => updateDuration({ default: value || 1 })} />
                            </div>
                        )}
                    </ProtocolParameterCard>
                    <ProtocolParameterCard step="03" title="画面规格" description="控制比例、分辨率及默认输出">
                        <div className="admin-capability-spec-grid">
                            <Field label="支持比例">
                                <Select
                                    mode="multiple"
                                    className="w-full"
                                    disabled={disabled}
                                    value={profile.ratios}
                                    options={ratioOptions.map((item) => ({ label: item, value: item }))}
                                    onChange={(ratios) => update({ ratios, defaultRatio: ratios.includes(profile.defaultRatio) ? profile.defaultRatio : ratios[0] || "16:9" })}
                                />
                            </Field>
                            <Field label="默认比例">
                                <Select className="w-full" disabled={disabled} value={profile.defaultRatio} options={profile.ratios.map((item) => ({ label: item, value: item }))} onChange={(defaultRatio) => update({ defaultRatio })} />
                            </Field>
                            <Field label="输出分辨率">
                                <Select
                                    mode="tags"
                                    className="admin-capability-tags w-full"
                                    disabled={disabled}
                                    value={profile.resolutions}
                                    tokenSeparators={[","]}
                                    placeholder="选择或输入模型档位"
                                    options={resolutionOptions.map((item) => ({ label: item.toUpperCase(), value: item }))}
                                    onChange={(resolutions) => update({ resolutions, defaultResolution: resolutions.includes(profile.defaultResolution) ? profile.defaultResolution : resolutions[0] || "" })}
                                />
                            </Field>
                            <Field label="默认分辨率">
                                <Select
                                    className="w-full"
                                    disabled={disabled}
                                    value={profile.defaultResolution}
                                    options={profile.resolutions.map((item) => ({ label: item.toUpperCase(), value: item }))}
                                    onChange={(defaultResolution) => update({ defaultResolution })}
                                />
                            </Field>
                        </div>
                    </ProtocolParameterCard>
                </div>
            </div>
        );
    }

    return (
        <div className="admin-capability-editor model-output-options">
            <section className="generation-settings model-output-defaults" aria-label="视频默认参数">
                <h3>默认参数</h3>
                <VideoOutputControls profile={profile} ratio={profile.defaultRatio} resolution={profile.defaultResolution} seconds={String(profile.duration.default)}
                    hideAudio audio={profile.generateAudio.default} disabled={disabled} onChange={(key, value) => {
                        if (key === "size") update({ defaultRatio: value });
                        if (key === "vquality") update({ defaultResolution: value });
                        if (key === "videoSeconds") updateDuration({ default: Number(value) });
                    }} />
                {profile.generateAudio.supported && (
                    <label className="model-default-switch">
                        生成音频
                        <Switch
                            aria-label="默认生成音频"
                            checked={profile.generateAudio.default}
                            disabled={disabled}
                            onChange={checked => update({ generateAudio: { ...profile.generateAudio, default: checked } })}
                        />
                    </label>
                )}
            </section>
            <CapabilityGroup title="生成方式与规格" hint={`${profile.ratios.length} 种比例 · ${profile.resolutions.length} 档清晰度`}>
                <CapabilityBlock title="生成方式">
                    <div className="grid gap-3 sm:grid-cols-2">
                        <Field label="支持模式">
                            <Select
                                mode="multiple"
                                className="w-full"
                                disabled={disabled}
                                value={profile.operations}
                                options={supportedOperations}
                                onChange={(operations) => update({ operations, defaultOperation: operations.includes(profile.defaultOperation) ? profile.defaultOperation : operations[0] || "text_to_video" })}
                            />
                        </Field>
                        <Field label="默认模式">
                            <Select
                                className="w-full"
                                disabled={disabled}
                                value={profile.defaultOperation}
                                options={operationOptions.filter((item) => profile.operations.includes(item.value))}
                                onChange={(defaultOperation) => update({ defaultOperation })}
                            />
                        </Field>
                    </div>
                </CapabilityBlock>
                {profile.durationSupported !== false && <CapabilityBlock title="输出时长">
                    {durationMode}
                    {profile.duration.selection === "enum" ? fixedDurations : (
                        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                            <NumberField label="最短" value={profile.duration.min} min={durationLimit?.min || 1} max={profile.duration.max} disabled={disabled} onChange={(value) => updateDuration({ min: value || durationLimit?.min || 1 })} />
                            <NumberField label="最长" value={profile.duration.max} min={profile.duration.min || 1} max={durationLimit?.max || 3600} disabled={disabled} onChange={(value) => updateDuration({ max: value || profile.duration.min || 1 })} />
                            <NumberField label="步长" value={profile.duration.step} min={1} disabled={disabled} onChange={(value) => updateDuration({ step: value || 1 })} />
                        </div>
                    )}
                </CapabilityBlock>}
                <CapabilityBlock title="画面规格">
                    <div className="grid gap-3 sm:grid-cols-2">
                        <Field label="画面比例">
                            <Select
                                mode="multiple"
                                className="w-full"
                                disabled={disabled}
                                value={profile.ratios}
                                options={(limits?.ratios || contract?.ratios || ratioOptions).map((item) => ({ label: item === "adaptive" ? "自适应" : item, value: item }))}
                                onChange={(ratios) => update({ ratios, defaultRatio: ratios.includes(profile.defaultRatio) ? profile.defaultRatio : ratios[0] || "16:9" })}
                            />
                        </Field>
                        <Field label="输出分辨率">
                            <Select
                                mode={supportedResolutions ? "multiple" : "tags"}
                                className="admin-capability-tags w-full"
                                disabled={disabled}
                                value={profile.resolutions}
                                tokenSeparators={[","]}
                                placeholder={supportedResolutions ? "选择分辨率" : "选择标准档位或输入 768p 等模型专属值"}
                                options={resolutionOptions.map((item) => ({ label: item.toUpperCase(), value: item }))}
                                onChange={(resolutions) => update({ resolutions, defaultResolution: resolutions.includes(profile.defaultResolution) ? profile.defaultResolution : resolutions[0] || "" })}
                            />
                        </Field>
                        {resolutionLimits.map(([resolution, limit]) => (
                            <NumberField
                                key={resolution}
                                label={`${resolution} 最长秒数`}
                                value={profile.maxDurationByResolution?.[resolution] ?? limit}
                                min={contract?.duration.min || 1}
                                max={limit}
                                disabled={disabled}
                                onChange={value => update({ maxDurationByResolution: { ...profile.maxDurationByResolution, [resolution]: value ?? limit } })}
                            />
                        ))}
                    </div>
                </CapabilityBlock>
                {(contract?.generateAudio.supported ?? protocol !== "metaso-video") && <ParameterField label="生成音频" description="在视频设置中显示音频选项" supported={profile.generateAudio.supported} disabled={disabled} onChange={supported => update({ generateAudio: { ...profile.generateAudio, supported } })} />}
                {!contract || contract.watermark.supported ? <BooleanField label="水印" value={profile.watermark} disabled={disabled} onChange={watermark => update({ watermark })} /> : null}
            </CapabilityGroup>
            <CapabilityGroup title="输入限制" hint={`图片 ${profile.references.maxImages} · 视频 ${profile.references.maxVideos} · 音频 ${profile.references.maxAudios}`}>
                    {contract?.references.maxVideos !== 0 && <CapabilityBlock title="视频引用">
                        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                            <NumberField label="最大视频引用" value={profile.references.maxVideos} min={0} max={contract?.references.maxVideos} disabled={disabled} onChange={(value) => updateReferences({ maxVideos: value || 0 })} />
                            <NumberField label="单个视频上限 MB" value={bytesToMB(profile.references.maxVideoBytes)} min={0} max={contract && bytesToMB(contract.references.maxVideoBytes)} disabled={disabled} onChange={(value) => updateReferences({ maxVideoBytes: mbToBytes(value) })} />
                            <NumberField label="单个视频最长秒数" value={profile.references.maxVideoDurationSeconds} min={0} max={contract?.references.maxVideoDurationSeconds} disabled={disabled} onChange={(value) => updateReferences({ maxVideoDurationSeconds: value || 0 })} />
                        </div>
                    </CapabilityBlock>}
                    {(limits?.maxImages ?? contract?.references.maxImages) !== 0 && <CapabilityBlock title="图片引用">
                        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                            <NumberField label="最少图片引用" value={profile.references.minImages} min={limits?.minImages ?? 0} max={profile.references.maxImages} disabled={disabled} onChange={(value) => updateReferences({ minImages: value || 0 })} />
                            <NumberField
                                label="最大图片引用"
                                value={profile.references.maxImages}
                                min={0}
                                max={limits?.maxImages ?? contract?.references.maxImages}
                                disabled={disabled}
                                onChange={(value) => {
                                    const maxImages = value || 0;
                                    updateReferences({ maxImages, minImages: Math.min(profile.references.minImages, maxImages) });
                                }}
                            />
                            <NumberField label="单张图片上限 MB" value={bytesToMB(profile.references.maxImageBytes)} min={0} max={contract && bytesToMB(contract.references.maxImageBytes)} disabled={disabled} onChange={(value) => updateReferences({ maxImageBytes: mbToBytes(value) })} />
                            {contract?.mixedFrameReferences && <ParameterField label="混合参考图" description="允许首尾帧搭配普通参考图" supported={Boolean(profile.mixedFrameReferences)} disabled={disabled} onChange={mixedFrameReferences => update({ mixedFrameReferences })} />}
                            {contract?.endFrame && <ParameterField label="尾帧" description="允许指定结束画面" supported={profile.endFrame !== false} disabled={disabled} onChange={endFrame => update({ endFrame, lastFrameOnly: endFrame && profile.lastFrameOnly })} />}
                            {contract?.maxReferenceFiles && <NumberField label="全能参考文件总数" value={profile.maxReferenceFiles ?? contract.maxReferenceFiles} min={1} max={contract.maxReferenceFiles} disabled={disabled} onChange={value => update({ maxReferenceFiles: value ?? contract.maxReferenceFiles })} />}
                            {contract?.videoSoundtrack && <ParameterField label="参考视频原声" description="允许逐段选择原声" supported={!!profile.videoSoundtrack} disabled={disabled} onChange={videoSoundtrack => update({ videoSoundtrack })} />}
                            {contract?.lastFrameOnly && <ParameterField label="单独尾帧" description="可以只指定尾帧" supported={Boolean(profile.lastFrameOnly)} disabled={disabled} onChange={lastFrameOnly => update({ lastFrameOnly })} />}
                        </div>
                    </CapabilityBlock>}
                    {contract?.references.maxAudios !== 0 && <CapabilityBlock title="音频引用">
                        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                            <NumberField label="最大音频引用" value={profile.references.maxAudios} min={0} max={contract?.references.maxAudios} disabled={disabled} onChange={(value) => updateReferences({ maxAudios: value || 0 })} />
                            <NumberField label="单个音频上限 MB" value={bytesToMB(profile.references.maxAudioBytes)} min={0} max={contract && bytesToMB(contract.references.maxAudioBytes)} disabled={disabled} onChange={(value) => updateReferences({ maxAudioBytes: mbToBytes(value) })} />
                            <NumberField label="单个音频最长秒数" value={profile.references.maxAudioDurationSeconds} min={0} max={contract?.references.maxAudioDurationSeconds} disabled={disabled} onChange={(value) => updateReferences({ maxAudioDurationSeconds: value || 0 })} />
                        </div>
                    </CapabilityBlock>}
                    <CapabilityBlock title="提示词">
                        <VideoPromptLimitFields references={profile.references} defaults={defaults.references} disabled={disabled} onChange={updateReferences} />
                    </CapabilityBlock>
            </CapabilityGroup>
            {children}
        </div>
    );
}

function VideoPromptLimitFields({ references, defaults, disabled, onChange }: {
    references: VideoCapabilityConfig["references"];
    defaults: VideoCapabilityConfig["references"];
    disabled: boolean;
    onChange: (value: Partial<VideoCapabilityConfig["references"]>) => void;
}) {
    const usesUtf16 = Boolean(references.promptMaxUtf16Units || (!references.promptMaxChars && defaults.promptMaxUtf16Units));
    return <div className="space-y-2">
        <NumberField label="提示词最大字符数" value={usesUtf16 ? references.promptMaxUtf16Units || 0 : references.promptMaxChars} min={0} disabled={disabled} onChange={(value) => onChange(usesUtf16 ? { promptMaxChars: 0, promptMaxUtf16Units: value ?? 0 } : { promptMaxChars: value ?? 0, promptMaxUtf16Units: 0 })} />
        <p className="text-[var(--fs-label)] leading-relaxed text-foreground/60">设为 0 时由服务商校验。{usesUtf16 ? "此通道按 UTF-16 计数，常见表情占 2 个字符。" : ""}</p>
        <Button size="small" disabled={disabled} onClick={() => onChange({ promptMaxChars: defaults.promptMaxChars, promptMaxUtf16Units: defaults.promptMaxUtf16Units || 0 })}>恢复默认限制</Button>
    </div>;
}

function TextCapabilityEditor({ value, onChange, protocol, disabled, section }: Pick<Props, "value" | "onChange" | "protocol" | "disabled" | "section">) {
    const source = value?.text || defaultModelCapabilityConfig(protocol).text!;
    const profile = normalizeModelCapabilityConfig({ version: 1, text: source }).text!;
    const update = (patch: Partial<TextCapabilityConfig>) => {
        onChange?.({ version: 1, text: { ...profile, ...patch } });
    };
    const updateReferences = (patch: Partial<TextCapabilityConfig["references"]>) => {
        update({ references: { ...profile.references, ...patch } });
    };
    const toolParameterModeField = (
        <CapabilityGroup title="工具参数模式" description="严格模式要求上游约束工具参数；兼容模式使用普通工具调用，仍会校验返回参数。生成准备中，仅当上游明确拒绝 strict 参数时，自动兼容重试一次并记录过程。此设置不代表已验证模型支持。保存后对新轮次生效，进行中的轮次保持原设置。">
            <Select
                aria-label="工具参数模式"
                className="w-full"
                disabled={disabled}
                value={profile.toolParameterMode ?? "strict"}
                options={[{ label: "严格模式（默认）", value: "strict" }, { label: "兼容模式", value: "compatible" }]}
                onChange={(toolParameterMode: "strict" | "compatible") => update({ toolParameterMode })}
            />
        </CapabilityGroup>
    );

    const modelLimitsField = (
        <CapabilityGroup title="上下文与输出上限" expanded description="按渠道实际容量配置，保存后对新轮次生效。">
            <div className="grid gap-3 sm:grid-cols-2">
                <NumberField label="上下文窗口（token）" value={profile.contextWindow} min={4096} max={10_000_000} disabled={Boolean(disabled)} onChange={(next) => update({ contextWindow: next || DEFAULT_CONTEXT_WINDOW })} />
                <NumberField label="单次输出上限（token）" value={profile.maxOutputTokens} min={256} max={1_000_000} disabled={Boolean(disabled)} onChange={(next) => update({ maxOutputTokens: next || textModelLimits({ contextWindow: profile.contextWindow }).maxOutputTokens })} />
            </div>
            <div className="mt-1.5 text-[var(--fs-tiny)] text-foreground/45">窗口须在 4096–10000000，输出须在 256–1000000 且小于窗口。</div>
        </CapabilityGroup>
    );

    if (section === "protocol") {
        return (
            <div className="admin-capability-editor space-y-3 rounded-md bg-muted/20 p-3">
                <CapabilityGroup title="输出方式" expanded description="控制向上游文本模型请求的响应方式。">
                    <ParameterField label="SSE 流式输出" description="启用后发送 stream=true，并实时推送文本增量；关闭时等待完整 JSON 响应。" supported={profile.streaming !== false} disabled={Boolean(disabled)} onChange={(streaming) => update({ streaming })} />
                </CapabilityGroup>
                {toolParameterModeField}
                {modelLimitsField}
            </div>
        );
    }

    if (section === "references") {
        return (
            <div className="admin-capability-reference-editor">
                <div className="admin-capability-reference-grid is-three">
                    <ReferenceCard title="图片引用" description="文本模型可接收的图片范围">
                        <NumberField label="最大参考图片数" value={profile.references.maxImages} min={0} max={100} disabled={Boolean(disabled)} onChange={(next) => updateReferences({ maxImages: next || 0 })} />
                        <NumberField label="单张图片上限 MB" value={bytesToMB(profile.references.maxImageBytes)} min={0} disabled={Boolean(disabled)} onChange={(next) => updateReferences({ maxImageBytes: mbToBytes(next) })} />
                    </ReferenceCard>
                    <ReferenceCard title="视频引用" description="文本模型可接收的视频范围">
                        <NumberField label="最大参考视频数" value={profile.references.maxVideos} min={0} max={100} disabled={Boolean(disabled)} onChange={(next) => updateReferences({ maxVideos: next || 0 })} />
                        <NumberField label="单个视频上限 MB" value={bytesToMB(profile.references.maxVideoBytes)} min={0} disabled={Boolean(disabled)} onChange={(next) => updateReferences({ maxVideoBytes: mbToBytes(next) })} />
                    </ReferenceCard>
                    <ReferenceCard title="通用限制" description="所有文本请求共用的基础约束">
                        <NumberField label="提示词最大字符数" value={profile.references.promptMaxChars} min={1} max={1_000_000} disabled={Boolean(disabled)} onChange={(next) => updateReferences({ promptMaxChars: next || 1 })} />
                    </ReferenceCard>
                </div>
            </div>
        );
    }

    return (
        <div className="admin-capability-editor model-output-options">
            {modelLimitsField}
            <ParameterField label="流式输出" description="实时显示生成的内容" supported={profile.streaming !== false} disabled={Boolean(disabled)} onChange={streaming => update({ streaming })} />
            {toolParameterModeField}
            <CapabilityGroup title="图片引用">
                <div className="grid gap-3 sm:grid-cols-2">
                    <NumberField label="最大参考图片数" value={profile.references.maxImages} min={0} max={100} disabled={Boolean(disabled)} onChange={(next) => updateReferences({ maxImages: next || 0 })} />
                    <NumberField label="单张图片上限 MB" value={bytesToMB(profile.references.maxImageBytes)} min={0} disabled={Boolean(disabled)} onChange={(next) => updateReferences({ maxImageBytes: mbToBytes(next) })} />
                </div>
            </CapabilityGroup>
            <CapabilityGroup title="视频引用">
                <div className="grid gap-3 sm:grid-cols-2">
                    <NumberField label="最大参考视频数" value={profile.references.maxVideos} min={0} max={100} disabled={Boolean(disabled)} onChange={(next) => updateReferences({ maxVideos: next || 0 })} />
                    <NumberField label="单个视频上限 MB" value={bytesToMB(profile.references.maxVideoBytes)} min={0} disabled={Boolean(disabled)} onChange={(next) => updateReferences({ maxVideoBytes: mbToBytes(next) })} />
                </div>
            </CapabilityGroup>
            <CapabilityGroup title="通用限制" description="所有文本请求共用的基础约束">
                <NumberField label="提示词最大字符数" value={profile.references.promptMaxChars} min={1} max={1_000_000} disabled={Boolean(disabled)} onChange={(next) => updateReferences({ promptMaxChars: next || 1 })} />
            </CapabilityGroup>
        </div>
    );
}

function ImageCapabilityEditor({ value, limits, onChange, protocol, model, disabled, section, children }: Required<Pick<Props, "model" | "disabled">> & Pick<Props, "value" | "limits" | "onChange" | "protocol" | "section" | "children">) {
    const contract = limits?.template?.image;
    const metaso = protocol === "metaso-h3-image";
    const showLayers = contract ? contract.layerDecomposition : !metaso;
    const profile = normalizeModelCapabilityConfig(value || { version: 1, image: defaultImageCapabilityConfig(protocol, model) }).image!;
    const update = (patch: Partial<ImageCapabilityConfig>) => onChange?.({ version: 1, image: { ...profile, ...patch } });
    const updateReferences = (patch: Partial<ImageCapabilityConfig["references"]>) => update({ references: { ...profile.references, ...patch } });
    const updateSize = (patch: Partial<ImageCapabilityConfig["size"]>) => update({ size: { ...profile.size, ...patch } });
    const updateQuality = (patch: Partial<ImageCapabilityConfig["quality"]>) => update({ quality: { ...profile.quality, ...patch } });
    const imageGenerationField = <ParameterField
        label="普通生图"
        description="控制此模型是否出现在普通图片生成列表"
        supported={imageGenerationEnabled({ version: 1, image: profile }, protocol)}
        disabled={disabled || protocol === "302-qwen-image-layered"}
        onChange={(generation) => update({ generation })}
    />;
    const layerDecompositionField = <ParameterField
        label="图片拆层"
        description="在图片拆层列表中显示此模型"
        supported={imageLayerDecompositionEnabled({ version: 1, image: profile }, protocol)}
        disabled={disabled}
        onChange={(layerDecomposition) => update({ layerDecomposition })}
    />;
    // GIF 只走 OpenAI Images 协议；未保存过此项的旧配置显示按模型名推断的默认值。
    const animatedGifField = protocol === "openai-image" ? <ParameterField
        label="动图 GIF"
        description="发送 output_format=gif 与帧参数，用于 GPT Image 2.6 等支持 GIF 的模型"
        supported={profile.animatedGif?.supported ?? defaultImageCapabilityConfig(protocol, model).animatedGif?.supported ?? false}
        disabled={disabled}
        onChange={(supported) => update({ animatedGif: { supported } })}
    /> : null;

    if (section === "references") {
        return (
            <div className="admin-capability-reference-editor">
                <div className="admin-capability-reference-grid is-two">
                    <ReferenceCard title="图片引用" description="参考图、文件大小与蒙版能力">
                        <NumberField label="最大参考图" value={profile.references.maxImages} min={0} disabled={disabled} onChange={(maxImages) => updateReferences({ maxImages: maxImages || 0 })} />
                        <NumberField label="单图上限 MB" value={bytesToMB(profile.references.maxImageBytes)} min={0} disabled={disabled} onChange={(maxImageBytes) => updateReferences({ maxImageBytes: mbToBytes(maxImageBytes) })} />
                        <ParameterField label="蒙版编辑" description="允许图片编辑接口提交 mask" supported={profile.references.maskSupported} disabled={disabled} onChange={(maskSupported) => updateReferences({ maskSupported })} />
                    </ReferenceCard>
                    <ReferenceCard title="通用限制" description="所有图片请求共用的基础约束">
                        <NumberField label="提示词最大字符数" value={profile.references.promptMaxChars} min={1} disabled={disabled} onChange={(promptMaxChars) => updateReferences({ promptMaxChars: promptMaxChars || 1 })} />
                    </ReferenceCard>
                </div>
            </div>
        );
    }

    if (section === "protocol") {
        return (
            <div className="admin-capability-protocol-editor admin-image-protocol-editor">
                {imageGenerationField}
                {layerDecompositionField}
                <div className="admin-capability-protocol-grid admin-image-protocol-grid">
                    <ProtocolParameterCard step="01" title="尺寸参数" description="按分辨率配置可用画幅，直接点选或输入比例" className="admin-image-size-card">
                        <div className="admin-image-size-intro">
                            <SegmentedControl
                                block
                                disabled={disabled}
                                value={profile.size.parameter}
                                options={[
                                    { label: "不发送", value: "none" },
                                    { label: "size", value: "size" },
                                    { label: "aspect_ratio", value: "aspect_ratio" },
                                ]}
                                onChange={(value) => {
                                    const parameter = value as ImageCapabilityConfig["size"]["parameter"];
                                    updateSize(
                                        parameter === "none"
                                            ? { parameter, values: [], presets: undefined, default: "auto", allowCustom: false }
                                            : imageSizeConfigWithPresets({ ...profile, size: { ...profile.size, parameter } }, imageSizePresets(profile)),
                                    );
                                }}
                            />
                            <ImageSizeHelp />
                        </div>
                        {profile.size.parameter !== "none" ? (
                            <>
                                <ImageSizePresetsEditor profile={profile} disabled={disabled} onChange={updateSize} />
                                <ParameterField label="允许自定义" description="允许支持值之外的尺寸" supported={profile.size.allowCustom} disabled={disabled} onChange={(allowCustom) => updateSize({ allowCustom })} />
                            </>
                        ) : null}
                    </ProtocolParameterCard>
                    <ProtocolParameterCard step="02" title="输出数量" description="多张图会拆成多次单张请求，此项目前不限制用户可选张数">
                        <NumberField label="单次请求张数" value={profile.maxOutputs} min={1} disabled={disabled} onChange={(maxOutputs) => update({ maxOutputs: maxOutputs || 1 })} />
                    </ProtocolParameterCard>
                    <ProtocolParameterCard step="03" title="可选参数" description="控制质量、背景与响应格式">
                        <ParameterField label="图片质量" description="发送 quality 参数" supported={profile.quality.supported} disabled={disabled} onChange={(supported) => updateQuality({ supported })} />
                        {profile.quality.supported ? (
                            <div className="admin-capability-spec-grid">
                                <Field label="质量支持值">
                                    <Select
                                        mode="tags"
                                        className="admin-capability-tags w-full"
                                        disabled={disabled}
                                        value={profile.quality.values}
                                        tokenSeparators={[","]}
                                        placeholder="例如 auto, low, medium, high, 1k, 2k, 4k"
                                        onChange={(values) => updateQuality({ values, default: values.includes(profile.quality.default) ? profile.quality.default : values[0] || "auto" })}
                                    />
                                </Field>
                                <Field label="默认质量">
                                    <Select
                                        className="w-full"
                                        disabled={disabled}
                                        value={profile.quality.default}
                                        options={profile.quality.values.map((item) => ({ label: item, value: item }))}
                                        onChange={(defaultValue) => updateQuality({ default: defaultValue })}
                                    />
                                </Field>
                            </div>
                        ) : null}
                        <BooleanField label="透明背景" value={profile.transparentBackground} disabled={disabled} onChange={(transparentBackground) => update({ transparentBackground })} />
                        <ParameterField label="response_format" description="发送 b64_json 响应格式" supported={profile.responseFormat.supported} disabled={disabled} onChange={(supported) => update({ responseFormat: { supported } })} />
                        <ParameterField label="output_format" description="发送 PNG 输出格式" supported={profile.outputFormat.supported} disabled={disabled} onChange={(supported) => update({ outputFormat: { supported } })} />
                        {animatedGifField}
                    </ProtocolParameterCard>
                </div>
            </div>
        );
    }

    const sizes = new Set(imageSizePresets(profile).map(preset => imagePresetValue(profile, preset)));
    const otherSizes = profile.size.values.filter(value => value !== "auto" && !sizes.has(value));
    const showQuality = profile.quality.supported && profile.quality.values.length > 1 && !imageResolutionUsesQuality(profile);
    const showSizePicker = profile.size.parameter !== "none" && (sizes.size > 0 || profile.size.values.includes("auto") || profile.size.allowCustom);
    const showOtherSizes = profile.size.parameter !== "none" && otherSizes.length > 0;
    const showDefaults = showSizePicker || showOtherSizes || showQuality;
    return (
        <div className="admin-capability-editor model-output-options">
            {showDefaults && <section className="image-settings-panel model-output-defaults" aria-label="图片默认参数">
                <h3>默认参数</h3>
                {showSizePicker && <fieldset disabled={disabled}>
                    <ImageSizePicker profile={profile} size={profile.size.default} quality={profile.quality.default} onChange={(size, quality) => {
                        const values = profile.size.values.includes(size) ? profile.size.values : [...profile.size.values, size];
                        update({ size: { ...profile.size, values, default: size }, ...(quality && imageResolutionUsesQuality(profile) ? { quality: { ...profile.quality, default: quality } } : {}) });
                    }} />
                </fieldset>}
                {showOtherSizes && <section className="generation-group">
                    <div className="generation-heading">{showSizePicker ? "其他尺寸" : "尺寸"}</div>
                    <div className="generation-choices" role="group" aria-label="其他尺寸">
                        {otherSizes.map(size => <button type="button" key={size} disabled={disabled} aria-pressed={profile.size.default === size} onClick={() => updateSize({ default: size })}>{size}</button>)}
                    </div>
                </section>}
                {showQuality && <section className="generation-group">
                    <div className="generation-heading">质量</div>
                    <div role="group" aria-label="默认质量" className="generation-choices">
                        {profile.quality.values.map(quality => <button type="button" key={quality} disabled={disabled} aria-pressed={quality === profile.quality.default} onClick={() => updateQuality({ default: quality })}>{imageQualityLabel(quality)}</button>)}
                    </div>
                </section>}
            </section>}
            {(showLayers || !showDefaults) && <CapabilityGroup title="生成用途" expanded>
                {imageGenerationField}
                {showLayers && layerDecompositionField}
            </CapabilityGroup>}
            <CapabilityGroup title="生成方式与规格" hint={sizes.size ? `${sizes.size} 种尺寸` : undefined}>
                {showDefaults && !showLayers && imageGenerationField}
                {!metaso && contract?.maxOutputs !== 1 && <CapabilityBlock title="生成数量">
                    <NumberField label="单次请求张数" value={profile.maxOutputs} min={1} max={contract?.maxOutputs} disabled={disabled} onChange={(maxOutputs) => update({ maxOutputs: maxOutputs || 1 })} />
                </CapabilityBlock>}
                <CapabilityBlock title="尺寸参数">
                    {!contract && !metaso && <>
                    <ImageSizeHelp />
                    <SegmentedControl
                        block
                        disabled={disabled}
                        value={profile.size.parameter}
                        options={[
                            { label: "不发送", value: "none" },
                            { label: "size", value: "size" },
                            { label: "aspect_ratio", value: "aspect_ratio" },
                        ]}
                        onChange={(value) => {
                            const parameter = value as ImageCapabilityConfig["size"]["parameter"];
                            updateSize(
                                parameter === "none" ? { parameter, values: [], presets: undefined, default: "auto", allowCustom: false } : imageSizeConfigWithPresets({ ...profile, size: { ...profile.size, parameter } }, imageSizePresets(profile)),
                            );
                        }}
                    />
                    </>}
                    {profile.size.parameter !== "none" ? (
                        <>
                            <ImageSizePresetsEditor hideDefault profile={profile} disabled={disabled} onChange={updateSize} />
                            <ParameterField label="允许自定义" description="允许用户输入支持值之外的尺寸" supported={profile.size.allowCustom} disabled={disabled} onChange={(allowCustom) => updateSize({ allowCustom })} />
                        </>
                    ) : null}
                </CapabilityBlock>
            </CapabilityGroup>

            <CapabilityGroup title="输入限制" hint={`最多 ${profile.references.maxImages} 张参考图`}>
                <div className="grid gap-3">
                    {(limits?.maxImages ?? contract?.references.maxImages) !== 0 && <>
                        <NumberField label="最大参考图" value={profile.references.maxImages} min={0} max={limits?.maxImages ?? contract?.references.maxImages} disabled={disabled} onChange={(maxImages) => updateReferences({ maxImages: maxImages || 0 })} />
                        <NumberField label="单图上限 MB" value={bytesToMB(profile.references.maxImageBytes)} min={0} max={contract && bytesToMB(contract.references.maxImageBytes)} disabled={disabled} onChange={(maxImageBytes) => updateReferences({ maxImageBytes: mbToBytes(maxImageBytes) })} />
                    </>}
                    <NumberField label="提示词最大字符数" value={profile.references.promptMaxChars} min={1} max={contract?.references.promptMaxChars} disabled={disabled} onChange={(promptMaxChars) => updateReferences({ promptMaxChars: promptMaxChars || 1 })} />
                </div>
                {!metaso && contract?.references.maskSupported !== false && <ParameterField label="蒙版编辑" description="允许提交局部编辑蒙版" supported={profile.references.maskSupported} disabled={disabled} onChange={(maskSupported) => updateReferences({ maskSupported })} />}
            </CapabilityGroup>

            {!metaso && <CapabilityGroup title="可选参数" description="质量、背景与响应格式等非必填能力">
                <ParameterField label="图片质量" description="发送 quality 参数" supported={profile.quality.supported} disabled={disabled} onChange={(supported) => updateQuality({ supported })} />
                {profile.quality.supported ? (
                    <div className="grid gap-3 sm:grid-cols-2">
                        <Field label="质量支持值">
                            <Select
                                mode="tags"
                                className="admin-capability-tags w-full"
                                disabled={disabled}
                                value={profile.quality.values}
                                tokenSeparators={[","]}
                                placeholder="例如 auto, low, medium, high, 1k, 2k, 4k"
                                onChange={(values) => updateQuality({ values, default: values.includes(profile.quality.default) ? profile.quality.default : values[0] || "auto" })}
                            />
                        </Field>
                    </div>
                ) : null}
                <BooleanField label="透明背景" value={profile.transparentBackground} disabled={disabled} onChange={(transparentBackground) => update({ transparentBackground })} />
                <div className="grid gap-3 sm:grid-cols-2">
                    <ParameterField label="response_format" description="发送 b64_json 响应格式" supported={profile.responseFormat.supported} disabled={disabled} onChange={(supported) => update({ responseFormat: { supported } })} />
                    <ParameterField label="output_format" description="发送 PNG 输出格式" supported={profile.outputFormat.supported} disabled={disabled} onChange={(supported) => update({ outputFormat: { supported } })} />
                    {animatedGifField}
                </div>
            </CapabilityGroup>}

            {children}
        </div>
    );
}

export function CapabilityGroup({ title, description, hint, children, expanded = false }: { title: string; description?: string; hint?: string; children: ReactNode; expanded?: boolean }) {
    return (
        <details open={expanded} className="admin-capability-group">
            <summary>
                <span>{title}</span>
                {hint && <span className="model-capability-hint">{hint}</span>}
                <ChevronDown size={16} aria-hidden />
            </summary>
            <div className="model-capability-body">
                {description && <p className="model-capability-hint">{description}</p>}
                {children}
            </div>
        </details>
    );
}

function CapabilityBlock({ title, children }: { title: string; children: ReactNode }) {
    return (
        <section className="admin-capability-block">
            <div className="admin-capability-block-title">{title}</div>
            <div className="space-y-2">{children}</div>
        </section>
    );
}

function ReferenceCard({ title, description, children }: { title: string; description: string; children: ReactNode }) {
    return (
        <section className="admin-capability-reference-card">
            <header className="admin-capability-reference-card-heading">
                <h3>{title}</h3>
                <p>{description}</p>
            </header>
            <div className="admin-capability-reference-fields">{children}</div>
        </section>
    );
}

function ProtocolParameterCard({ step, title, description, children, className = "" }: { step: string; title: string; description: string; children: ReactNode; className?: string }) {
    return (
        <section className={`admin-capability-protocol-card ${className}`}>
            <header className="admin-capability-protocol-card-heading">
                <span>{step}</span>
                <div>
                    <h3>{title}</h3>
                    <p>{description}</p>
                </div>
            </header>
            <div className="admin-capability-protocol-fields">{children}</div>
        </section>
    );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
    return (
        <label className="block min-w-0">
            <span className="mb-1 block text-[var(--fs-tiny)] text-foreground/48">{label}</span>
            {children}
        </label>
    );
}

function NumberField({ label, value, min, max, disabled, onChange }: { label: string; value?: number; min: number; max?: number; disabled: boolean; onChange: (value: number | null) => void }) {
    return (
        <label className="admin-capability-number-field block min-w-0">
            <span className="admin-capability-field-label mb-1.5 block text-xs text-foreground/62">{label}</span>
            <InputNumber className="w-full" disabled={disabled} min={min} max={max} precision={0} value={value} onChange={onChange} />
        </label>
    );
}

function BooleanField({ label, value, disabled, onChange }: { label: string; value: { supported: boolean; default: boolean }; disabled: boolean; onChange: (value: { supported: boolean; default: boolean }) => void }) {
    return (
        <div className="admin-capability-boolean-field flex items-center justify-between gap-3 rounded-md border border-border/60 px-3 py-2.5">
            <div className="min-w-0">
                <div className="text-xs font-medium">{label}</div>
                <div className="text-[var(--fs-tiny)] text-foreground/45">可发送参数与默认值</div>
            </div>
            <div className="flex shrink-0 items-center gap-3">
                <label className="grid justify-items-center gap-1 text-[var(--fs-tiny)] text-foreground/45">
                    <span>支持</span>
                    <Switch aria-label={`${label}支持`} size="sm" disabled={disabled} checked={value.supported} onChange={(supported) => onChange({ ...value, supported })} />
                </label>
                <label className="grid justify-items-center gap-1 text-[var(--fs-tiny)] text-foreground/45">
                    <span>默认</span>
                    <Switch aria-label={`${label}默认值`} size="sm" disabled={disabled || !value.supported} checked={value.default} onChange={(defaultValue) => onChange({ ...value, default: defaultValue })} />
                </label>
            </div>
        </div>
    );
}

function ParameterField({ label, description, supported, disabled, onChange }: { label: string; description: string; supported: boolean; disabled: boolean; onChange: (supported: boolean) => void }) {
    return (
        <div className="admin-capability-parameter-field flex min-h-12 items-center justify-between gap-3 rounded-md border border-border/60 px-3 py-2.5">
            <div className="min-w-0">
                <div className="break-all text-xs font-medium">{label}</div>
                <div className="mt-0.5 text-[var(--fs-tiny)] leading-5 text-foreground/45">{description}</div>
            </div>
            <label className="grid shrink-0 justify-items-center gap-1 text-[var(--fs-tiny)] text-foreground/45">
                <span>支持</span>
                <Switch aria-label={`${label}支持`} size="sm" disabled={disabled} checked={supported} onChange={onChange} />
            </label>
        </div>
    );
}

function bytesToMB(value: number) {
    return value ? Math.round((value / (1024 * 1024)) * 10) / 10 : 0;
}

function mbToBytes(value: number | null) {
    return Math.max(0, Math.round(Number(value || 0) * 1024 * 1024));
}

function parseIntegerList(value: string) {
    return Array.from(
        new Set(
            value
                .split(/[,，]/)
                .map((item) => Number(item.trim()))
                .filter((item) => Number.isInteger(item) && (item > 0 || item === -1)),
        ),
    ).sort((left, right) => left - right);
}
