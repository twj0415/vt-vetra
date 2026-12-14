import type { AiConfig, ModelChannel } from "@/stores/use-config-store";

function sameModelConfigValue(left: unknown, right: unknown): boolean {
    if (left === right) return true;
    if (Array.isArray(left) || Array.isArray(right)) {
        return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => sameModelConfigValue(value, right[index]));
    }
    if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
    const a = left as Record<string, unknown>;
    const b = right as Record<string, unknown>;
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].every(key => sameModelConfigValue(a[key], b[key]));
}

function mergeValue<T>(base: T, local: T, remote: T): T {
    if (sameModelConfigValue(base, local)) return remote;
    if (sameModelConfigValue(base, remote) || sameModelConfigValue(local, remote)) return local;
    throw new Error("模型配置已在其他窗口修改，请重新加载最新配置后再编辑");
}

function mergeFields<T extends object>(base: T, local: T, remote: T): T {
    const merged = { ...remote };
    const keys = new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)] as Array<keyof T>);
    for (const key of keys) merged[key] = mergeValue(base[key], local[key], remote[key]);
    return merged;
}

export function mergeModelChannel(base: ModelChannel | undefined, local: ModelChannel | undefined, remote: ModelChannel | undefined) {
    if (base && local && remote) return mergeFields(base, local, remote);
    return mergeValue(base, local, remote);
}

export function mergeModelConfig(base: AiConfig, local: AiConfig, remote: AiConfig): AiConfig {
    const { channels: baseChannels, ...baseSettings } = base;
    const { channels: localChannels, ...localSettings } = local;
    const { channels: remoteChannels, ...remoteSettings } = remote;
    const byId = (channels: ModelChannel[]) => new Map(channels.map(channel => [channel.id, channel]));
    const previous = byId(baseChannels);
    const edited = byId(localChannels);
    const current = byId(remoteChannels);
    const ids = new Set([...current.keys(), ...edited.keys(), ...previous.keys()]);
    const channels = [...ids].flatMap(id => {
        const channel = mergeModelChannel(previous.get(id), edited.get(id), current.get(id));
        return channel ? [channel] : [];
    });
    return { ...mergeFields(baseSettings, localSettings, remoteSettings), channels };
}
