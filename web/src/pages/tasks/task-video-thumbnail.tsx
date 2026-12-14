import { useEffect, useRef, useState } from "react";
import { Video } from "lucide-react";
import { MediaPreview } from "@/components/media-preview";
import { captureVideoPoster } from "@/lib/video-poster";
import { ownedResourceIdFromMediaRef, resourceStorageKey } from "@/services/api/resources";
import { resolveResourceVideoPlayback } from "@/services/resource-video-playback";

/** 只解码进入视口的视频，复用串行解码队列；缩略图随组件释放，不写入用户资产。 */
export function TaskVideoThumbnail({ src }: { src: string }) {
    const container = useRef<HTMLSpanElement>(null);
    const [poster, setPoster] = useState<{ source: string; url: string }>();
    useEffect(() => {
        const controller = new AbortController();
        let objectUrl = "";
        let started = false;
        const capture = () => {
            if (started || controller.signal.aborted) return;
            started = true;
            void (async () => {
                const id = ownedResourceIdFromMediaRef(undefined, src);
                const media = await resolveResourceVideoPlayback(id ? resourceStorageKey(id) : "", src, controller.signal);
                controller.signal.throwIfAborted();
                const url = typeof media === "string" ? media : URL.createObjectURL(media.blob);
                try {
                    return await captureVideoPoster(url, { signal: controller.signal, maxWidth: 400 });
                } finally {
                    if (typeof media !== "string") URL.revokeObjectURL(url);
                }
            })().then((result) => {
                if (controller.signal.aborted || !result.poster) return;
                objectUrl = URL.createObjectURL(result.poster);
                setPoster({ source: src, url: objectUrl });
            }).catch((error) => {
                if (!controller.signal.aborted) console.warn("任务视频首帧提取失败", error instanceof Error ? error.name : "UnknownError");
            });
        };
        const observer = new IntersectionObserver((entries) => {
            if (entries.some((entry) => entry.isIntersecting)) {
                observer.disconnect();
                capture();
            }
        });
        if (container.current) observer.observe(container.current);
        return () => {
            controller.abort();
            observer.disconnect();
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
    }, [src]);
    return <span ref={container} className="block h-full w-full">
        {poster?.source === src ? <MediaPreview src={poster.url} kind="image" className="h-full w-full object-cover" /> : <span className="task-video-poster-placeholder"><Video /><small>视频预览</small></span>}
    </span>;
}
