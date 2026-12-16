import { Children, type CSSProperties, type ReactNode } from "react";
import { Copy } from "lucide-react";
import { ChoiceGroup, RatioShape } from "./choice-group";
import { AdvancedGenerationSettings, GenerationParameterFields } from "./generation-parameter-fields";
import { boolConfig, isSeedanceVideoConfig } from "@/lib/seedance-video";
import { generationParameters, isMetasoVideoUpgrade } from "@/lib/generation-parameters";
import { isVolcengineArkVideoProtocol } from "@/lib/model-protocols";
import { servicePresetFor } from "@/lib/model-service-presets";
import type { CanvasTheme } from "@/lib/canvas-theme";
import type { VideoSettingsConstraints } from "@/lib/video-settings-constraints";
import { formatVideoResolutionLabel, normalizeVideoDuration, sortVideoResolutionOptions, videoDimensionsForRatioAndResolution } from "@/lib/video-generation-options";
import { modelCapabilityConfigFor, normalizeVideoValue, resolveVideoResolutionValue, videoDurationOptions, type VideoCapabilityConfig } from "@/lib/model-capabilities";
import { resolveModelChannel, resolveModelRequestConfig, type AiConfig } from "@/stores/use-config-store";
import "./generation-settings.css";

const ratioOrder = ["adaptive", "auto", "21:9", "16:9", "9:16", "4:3", "1:1", "3:4"];

export function RatioIcon({ value }: { value: string }) {
    if (value === "auto" || value === "adaptive") return <Copy size={14} strokeWidth={1.6} aria-hidden />;
    return <RatioShape ratio={value.replace(/[x×]/i, ":")} size={15} />;
}

export function videoSizeLabel(value: string) {
    return value === "adaptive" || value === "auto" ? "自适应" : value;
}

export const videoResolutionLabel = formatVideoResolutionLabel;

export function videoSecondsLabel(value: string, profile?: VideoCapabilityConfig, resolution?: string) {
    const normalized = profile ? normalizeVideoValue(profile, { seconds: value, resolution }).seconds : normalizeVideoDuration(value);
    return normalized === "-1" ? "自动" : `${normalized}s`;
}

type VideoKey = "vquality" | "size" | "videoSeconds" | "videoGenerateAudio" | "videoWatermark" | "videoArkPrivateAssetUpload" | "generationParameters";
type VideoSettingsPanelProps = {
    taskConstraints?: VideoSettingsConstraints;
    config: AiConfig;
    onConfigChange: (key: VideoKey, value: string) => void;
    theme?: CanvasTheme;
    showTitle?: boolean;
    className?: string;
    children?: ReactNode;
};

export function VideoSettingsPanel({ config, onConfigChange, theme, showTitle, className = "", taskConstraints, children }: VideoSettingsPanelProps) {
    const profile = modelCapabilityConfigFor(config, config.model).video!;
    const protocol = resolveModelRequestConfig(config, config.model).interfaceType;
    const ark = theme && isVolcengineArkVideoProtocol(protocol) && isSeedanceVideoConfig(config);
    const jimeng = protocol === "volcengine-jimeng-video";
    const upgrade = isMetasoVideoUpgrade(config);
    const { fields, scope } = generationParameters(config);
    const watermark = !jimeng && profile.watermark.supported;
    const more = watermark || ark || Object.values(fields).some(field => field.enabled !== false) || Children.toArray(children).length > 0;
    const vars = theme ? { "--gen-ink": theme.node.text, "--gen-muted": theme.node.muted } as CSSProperties : undefined;
    const resolution = resolveVideoResolutionValue(profile, config.vquality);
    const seconds = normalizeVideoValue(profile, { seconds: config.videoSeconds, resolution }).seconds;
    const durationWarning = protocol === "metaso-video" && config.model.split("::").at(-1) === "MiniMax-H3" && Number(seconds) > 15 && servicePresetFor(resolveModelChannel(config, config.model)) === "metaso"
        ? "超过 15 秒，视频积分翻倍。" : undefined;
    return <div className={`generation-settings ${className}`} style={vars} data-canvas-no-zoom onMouseDown={event => event.stopPropagation()}>
        {showTitle && <strong>视频设置</strong>}
        {upgrade ? <div className="generation-heading">升级至 2K<span>沿用原视频规格</span></div> :
            <VideoOutputControls profile={profile} ratio={config.size} resolution={resolution} seconds={seconds} durationWarning={durationWarning}
                audio={boolConfig(config.videoGenerateAudio, profile.generateAudio.default)} constraints={taskConstraints}
                hideResolution={jimeng} hideAudio={jimeng} creation={!theme} onChange={onConfigChange} />}
        {more && <AdvancedGenerationSettings key={`${scope}-${upgrade}`} expanded={upgrade}>
            <GenerationParameterFields config={config} onChange={value => onConfigChange("generationParameters", value)} />
            {watermark && <BinarySetting label="添加水印" checked={boolConfig(config.videoWatermark, profile.watermark.default)} onChange={value => onConfigChange("videoWatermark", String(value))} />}
            {ark && <BinarySetting label="自动同步可信素材（确认拥有使用权）" checked={boolConfig(config.videoArkPrivateAssetUpload, true)} onChange={value => onConfigChange("videoArkPrivateAssetUpload", String(value))} />}
            {children}
        </AdvancedGenerationSettings>}
    </div>;
}

type OutputProps = {
    profile: VideoCapabilityConfig;
    ratio: string;
    resolution: string;
    seconds: string;
    durationWarning?: string;
    audio: boolean;
    onChange: (key: "size" | "vquality" | "videoSeconds" | "videoGenerateAudio", value: string) => void;
    constraints?: VideoSettingsConstraints;
    hideResolution?: boolean;
    hideAudio?: boolean;
    creation?: boolean;
    disabled?: boolean;
};

export function VideoOutputControls({ profile, ratio, resolution, seconds, durationWarning, audio, onChange, constraints, hideResolution, hideAudio, creation, disabled }: OutputProps) {
    const selected = normalizeVideoValue(profile, { ratio, resolution, seconds });
    const ratios = [...new Set([...ratioOrder.filter(value => profile.ratios.includes(value)), ...profile.ratios])];
    const resolutions = sortVideoResolutionOptions(profile.resolutions);
    const dimensions = !hideResolution && !constraints?.ratioLabel && videoDimensionsForRatioAndResolution(selected.ratio, selected.resolution);
    const ratioItems = ratios.map(value => ({ value, label: videoSizeLabel(value), icon: <RatioIcon value={value} />, ariaLabel: `视频比例 ${videoSizeLabel(value)}` }));
    return <>
        {ratios.length > 0 && <section className="generation-group">
            <div className="generation-heading">比例{dimensions && <span title="预估画面尺寸">{dimensions.width} × {dimensions.height}</span>}</div>
            {constraints?.ratioLabel ? <div className="generation-fixed">{constraints.ratioLabel}</div>
                : creation ? <ChoiceGroup ariaLabel="视频比例" columns={5} className="is-ratio" options={ratioItems} value={selected.ratio} onChange={value => onChange("size", value)} />
                : <div className="generation-ratios" role="group" aria-label="视频比例">
                    {ratioItems.map(item => <button key={item.value} type="button" disabled={disabled} aria-pressed={selected.ratio === item.value} onClick={() => onChange("size", item.value)}>
                        <span className="generation-ratio-icon" aria-hidden>{item.icon}</span>{item.label}
                    </button>)}
                </div>}
            {constraints?.ratioHelp && <p className="generation-note">{constraints.ratioHelp}</p>}
        </section>}
        {!hideResolution && resolutions.length > 0 && <section className="generation-group">
            <div className="generation-heading">清晰度</div>
            <div className="generation-choices generation-resolutions" role="group" aria-label="视频分辨率" style={{ gridTemplateColumns: `repeat(${Math.min(5, resolutions.length)}, minmax(0, 1fr))` }}>
                {resolutions.map(value => <button key={value} type="button" disabled={disabled} aria-pressed={selected.resolution === value} onClick={() => onChange("vquality", value)}>{videoResolutionLabel(value)}</button>)}
            </div>
        </section>}
        {constraints?.durationLocked ? <div className="generation-heading">视频时长<span>随原视频</span></div> : profile.durationSupported !== false &&
            <VideoDurationControl profile={profile} resolution={selected.resolution} value={Number(selected.seconds)} warning={durationWarning}
                disabled={disabled} onChange={value => onChange("videoSeconds", String(value))} />}
        {!hideAudio && profile.generateAudio.supported && <BinarySetting label="生成音频" checked={audio} disabled={disabled} onChange={value => onChange("videoGenerateAudio", String(value))} />}
    </>;
}

function BinarySetting({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void }) {
    return <section className="generation-group">
        <div className="generation-heading">{label}</div>
        <div role="group" aria-label={label} className="generation-choices">
            <button type="button" disabled={disabled} aria-pressed={checked} onClick={() => onChange(true)}>开启</button>
            <button type="button" disabled={disabled} aria-pressed={!checked} onClick={() => onChange(false)}>关闭</button>
        </div>
    </section>;
}

function VideoDurationControl({ profile, resolution, value, warning, disabled, onChange }: {
    profile: VideoCapabilityConfig;
    resolution: string;
    value: number;
    warning?: string;
    disabled?: boolean;
    onChange: (value: number) => void;
}) {
    const duration = profile.duration;
    const discrete = duration.selection === "enum";
    const options = discrete ? videoDurationOptions(profile, resolution) : [];
    if (discrete && !options.length) return null;
    const title = <div className="generation-duration-title">视频时长
        {warning && <span role="status">{warning}</span>}
    </div>;
    if (discrete && options.length <= 6) {
        return <section className="generation-group">
            <div className="generation-heading">{title}</div>
            <div role="group" aria-label="视频时长" className="generation-choices" style={{ gridTemplateColumns: `repeat(${Math.min(4, options.length)}, minmax(0, 1fr))` }}>
                {options.map(item => <button key={item} type="button" disabled={disabled} aria-pressed={item === value} onClick={() => onChange(item)}>{item === -1 ? "自动" : `${item}s`}</button>)}
            </div>
        </section>;
    }
    const min = discrete ? 0 : duration.fractionalMin ?? duration.min ?? 1;
    const max = discrete ? options.length - 1 : Math.min(duration.max ?? min, profile.maxDurationByResolution?.[resolution] ?? Infinity);
    const step = duration.continuous ? "any" : discrete ? 1 : duration.step || 1;
    const position = discrete ? Math.max(0, options.indexOf(value)) : value;
    const progress = max > min ? (position - min) / (max - min) : 1;
    const label = value === -1 ? "自动" : `${value}s`;
    const commit = (input: HTMLInputElement) => {
        const next = normalizeVideoValue(profile, { resolution, seconds: input.value || String(value) }).seconds;
        input.value = next;
        onChange(Number(next));
    };
    return <section className="generation-group">
        <div className="generation-heading">{title}
            {discrete || max <= min ? <span>{label}</span> : <label className="generation-seconds">
                <input key={`${resolution}-${value}`} type="number" inputMode={duration.continuous ? "decimal" : "numeric"} aria-label="视频时长（秒）"
                    disabled={disabled} min={min} max={max} step={step} defaultValue={value} onBlur={event => commit(event.currentTarget)}
                    onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }} />s
            </label>}
        </div>
        {max > min && <div className="generation-timeline" style={{ "--duration-progress": progress } as CSSProperties}>
            <input type="range" className="video-duration-range" aria-label="视频时长" aria-valuetext={label} disabled={disabled} min={min} max={max} step={step} value={position}
                onChange={event => {
                    const next = event.currentTarget.valueAsNumber;
                    onChange(discrete ? options[next] : duration.continuous ? Number(next.toFixed(3)) : next);
                }} />
        </div>}
    </section>;
}
