import { ImageOff } from "lucide-react";
import { useState } from "react";

import { CachedResourceImage } from "@/components/cached-resource-image";
import { useResourceVideoPlayback } from "@/hooks/use-resource-video-playback";
import { cn } from "@/lib/utils";
import { ownedResourceIdFromMediaRef, resourceStorageKey } from "@/services/api/resources";

const DEFAULT_UNAVAILABLE_LABEL = "预览不可用，素材可能已删除";

type MediaPreviewProps = {
    src: string;
    kind: "image" | "video";
    alt?: string;
    className?: string;
    fallbackClassName?: string;
    fallbackLabel?: string;
    controls?: boolean;
    loading?: "eager" | "lazy";
    width?: number;
    height?: number;
    onUnavailable?: () => void;
};

export function MediaPreview(props: MediaPreviewProps) {
    if (props.kind === "video") return <VideoMediaPreview {...props} />;
    return <ImageMediaPreview {...props} />;
}

function ImageMediaPreview({ src, alt = "", className, fallbackClassName, fallbackLabel = DEFAULT_UNAVAILABLE_LABEL, loading, width, height, onUnavailable }: MediaPreviewProps) {
    const [failedSrc, setFailedSrc] = useState("");
    const unavailable = failedSrc === src;
    const resourceId = ownedResourceIdFromMediaRef(undefined, src);

    const handleUnavailable = () => {
        setFailedSrc(src);
        onUnavailable?.();
    };

    const fallback = (
        <span className={cn("media-unavailable", fallbackClassName)} role="img" aria-label={fallbackLabel} title={fallbackLabel}>
            <ImageOff aria-hidden="true" />
            <span>{fallbackLabel}</span>
        </span>
    );
    if (unavailable) return fallback;
    if (resourceId) return <CachedResourceImage storageKey={resourceStorageKey(resourceId)} src={src} alt={alt} width={width} height={height} loading={loading} eager={loading !== "lazy"} className={className} fallback={fallback} loadingFallback={null} onError={handleUnavailable} />;

    return <img src={src} alt={alt} width={width} height={height} loading={loading} className={className} onError={handleUnavailable} />;
}

function VideoMediaPreview({ src, alt, className, fallbackClassName, controls = false, width, height }: MediaPreviewProps) {
    const resourceId = ownedResourceIdFromMediaRef(undefined, src);
    const playback = useResourceVideoPlayback(resourceId ? resourceStorageKey(resourceId) : "", src);
    if (playback.error) {
        return (
            <div className={cn("media-unavailable", fallbackClassName)} role="status">
                <ImageOff aria-hidden="true" />
                <span>{playback.error}</span>
                <button type="button" className="underline" onClick={playback.retry}>重新加载</button>
            </div>
        );
    }
    if (!playback.url) {
        return <span className={cn("media-unavailable", fallbackClassName)} role="status">正在加载视频预览</span>;
    }
    return <video src={playback.url} aria-label={alt} width={width} height={height} muted={!controls} playsInline controls={controls} preload="metadata" className={className} onError={() => { if (!playback.requestCompatible()) playback.fail(); }} />;
}
