import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { FFmpegInstance } from "../src/lib/canvas/canvas-ffmpeg-session";

(globalThis as { __VETRA_HEAVY_MEDIA_ENABLED__?: boolean }).__VETRA_HEAVY_MEDIA_ENABLED__ = true;

function deferred<T = void>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function isoBmff() {
    const writeAscii = (bytes: Uint8Array, offset: number, value: string) => {
        for (let index = 0; index < value.length; index += 1) bytes[offset + index] = value.charCodeAt(index);
    };
    const box = (type: string, payload: Uint8Array) => {
        const bytes = new Uint8Array(8 + payload.byteLength);
        new DataView(bytes.buffer).setUint32(0, bytes.byteLength);
        writeAscii(bytes, 4, type);
        bytes.set(payload, 8);
        return bytes;
    };
    const concat = (parts: Uint8Array[]) => {
        const bytes = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
        let offset = 0;
        for (const part of parts) {
            bytes.set(part, offset);
            offset += part.byteLength;
        }
        return bytes;
    };
    const hdlr = new Uint8Array(24);
    writeAscii(hdlr, 8, "vide");
    const stsz = new Uint8Array(12);
    new DataView(stsz.buffer).setUint32(8, 1);
    const stts = new Uint8Array(16);
    new DataView(stts.buffer).setUint32(4, 1);
    new DataView(stts.buffer).setUint32(8, 1);
    return concat([
        box("ftyp", new TextEncoder().encode("isom")),
        box("mdat", new Uint8Array(48)),
        box("moov", box("trak", box("mdia", concat([
            box("hdlr", hdlr),
            box("minf", box("stbl", concat([box("stsz", stsz), box("stts", stts)]))),
        ])))),
    ]);
}

const videoBytes = isoBmff();
const instances: FakeFFmpeg[] = [];
const media = new Map<string, Blob>();

class FakeFFmpeg {
    terminated = false;
    written: string[] = [];
    execCount = 0;
    readonly started = deferred();
    private blocked: { resolve: (code: number) => void; reject: (error: unknown) => void }[] = [];
    constructor() { instances.push(this); }
    async load() {}
    on() {}
    async writeFile(name: string) { this.written.push(name); }
    async ffprobe() { return -1; }
    async readFile(name: string) {
        if (name.endsWith(".json")) return JSON.stringify({ streams: [{ codec_type: "video", duration: "1" }] });
        return videoBytes;
    }
    async deleteFile() {}
    async exec() {
        this.execCount += 1;
        this.started.resolve();
        return new Promise<number>((resolve, reject) => {
            if (this.terminated) {
                reject(new Error("terminated"));
                return;
            }
            this.blocked.push({ resolve, reject });
        });
    }
    finish(code = 0) {
        const blocked = this.blocked.splice(0);
        for (const item of blocked) item.resolve(code);
    }
    terminate() {
        this.terminated = true;
        const blocked = this.blocked.splice(0);
        for (const item of blocked) item.reject(new Error("terminated"));
    }
}

mock.module("@ffmpeg/ffmpeg", () => ({ FFmpeg: FakeFFmpeg }));
mock.module("@ffmpeg/util", () => ({ fetchFile: async (blob: Blob) => new Uint8Array(await blob.arrayBuffer()) }));
mock.module("@ffmpeg/core?url", () => ({ default: "core.js" }));
mock.module("@ffmpeg/core/wasm?url", () => ({ default: "core.wasm" }));
mock.module("@/services/file-storage", () => ({ getMediaBlob: async (key: string) => media.get(key) ?? new Blob(["fixture"], { type: "video/mp4" }) }));

const { mergeVideos, loadFFmpeg, warmFFmpeg } = await import("../src/lib/canvas/canvas-video-merge");
const { trimVideoSegment } = await import("../src/lib/canvas/canvas-video-segment");
const { resetCanvasFFmpegSessionForTests } = await import("../src/lib/canvas/canvas-ffmpeg-session");

const inputs = [
    { id: "a", storageKey: "video:a" },
    { id: "b", storageKey: "video:b" },
];

async function worker(index: number) {
    for (let attempt = 0; attempt < 50 && !instances[index]; attempt += 1) await Promise.resolve();
    if (!instances[index]) throw new Error(`ffmpeg worker ${index} was not created`);
    await instances[index].started.promise;
    return instances[index];
}

beforeEach(() => {
    instances.length = 0;
    resetCanvasFFmpegSessionForTests();
});
afterEach(() => {
    resetCanvasFFmpegSessionForTests();
    media.clear();
});

test("canceling a queued merge does not terminate the active merge worker", async () => {
    const first = mergeVideos(inputs);
    const activeWorker = await worker(0);
    const queued = new AbortController();
    const second = mergeVideos(inputs, undefined, queued.signal);
    queued.abort();
    await expect(second).rejects.toMatchObject({ name: "AbortError" });
    expect(instances).toHaveLength(1);
    expect(activeWorker.terminated).toBe(false);
    activeWorker.finish(0);
    const blob = await first;
    expect(blob.type).toBe("video/mp4");
    expect(blob.size).toBeGreaterThan(0);
    expect(activeWorker.written.some((name) => /^s1_input-0\.mp4$/.test(name))).toBe(true);
    expect(activeWorker.terminated).toBe(false);
});

test("canceling an active merge then retrying uses a new worker", async () => {
    const active = new AbortController();
    const first = mergeVideos(inputs, undefined, active.signal);
    const firstWorker = await worker(0);
    active.abort();
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    expect(firstWorker.terminated).toBe(true);

    const retry = mergeVideos(inputs);
    const retryWorker = await worker(1);
    retryWorker.finish(0);
    const blob = await retry;
    expect(blob.size).toBeGreaterThan(0);
    expect(instances).toHaveLength(2);
    expect(retryWorker.terminated).toBe(false);
    expect(retryWorker.written.some((name) => name.startsWith("s2_"))).toBe(true);
});

test("trim waits behind merge and aborting merge does not kill the queued trim once it runs", async () => {
    const mergeAbort = new AbortController();
    const merging = mergeVideos(inputs, undefined, mergeAbort.signal);
    const mergeWorker = await worker(0);
    const trim = trimVideoSegment({ storageKey: "video:a" }, { startMs: 0, endMs: 1000 }, 2000);
    mergeAbort.abort();
    await expect(merging).rejects.toMatchObject({ name: "AbortError" });
    const trimWorker = await worker(1);
    trimWorker.finish(0);
    const blob = await trim;
    expect(blob.type).toBe("video/mp4");
    expect(mergeWorker.terminated).toBe(true);
    expect(trimWorker.terminated).toBe(false);
});

test("warmFFmpeg parks an idle worker that merge can steal", async () => {
    const warmed = await warmFFmpeg();
    expect(instances).toHaveLength(1);
    const merging = mergeVideos(inputs);
    await instances[0].started.promise;
    expect(warmed).toBe(instances[0]);
    expect(instances).toHaveLength(1);
    instances[0].finish(0);
    await merging;
    expect(await loadFFmpeg()).toBe(instances[0]);
});

test("canvas merge keeps each clip's sound at its own position with the bundled FFmpeg core", async () => {
    const globals = globalThis as any;
    const previousSelf = globals.self, previousImportScripts = globals.importScripts;
    globals.self = { location: { href: "file:///ffmpeg-core.js" } };
    globals.importScripts = () => undefined;
    try {
        const coreUrl = new URL("../node_modules/@ffmpeg/core/dist/esm/ffmpeg-core.js", import.meta.url);
        const { default: createCore } = await import(coreUrl.href);
        const core = await createCore({ wasmBinary: await Bun.file(new URL("ffmpeg-core.wasm", coreUrl)).arrayBuffer() });
        const run = (command: "ffprobe" | "exec", args: string[]) => {
            core.reset();
            core[command](...args);
            return core.ret;
        };
        const worker = {
            ffprobe: async (args: string[]) => run("ffprobe", args),
            exec: async (args: string[]) => run("exec", args),
            writeFile: async (name: string, data: string | Uint8Array) => core.FS.writeFile(name, data),
            readFile: async (name: string, encoding = "binary") => core.FS.readFile(name, { encoding }),
            deleteFile: async (name: string) => core.FS.unlink(name),
            terminate() {},
        } as FFmpegInstance;
        resetCanvasFFmpegSessionForTests({ spawn: async () => worker });

        const clip = (id: string, frequency = 0, sampleRate = 44100, channels = 1) => {
            const sound = frequency ? ["-f", "lavfi", "-i", `sine=frequency=${frequency}:sample_rate=${sampleRate}:duration=1`, "-ac", String(channels), "-c:a", "aac"] : [];
            expect(run("exec", ["-f", "lavfi", "-i", "color=blue:s=96x64:r=25:d=1", ...sound, "-c:v", "libx264", "input.mp4"])).toBe(0);
            media.set(id, new Blob([core.FS.readFile("input.mp4")], { type: "video/mp4" }));
            return { id, storageKey: id };
        };
        const silent = clip("silent");
        const mono = clip("mono", 440);
        const stereo = clip("stereo", 880, 48000, 2);
        const check = async (clips: typeof silent[], tones: number[]) => {
            const merged = await mergeVideos(clips);
            core.FS.writeFile("result.mp4", new Uint8Array(await merged.arrayBuffer()));
            expect(run("exec", ["-i", "result.mp4", "-map", "0:a:0", "-ac", "1", "-ar", "8000", "-f", "f32le", "result.pcm"])).toBe(0);
            const samples = new Float32Array(core.FS.readFile("result.pcm").buffer);
            expect(Math.abs(samples.length / 8000 - clips.length)).toBeLessThan(0.08);
            for (const [index, frequency] of tones.entries()) {
                // Measure the middle half-second, away from AAC priming at the cuts.
                const window = samples.subarray(index * 8000 + 2000, index * 8000 + 6000);
                if (!frequency) {
                    expect(window.every((sample) => Math.abs(sample) < 0.001)).toBe(true);
                    continue;
                }
                let real = 0, imaginary = 0;
                for (const [i, sample] of window.entries()) {
                    const phase = 2 * Math.PI * frequency * i / 8000;
                    real += sample * Math.cos(phase);
                    imaginary += sample * Math.sin(phase);
                }
                expect(Math.hypot(real, imaginary) / window.length).toBeGreaterThan(0.02);
            }
        };
        await check([silent, mono], [0, 440]);
        await check([mono, silent, stereo, silent], [440, 0, 880, 0]);
        await check([stereo, mono], [880, 440]);
        await check([mono, mono], [440, 440]);
        const silentResult = await mergeVideos([silent, silent]);
        core.FS.writeFile("result.mp4", new Uint8Array(await silentResult.arrayBuffer()));
        run("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type", "-of", "json", "result.mp4", "-o", "streams.json"]);
        expect(JSON.parse(core.FS.readFile("streams.json", { encoding: "utf8" })).streams).toEqual([{ codec_type: "video" }]);
    } finally {
        globals.self = previousSelf;
        globals.importScripts = previousImportScripts;
    }
}, 30000);
