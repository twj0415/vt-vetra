import { expect, test } from "bun:test";
import { defaultImageCapabilityConfig, defaultModelCapabilityConfig } from "@/lib/model-capabilities";
import { applyImageProposalOptions, applyVideoProposalOptions, proposalOptionLabels, proposalOptionsFeedback } from "@/pages/create/creation-proposal-options";

test("aspect-ratio image models take the ratio and map quality intent to a tier", () => {
    const profile = defaultImageCapabilityConfig("openai-image", "test");
    profile.size = { parameter: "aspect_ratio", values: ["1:1", "16:9", "9:16"], default: "1:1", allowCustom: false };
    profile.quality = { supported: true, values: ["1k", "2k", "4k"], default: "1k" };
    const result = applyImageProposalOptions(profile, { size: "1:1", quality: "1k" }, { aspectRatio: "9:16", quality: "max" });
    expect(result.options).toEqual({ size: "9:16", quality: "4k" });
    expect(result.skipped).toEqual([]);
    expect(applyImageProposalOptions(profile, { size: "1:1", quality: "1k" }, { quality: "high" }).options).toEqual({ quality: "2k" });
});

test("unsupported ratios keep the user's setting and are reported", () => {
    const profile = defaultImageCapabilityConfig("openai-image", "test");
    profile.size = { parameter: "aspect_ratio", values: ["1:1", "16:9"], default: "1:1", allowCustom: false };
    const result = applyImageProposalOptions(profile, { size: "16:9", quality: "auto" }, { aspectRatio: "21:9" });
    expect(result.options).toEqual({});
    expect(proposalOptionsFeedback(result)).toContain("当前模型不支持比例 21:9");
});

test("pixel-size image models pick the preset matching ratio and tier", () => {
    const profile = defaultImageCapabilityConfig("openai-image", "test");
    profile.size = { parameter: "size", values: ["1024x1024", "1024x1824", "1824x1024", "1536x2752", "2048x2048"], default: "1024x1024", allowCustom: false };
    profile.quality = { supported: false, values: [], default: "auto" };
    expect(applyImageProposalOptions(profile, { size: "1024x1024", quality: "auto" }, { aspectRatio: "9:16" }).options).toEqual({ size: "1024x1824" });
    expect(applyImageProposalOptions(profile, { size: "1024x1024", quality: "auto" }, { aspectRatio: "9:16", quality: "high" }).options).toEqual({ size: "1536x2752" });
});

test("semantic image quality values map by meaning", () => {
    const profile = defaultImageCapabilityConfig("openai-image", "test");
    profile.size = { parameter: "none", values: [], default: "auto", allowCustom: false };
    profile.quality = { supported: true, values: ["auto", "low", "medium", "high"], default: "auto" };
    const result = applyImageProposalOptions(profile, { size: "auto", quality: "auto" }, { aspectRatio: "9:16", quality: "high" });
    expect(result.options).toEqual({ quality: "high" });
    expect(result.skipped).toEqual(["比例 9:16"]);
});

test("video options snap to the model's ratios, resolutions and durations", () => {
    const video = defaultModelCapabilityConfig().video!;
    video.ratios = ["16:9", "9:16"]; video.resolutions = ["480p", "720p", "1080p"];
    video.duration = { selection: "enum", values: [5, 10], default: 5 };
    expect(applyVideoProposalOptions(video, { aspectRatio: "9:16", quality: "max", seconds: 8 }).options).toEqual({ size: "9:16", vquality: "1080p", videoSeconds: "10" });
    expect(applyVideoProposalOptions(video, { quality: "standard" }).options).toEqual({ vquality: "720p" });
    expect(applyVideoProposalOptions(video, { aspectRatio: "21:9" }).skipped).toEqual(["比例 21:9"]);
    video.resolutions = ["768P", "2K"];
    video.maxDurationByResolution = { "2K": 15 };
    video.duration = { selection: "range", min: 4, max: 30, step: 1, default: 6 };
    expect(applyVideoProposalOptions(video, { seconds: 30 }, "2K").options.videoSeconds).toBe("15");
    expect(applyVideoProposalOptions(video, { quality: "max", seconds: 30 }, "768P").options).toEqual({ vquality: "2K", videoSeconds: "15" });
    expect(applyVideoProposalOptions(video, { seconds: 30 }, "768P").options.videoSeconds).toBe("30");
});

test("labels and feedback describe the change plainly", () => {
    expect(proposalOptionLabels({ aspectRatio: "9:16", quality: "high", seconds: 8 })).toEqual(["9:16", "高清", "8 秒"]);
    expect(proposalOptionLabels(undefined)).toEqual([]);
    expect(proposalOptionsFeedback({ options: {}, applied: [], skipped: [] })).toBe("");
    expect(proposalOptionsFeedback({ options: { size: "9:16" }, applied: ["比例 9:16"], skipped: [] })).toBe("已带入提示词。已把生成设置调整为：比例 9:16。");
});
