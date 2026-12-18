import { useRef, useState, type ReactNode } from "react";
import { Dropdown, Popover, Tooltip, type MenuProps } from "antd";
import { ArrowLeftRight, Check, ChevronDown, GalleryHorizontalEnd, ImageIcon, Images, Plus, RotateCcw, Type, Upload, Volume2, VolumeX, X } from "lucide-react";
import type { VideoCapabilityConfig } from "@/lib/model-capabilities";
import { activeVideoMode, assignVideoFrame, availableVideoModes, supportsEndFrame, videoFramePair, videoModeIssue, videoModeLabel, type VideoFrameRole, type VideoInputs, type VideoSelection } from "@/lib/video-mode";
import "./video-mode-picker.css";

const icons = { text_to_video: Type, reference_to_video: Images, image_to_video: GalleryHorizontalEnd };
export type VideoModeProps = {
    profile: VideoCapabilityConfig;
    input: VideoInputs;
    selection: VideoSelection;
    onChange: (patch: Partial<VideoSelection>) => void;
    disabled?: boolean;
};

export function VideoModePicker({ profile, input, selection, onChange, disabled, creation }: VideoModeProps & { creation?: boolean }) {
    const [open, setOpen] = useState(false);
    const active = activeVideoMode(profile, input, selection);
    const Icon = icons[active];
    const issue = videoModeIssue(profile, active, input);
    const select = (videoMode?: VideoSelection["videoMode"]) => {
        if (videoMode !== selection.videoMode) onChange({ videoMode, videoStartFrameNodeId: undefined, videoEndFrameNodeId: undefined });
        setOpen(false);
    };
    const menu = <div data-canvas-no-zoom role="group" aria-label="视频生成模式" className="w-40 text-[var(--fs-caption)] text-[var(--user-ink)]" onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
        <div className="flex h-7 items-center justify-between px-2 text-[var(--user-ink-muted)]">
            视频生成模式
            {selection.videoMode && <button type="button" aria-label="恢复自动判断" title="恢复自动判断" className="p-1" onClick={() => select()}><RotateCcw size={13} /></button>}
        </div>
        {availableVideoModes(profile).map(mode => {
            const ItemIcon = icons[mode];
            const reason = videoModeIssue(profile, mode, input);
            return <Tooltip key={mode} title={reason} placement="right">
                <button type="button" aria-pressed={mode === active} aria-disabled={!!reason} onClick={() => !reason && select(mode)}
                    className="flex h-8 w-full items-center gap-2 rounded-[var(--r-md)] px-2 hover:bg-[var(--user-surface-hover)] aria-pressed:bg-[var(--user-surface-hover)] aria-disabled:cursor-not-allowed aria-disabled:opacity-45">
                    <ItemIcon size={15} />{videoModeLabel(mode, profile)}{mode === active && <Check size={13} className="ml-auto" />}
                </button>
            </Tooltip>;
        })}
    </div>;
    return <Popover arrow={false} open={open && !disabled} onOpenChange={setOpen} placement="topLeft" trigger="click" content={menu} styles={{ container: { padding: 4 } }}>
        <button type="button" data-canvas-no-zoom aria-haspopup="dialog" aria-expanded={open && !disabled} disabled={disabled}
            title={issue || (selection.videoMode ? "手动选择，点击可恢复自动判断" : "根据素材自动判断")}
            onPointerDown={e => e.stopPropagation()} className={`video-mode-trigger ${creation ? "creation-footer-chip" : "canvas-composer-model-picker"}`}
            style={issue ? { color: "var(--status-error)" } : undefined}>
            <Icon size={14} />{videoModeLabel(active, profile)}<ChevronDown size={12} className={open ? "rotate-180" : ""} />
        </button>
    </Popover>;
}

type MediaOption = { id: string; name: string; previewUrl?: string; thumbnail?: ReactNode; preview?: ReactNode };
export type VideoMaterialActions = {
    onFiles?: (files: File[], role?: VideoFrameRole) => void;
    onLibrary?: (role?: VideoFrameRole) => void;
    onRemoveFrame?: (id: string) => void;
    accept?: string;
};

export function VideoSoundtrackButton({ selection, onChange, disabled, video, index, compact }: VideoModeProps & { video: MediaOption; index: number; compact?: boolean }) {
    const muted = new Set(selection.videoMutedInputs);
    const enabled = !muted.has(video.id);
    const Sound = enabled ? Volume2 : VolumeX;
    const label = `视频${index + 1}原声`;
    return <button type="button" disabled={disabled} aria-label={label} title={`${video.name} · ${enabled ? "关闭" : "开启"}原声`}
        aria-pressed={enabled} className={compact ? "video-material-sound" : "video-material-action"} onClick={() => {
            if (enabled) muted.add(video.id); else muted.delete(video.id);
            onChange({ videoMutedInputs: [...muted] });
        }}><Sound size={14} />{!compact && label}</button>;
}

type MaterialProps = VideoModeProps & VideoMaterialActions & { images: MediaOption[]; videos?: MediaOption[] };

export function VideoMaterialTools(props: MaterialProps) {
    const { profile, selection, input, images, videos = [], onChange, disabled, onRemoveFrame, onLibrary, onFiles, accept } = props;
    const fileInput = useRef<HTMLInputElement>(null);
    const uploadRole = useRef<VideoFrameRole | undefined>(undefined);
    const active = activeVideoMode(profile, input, selection);
    const reference = active === "reference_to_video";
    const frames = active === "image_to_video";
    const mixed = reference && profile.mixedFrameReferences && images.length > 0 && !input.videoCount && !input.audioCount;
    const showFrames = frames || mixed;
    const showAudio = reference && profile.videoSoundtrack && videos.length > 0;
    const showAdd = reference && (onFiles || onLibrary);
    const hiddenFrame = (!showFrames && selection.videoStartFrameNodeId) || ((!showFrames || !supportsEndFrame(profile)) && selection.videoEndFrameNodeId);
    const issue = videoModeIssue(profile, active, input);
    if (!showFrames && !showAudio && !showAdd && !issue && !hiddenFrame) return null;
    const pair = videoFramePair(selection, frames ? images.map(item => item.id) : [], supportsEndFrame(profile));
    const setFrame = (role: VideoFrameRole, id?: string) => onChange({ videoMode: active, ...assignVideoFrame(pair, role, id) });
    const sourceMenu = (role?: VideoFrameRole) => {
        const items: MenuProps["items"] = [];
        if (!role || frames) {
            if (onFiles) items.push({ key: "upload", label: "从本地上传", icon: <Upload size={15} />, onClick: () => {
                uploadRole.current = role;
                fileInput.current?.click();
            } });
            if (onLibrary) items.push({ key: "assets", label: "从资产库选择", icon: <Images size={15} />, onClick: () => onLibrary(role) });
        }
        if (role) images.forEach((image, index) => {
            if (image.id === pair[role]) return;
            items.push({ key: `image-${image.id}`, label: <span className="block max-w-44 truncate">图片{index + 1} · {image.name}</span>, onClick: () => setFrame(role, image.id) });
        });
        return items;
    };
    const frame = (role: VideoFrameRole) => {
        const label = role === "first" ? "首帧" : "尾帧";
        const current = pair[role];
        const image = images.find(item => item.id === current);
        const items = sourceMenu(role);
        const thumbnail = image?.thumbnail || (image?.previewUrl ? <img src={image.previewUrl} alt={image.name} draggable={false} /> : <ImageIcon size={18} />);
        const remove = () => {
            if (frames && image) onRemoveFrame?.(image.id);
            setFrame(role);
        };
        return <div className="video-frame-slot" data-video-frame={frames ? role : undefined}>
            {image && <Popover trigger="click" placement="top" destroyOnHidden content={<div data-canvas-no-zoom className="video-frame-preview">{image.preview || thumbnail}</div>}>
                <button type="button" className="video-frame-image" aria-label={`预览${label} ${image.name}`}>{thumbnail}</button>
            </Popover>}
            <Dropdown trigger={["click"]} placement="topLeft" destroyOnHidden menu={{ items }} disabled={disabled || !items.length}>
                <button type="button" className={image ? "video-frame-caption" : "video-material-add"} aria-label={`${image ? "替换" : "添加"}${label}`}
                    title={!items.length ? "请先连接图片" : undefined} disabled={disabled || !items.length}>
                    {!image && <Plus size={17} />}{current && !image ? `${label}失效` : label}{image && <ChevronDown size={11} />}
                </button>
            </Dropdown>
            {current && (reference || onRemoveFrame || !image) && <button type="button" className="video-frame-remove" aria-label={`移除${label}`} disabled={disabled} onClick={remove}><X size={13} /></button>}
        </div>;
    };
    const slots = showFrames && <div className="video-frame-pair" data-canvas-no-zoom>
        {frame("first")}
        {supportsEndFrame(profile) && <>
            <button type="button" aria-label="交换首尾帧" title="交换首尾帧" disabled={disabled || !pair.first || !pair.last} className="video-frame-swap" onClick={() => setFrame("first", pair.last)}><ArrowLeftRight size={15} /></button>
            {frame("last")}
        </>}
    </div>;
    return <div data-canvas-no-zoom className="video-material-tools" onPointerDown={e => e.stopPropagation()}>
        {onFiles && <input ref={fileInput} hidden type="file" multiple={reference} accept={frames ? "image/*" : accept} onChange={event => {
            const files = Array.from(event.target.files || []);
            event.target.value = "";
            if (files.length && !disabled) onFiles(files, uploadRole.current);
        }} />}
        {frames && slots}
        {showAdd && <Dropdown trigger={["click"]} placement="topLeft" menu={{ items: sourceMenu() }} disabled={disabled}>
            <button type="button" className="video-material-add" disabled={disabled} aria-label="添加参考素材"><Plus size={17} />添加</button>
        </Dropdown>}
        {mixed && <Popover trigger="click" placement="topLeft" content={slots}>
            <button type="button" className="video-material-action" disabled={disabled}><GalleryHorizontalEnd size={14} />{pair.first || pair.last ? "已指定首尾帧" : "指定首尾帧"}</button>
        </Popover>}
        {showAudio && videos.map((video, index) => <VideoSoundtrackButton key={video.id} {...props} video={video} index={index} />)}
        {hiddenFrame && <button type="button" className="underline" disabled={disabled} onClick={() => onChange({ videoStartFrameNodeId: undefined, videoEndFrameNodeId: undefined })}>清除不兼容的首尾帧绑定</button>}
        {issue && <span className="video-material-issue" role="status">{issue}</span>}
    </div>;
}
