// Keep this credential-free allowlist aligned with contextcontract.Options.
export function generationContextOptions(config: Record<string, unknown>): Record<string, string> {
    const keys = ["size", "quality", "transparentBackground", "videoSeconds", "vquality", "videoGenerateAudio", "videoWatermark", "videoArkPrivateAssetUpload", "seedreamMode", "seedreamMaxImages", "seedreamOutputFormat", "seedreamOptimize", "seedreamWatermark", "imageOutputFormat", "gifFrameCount", "gifFrameDurationMs", "generationParameters", "videoIntent"];
    return Object.fromEntries(keys.flatMap(key => config[key] == null ? [] : [[key, String(config[key])]]));
}
