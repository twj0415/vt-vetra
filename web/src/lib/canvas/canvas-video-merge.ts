import { fetchBackendOrExternal } from "@/services/api/backend-fetch";
import { getMediaBlob } from "@/services/file-storage";
import { hasIsoBmffTrack } from "./canvas-video-segment-args";
import { prewarmFFmpeg, withFFmpegLease, type CanvasFFmpegProgress, type FFmpegInstance } from "./canvas-ffmpeg-session";

export type MergeVideoInput = { id: string; url?: string; storageKey?: string };
export type MergeVideoProgress = CanvasFFmpegProgress;

// ffmpeg 只在用户明确合并视频时加载，避免把 wasm 和 worker 放进画布首屏包体。
export async function loadFFmpeg(onProgress?: (progress: MergeVideoProgress) => void) {
    if (typeof __VETRA_HEAVY_MEDIA_ENABLED__ !== "undefined" && !__VETRA_HEAVY_MEDIA_ENABLED__) {
        throw new Error("精简版未包含 FFmpeg 本地媒体工具；请安装完整媒体包或使用模型生成与原素材编排");
    }
    return prewarmFFmpeg(onProgress);
}

/**
 * Start the shared browser worker before a user confirms a media operation.
 * The promise and worker are identical to `loadFFmpeg`, so this only moves
 * first-use initialization out of the blocking submit path.
 */
export function warmFFmpeg() {
    return loadFFmpeg();
}

type MergeStream = {
    codec_type: string;
    duration?: string;
    disposition?: { attached_pic?: number };
};

type MergeClip = { name: string; hasAudio: boolean; duration: number };

async function probeClip(ffmpeg: FFmpegInstance, name: string, probeName: string, index: number): Promise<MergeClip> {
    // 内置 ffprobe 成功写入时也可能返回 -1，先清空上一个片段的结果，再校验实际内容。
    await ffmpeg.writeFile(probeName, new Uint8Array());
    const code = await ffmpeg.ffprobe([
        "-v", "error", "-show_entries", "stream=codec_type,duration:stream_disposition=attached_pic:format=duration",
        "-of", "json", name, "-o", probeName,
    ]);
    const message = `无法读取第 ${index + 1} 个视频的轨道信息，请检查素材是否完整`;
    if (code !== 0 && code !== -1) throw new Error(message);
    const raw = await ffmpeg.readFile(probeName, "utf8");
    let probe: { streams: MergeStream[]; format?: { duration?: string } };
    try {
        probe = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw));
    } catch {
        throw new Error(message);
    }
    if (!Array.isArray(probe?.streams)) throw new Error(message);
    const video = probe.streams.find((stream) => stream.codec_type === "video" && !stream.disposition?.attached_pic);
    if (!video) throw new Error(message);
    const hasAudio = probe.streams.some((stream) => stream.codec_type === "audio");
    const duration = Number(video.duration) || Number(probe.format?.duration);
    return { name, hasAudio, duration };
}

async function prepareClipAudio(ffmpeg: FFmpegInstance, clip: MergeClip, output: string, index: number) {
    if (!Number.isFinite(clip.duration) || clip.duration <= 0) throw new Error(`无法确定第 ${index + 1} 个视频的时长`);
    const args = ["-i", clip.name];
    if (!clip.hasAudio) args.push("-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo");
    args.push(
        "-map", "0:V:0", "-map", clip.hasAudio ? "0:a:0" : "1:a:0", "-c:v", "copy",
        // 先保留 PCM 采样，拼完整条音轨后只编码一次，避免多次叠加 AAC 编码延迟。
        "-af", "aresample=48000:async=1:first_pts=0,apad", "-ac", "2", "-c:a", "pcm_s16le",
        "-t", String(clip.duration), output,
    );
    if (await ffmpeg.exec(args) !== 0) throw new Error(`第 ${index + 1} 个视频的音轨处理失败`);
}

export async function mergeVideos(inputs: MergeVideoInput[], onProgress?: (progress: MergeVideoProgress) => void, signal?: AbortSignal) {
    if (inputs.length < 2) throw new Error("至少选择 2 个视频才能合并");
    signal?.throwIfAborted();
    return withFFmpegLease(async ({ ffmpeg, filePrefix }) => {
        const { fetchFile } = await import("@ffmpeg/util");
        const clips: MergeClip[] = [];
        const probeName = `${filePrefix}probe.json`;
        const concatName = `${filePrefix}concat.txt`;
        const mergedName = `${filePrefix}merged.mp4`;
        const files = new Set([probeName, concatName, mergedName]);
        try {
            for (let index = 0; index < inputs.length; index += 1) {
                signal?.throwIfAborted();
                const input = inputs[index];
                const storedBlob = input.storageKey ? await getMediaBlob(input.storageKey) : null;
                const remoteBlob = !storedBlob && input.url ? await fetchBackendOrExternal(input.url, { signal }).then((response) => {
                    if (!response.ok) throw new Error(`视频资源请求失败（${response.status}）`);
                    return response.blob();
                }) : null;
                const blob = storedBlob || remoteBlob;
                if (!blob) throw new Error(`无法读取第 ${index + 1} 个视频`);
                const name = `${filePrefix}input-${index}.mp4`;
                files.add(name);
                await ffmpeg.writeFile(name, await fetchFile(blob));
                clips.push(await probeClip(ffmpeg, name, probeName, index));
                onProgress?.({ phase: "reading", progress: Math.round(((index + 1) / inputs.length) * 45) });
            }
            // concat 以首段确定轨道，首段缺音轨时会静默丢弃后续的声音。
            const hasAudio = clips.some((clip) => clip.hasAudio);
            const concatList: string[] = [];
            onProgress?.({ phase: "encoding", progress: 55 });
            for (const [index, clip] of clips.entries()) {
                if (!hasAudio) {
                    concatList.push(`file '${clip.name}'`);
                    continue;
                }
                signal?.throwIfAborted();
                const prepared = `${filePrefix}prepared-${index}.mkv`;
                files.add(prepared);
                await prepareClipAudio(ffmpeg, clip, prepared, index);
                await ffmpeg.deleteFile(clip.name);
                files.delete(clip.name);
                concatList.push(`file '${prepared}'`, `duration ${clip.duration}`);
                onProgress?.({ phase: "encoding", progress: 55 + Math.round(((index + 1) / clips.length) * 35) });
            }
            await ffmpeg.writeFile(concatName, concatList.join("\n"));
            const concatArgs = ["-f", "concat", "-safe", "0", "-i", concatName, "-map", "0:V:0"];
            if (hasAudio) concatArgs.push("-map", "0:a:0", "-c:a", "aac", "-b:a", "160k");
            let exitCode = await ffmpeg.exec([...concatArgs, "-c:v", "copy", mergedName]);
            if (exitCode !== 0) {
                exitCode = await ffmpeg.exec([...concatArgs, "-c:v", "libx264", "-movflags", "+faststart", mergedName]);
            }
            if (exitCode !== 0) throw new Error("视频编码失败，请确认视频编码格式兼容");
            signal?.throwIfAborted();
            const output = await ffmpeg.readFile(mergedName);
            if (typeof output === "string" || !hasIsoBmffTrack(output, "vide")) throw new Error("视频合并失败，成片缺少有效画面");
            if (hasAudio && !hasIsoBmffTrack(output, "soun")) throw new Error("视频合并失败，成片缺少有效音轨");
            onProgress?.({ phase: "encoding", progress: 100 });
            return new Blob([output as BlobPart], { type: "video/mp4" });
        } catch (error) {
            signal?.throwIfAborted();
            throw error;
        } finally {
            if (!signal?.aborted) await Promise.all([...files].map((file) => ffmpeg.deleteFile(file).catch(() => undefined)));
        }
    }, { signal, onProgress });
}
