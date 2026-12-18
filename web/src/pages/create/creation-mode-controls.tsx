import { Button, InputNumber, Popover, Switch } from "antd";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, SlidersHorizontal, Volume2, VolumeX } from "lucide-react";
import { ChannelModelSelect } from "@/components/channel-model-select";
import { GenerationParameterFields } from "@/components/generation-parameter-fields";
import { MetasoVideoUpgrade } from "@/components/metaso-video-tools";
import { VideoModePicker, type VideoModeProps } from "@/components/video-mode-picker";
import { creationVideoSelection, type VideoSelection } from "@/lib/video-mode";
import { withVideoSelection } from "./creation-upload";
import type { AssistantAttachment } from "@/services/api/agent-assistant";
import { ChoiceGroup } from "@/components/choice-group";
import { RatioIcon, VideoSettingsPanel, videoResolutionLabel, videoSecondsLabel, videoSizeLabel } from "@/components/video-settings-panel";
import { ImageSizePicker } from "@/components/image-size-picker";
import { channelModelOptions } from "@/lib/model-picker-options";
import { isMetasoVideoUpgrade } from "@/lib/generation-parameters";
import { modelCapabilityConfigFor } from "@/lib/model-capabilities";
import { GIF_FRAME_COUNT_PRESETS, GIF_FRAME_DURATION_PRESETS_MS, gifFrameDurationLabel, gifLoopSeconds, imageAnimatedGifSupported } from "@/lib/image-animation";
import { imageResolutionUsesQuality } from "@/lib/image-size-presets";
import type { CreationInputSettings } from "@/services/assistant-attachments";
import { selectableModelsByCapability, type AiConfig } from "@/stores/use-config-store";
import { creationGenerationConfig, creationOptionsForModelSwitch, creationParameterSummary } from "./creation-generation-config";

export { CreationModeTabs } from "@/components/creation/creation-mode-tabs";
export function defaultCreationSettings(config: AiConfig): CreationInputSettings {
    return { mode: "text", image: { model: config.imageModel, count: Number(config.creationImageCount) || 1, options: { ...config.creationImageOptions } }, video: { model: config.videoModel, count: 1, options: { ...config.creationVideoOptions } } };
}


export function creationVideoControls(config: AiConfig, settings: CreationInputSettings, attachments: AssistantAttachment[], disabled: boolean, onChange: (value: CreationInputSettings) => void): VideoModeProps | undefined {
    if (settings.mode !== "video") return;
    const { options, model } = settings.video;
    const live = creationGenerationConfig(config, "video", options, model);
    const profile = modelCapabilityConfigFor(live, model).video;
    if (!profile || isMetasoVideoUpgrade(live)) return;
    let selection: VideoSelection;
    try {
        selection = creationVideoSelection(options.videoIntent);
    } catch {
        return;
    }
    const count = (kind: AssistantAttachment["kind"]) => attachments.filter(item => item.kind === kind).length;
    return {
        profile, selection, disabled,
        input: { imageCount: count("image"), videoCount: count("video"), audioCount: count("audio") },
        onChange: patch => onChange(withVideoSelection(settings, { ...selection, ...patch })),
    };
}

export function CreationMediaControls({ config, settings, onChange, onMissingConfig, tools, disabled = false, prompt, onPrompt, attachments = [], videoProps }: { config: AiConfig; settings: CreationInputSettings; onChange: (value: CreationInputSettings) => void; onMissingConfig: () => void; tools?: ReactNode; disabled?: boolean; prompt?: string; onPrompt?: (value: string) => void; attachments?: AssistantAttachment[]; videoProps?: VideoModeProps }) {
    const [open, setOpen] = useState(false), [modelNotice, setModelNotice] = useState("");
    const trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null);
    const kind = settings.mode === "video" ? "video" : "image", image = kind === "image", state = settings[kind];
    const live = creationGenerationConfig(config, kind, state.options, state.model);
    const profile = modelCapabilityConfigFor(live, state.model);
    const upgrade = !image && isMetasoVideoUpgrade(live);
    const groups = channelModelOptions(config, selectableModelsByCapability(config, kind));
    const update = (patch: Partial<typeof state>) => onChange({ ...settings, [kind]: { ...state, ...patch } });
    const option = (patch: Record<string, string>) => update({ options: { ...state.options, ...patch } });
    const invalidIntent = !image && !upgrade && profile.video && !videoProps && state.options.videoIntent;
    const animationSupported = image && imageAnimatedGifSupported(profile.image);
    const animated = animationSupported && live.imageOutputFormat === "gif";
    // 摘要写全关键参数，发送按钮因此只需写"生成"。
    const fullSummary = creationParameterSummary(config, kind, state.model, state.options, state.count);
    const summary = image ? fullSummary.replace(/ · \d+ 张$/, "") : upgrade ? "升级至 2K" : [
        videoSizeLabel(live.size), videoResolutionLabel(live.vquality), profile.video?.durationSupported !== false && videoSecondsLabel(live.videoSeconds, profile.video, live.vquality),
    ].filter(Boolean).join(" · ");
    const Sound = live.videoGenerateAudio === "true" ? Volume2 : VolumeX;
    const accessibleSummary = fullSummary;
    useEffect(() => { setOpen(false); setModelNotice(""); }, [kind]);
    // 与底栏其他控件同时锁定（提交中等）；锁定时收起已打开的参数面板。
    useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
    useEffect(() => { if (open) requestAnimationFrame(() => (panel.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') || panel.current?.querySelector<HTMLElement>("button, input"))?.focus({ preventScroll: true })); }, [open]);
    const chooseModel = (model: string) => {
        const options = creationOptionsForModelSwitch(config, kind, state.options, state.model, model);
        update({ model, options: !image && state.options.videoIntent ? { ...options, videoIntent: state.options.videoIntent } : options });
        // 只有当前参数在新模型下不可用、被换成默认值时才提示，避免每次切换都显示。
        const changed = Object.entries(options).some(([key, value]) => String((live as unknown as Record<string, unknown>)[key] ?? "") !== String(value ?? ""));
        setModelNotice(changed ? "已按所选模型更新可用参数" : "");
    };
    const qualityLabels: Record<string, string> = { low: "低", medium: "中", high: "高", standard: "标准", hd: "高清", auto: "自动" };
    const countPresets = [1, 2, 4];
    // 清晰度与质量共用同一参数时（aspect_ratio 协议），质量已由清晰度决定，不再单列。
    const qualityRow = image && profile.image?.quality.supported && !imageResolutionUsesQuality(profile.image);
    const content = <div ref={panel} className="creation-parameter-panel" role="dialog" aria-label={image ? "图片参数" : "视频参数"} onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setOpen(false); trigger.current?.focus(); } }}>
        {modelNotice ? <p className="creation-chat-hint" role="status">{modelNotice}</p> : null}
        <div className="creation-parameter-body">
        {!image && <VideoSettingsPanel config={live} onConfigChange={(key, value) => option({ [key]: value })}>
            {upgrade && onPrompt && <MetasoVideoUpgrade config={live} prompt={prompt || ""} onPrompt={onPrompt} hasReferences={attachments.length > 0} />}
        </VideoSettingsPanel>}
        {image && profile.image && !animated ? <ImageSizePicker compact profile={profile.image} size={live.size} quality={live.quality} onChange={(size, quality) => update({ options: { ...state.options, size, ...(quality ? { quality } : {}) }, sizeManuallySelected: true })} /> : null}
        {image ? <>
            <div className="creation-parameter-row"><span className="creation-field-title">生成数量</span><div className="creation-count-choices">
                <ChoiceGroup ariaLabel="快捷数量" value={countPresets.includes(state.count) ? state.count : undefined} onChange={count => update({ count })} options={countPresets.map(value => ({ value, label: value }))} />
                <InputNumber className={countPresets.includes(state.count) ? undefined : "is-active"} size="small" controls={false}
                    aria-label="图片数量" placeholder="自定义" min={1} max={15} precision={0} value={state.count}
                    formatter={(value, info) => info.userTyping ? info.input : countPresets.includes(Number(value)) ? "" : String(value ?? "")}
                    onChange={value => update({ count: value || 1 })} />
            </div></div>
            {qualityRow ? <div className="creation-parameter-row"><span className="creation-field-title">质量</span><ChoiceGroup ariaLabel="图片质量" value={live.quality} onChange={quality => option({ quality })} options={profile.image!.quality.values.map(value => ({ value, label: qualityLabels[value] || value }))} /></div> : null}
            {animationSupported || profile.image?.transparentBackground.supported ? <div className="creation-parameter-switches">
                {animationSupported ? <label>动图 GIF<Switch size="small" aria-label="生成动图 GIF" checked={animated} onChange={value => option({ imageOutputFormat: value ? "gif" : "" })} /></label> : null}
                {profile.image?.transparentBackground.supported && !animated ? <label>透明背景<Switch size="small" aria-label="图片透明背景" checked={live.transparentBackground === "true"} onChange={value => option({ transparentBackground: String(value) })} /></label> : null}
            </div> : null}
            {animated ? <>
                <div className="creation-parameter-row"><span className="creation-field-title">帧数</span><ChoiceGroup ariaLabel="动图帧数" value={Number(live.gifFrameCount)} onChange={value => option({ gifFrameCount: String(value) })} options={GIF_FRAME_COUNT_PRESETS.map(value => ({ value, label: value }))} /></div>
                <div className="creation-parameter-row"><span className="creation-field-title">每帧</span><ChoiceGroup ariaLabel="每帧时长" value={Number(live.gifFrameDurationMs)} onChange={value => option({ gifFrameDurationMs: String(value) })} options={GIF_FRAME_DURATION_PRESETS_MS.map(value => ({ value, label: gifFrameDurationLabel(value) }))} /></div>
                <p className="creation-parameter-note">约 {gifLoopSeconds(live.gifFrameCount, live.gifFrameDurationMs)} 秒循环一次。帧尺寸由模型决定，不能用透明背景。</p>
            </> : null}
            {(profile.image?.fixedOutputs || 0) > 0 ? <p className="creation-parameter-note">该模型每次固定生成 {profile.image?.fixedOutputs} 张，创作页暂不支持，请在画布中使用或换一个模型。</p> : null}
            <GenerationParameterFields collapsed config={live} onChange={generationParameters => option({ generationParameters })} />
        </> : null}
        </div>
    </div>;
    return <div className="creation-media-toolbar">
        {tools}
        {groups.length ? <ChannelModelSelect className="canvas-assistant-model creation-media-model" aria-label={image ? "图片模型" : "视频模型"} size="small" variant="borderless" placement="topLeft" value={state.model} placeholder="选择模型" groups={groups} popupClassName="creation-popup-surface" disabled={disabled} onChange={chooseModel} onOpenChange={value => { if (value) setOpen(false); }} /> : <Button type="text" size="small" disabled={disabled} onClick={onMissingConfig}>配置生成模型</Button>}
        {invalidIntent && <button type="button" className="underline" disabled={disabled} onClick={() => option({ videoIntent: "" })}>重置失效的视频模式</button>}
        {videoProps && <VideoModePicker {...videoProps} creation />}
        <Popover trigger="click" placement="topLeft" align={{ overflow: { adjustY: true, shiftX: true, shiftY: true } }} arrow={false} open={open && !disabled} onOpenChange={next => setOpen(next && !disabled)} content={content} classNames={{ root: "creation-parameter-popover creation-popup-surface" }}>
            <button ref={trigger} type="button" className="creation-footer-chip creation-parameter-trigger" title="生成设置" aria-label={(image ? "图片参数 " : "视频参数 ") + accessibleSummary} aria-haspopup="dialog" aria-expanded={open && !disabled} disabled={disabled || !state.model}>
                {image || upgrade ? <SlidersHorizontal size={14} aria-hidden /> : <RatioIcon value={live.size} />}
                <span className="creation-parameter-summary">{summary}</span>
                {image && <span className="creation-parameter-count" aria-hidden="true"><span>· </span>{state.count} 张</span>}
                {!image && <span className="creation-parameter-short" aria-hidden="true">{upgrade ? "2K" : profile.video?.durationSupported === false ? "参数" : videoSecondsLabel(live.videoSeconds, profile.video, live.vquality)}</span>}
                {!image && !upgrade && profile.video?.generateAudio.supported && <Sound className="creation-parameter-audio" size={14} aria-hidden />}
                <ChevronDown size={12} aria-hidden />
            </button>
        </Popover>
    </div>;
}
