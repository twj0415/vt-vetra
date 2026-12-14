import { assistantModelOptions, resolveAssistantModel } from '@/lib/assistant-model';
import { modelLogoIcon } from '@/lib/model-logo-inference';
import { decodeChannelModel, modelDisplayName, type AiConfig } from '@/stores/use-config-store';
import { DEFAULT_NAMES } from "@/constants/default-names";

export type ChannelModelOption = {
    value: string;
    label: string;
    title: string;
    modelName: string;
    channelName: string;
    searchLabel: string;
    /** 用于展示 Logo 和最近调用状态。 */
    channelId?: string;
    upstreamModel?: string;
    icon?: string;
};

export type ChannelModelOptionGroup = { key: string; label: string; icon?: string; channelId?: string; options: ChannelModelOption[] };

export function modelChannelLabel(config: AiConfig, value: string): string {
    if (!value) return '';
    const decoded = decodeChannelModel(value);
    const channel = config.channels.find(item => item.id === decoded?.channelId);
    return channel ? `${modelDisplayName(config, value)} · ${channel.name.trim() || DEFAULT_NAMES.channel}` : '';
}

export function channelModelOptions(config: AiConfig, values: string[]): ChannelModelOptionGroup[] {
    const groups = new Map<string, ChannelModelOptionGroup>();
    const channels = new Map(config.channels.map(channel => [channel.id, channel]));
    for (const channel of config.channels) {
        if (channel.enabled !== false) groups.set(channel.id, { key: channel.id, channelId: channel.id, label: channel.name.trim() || DEFAULT_NAMES.channel, options: [] });
    }
    for (const value of new Set(values)) {
        const decoded = decodeChannelModel(value);
        const group = decoded && groups.get(decoded.channelId);
        if (!decoded || !group) continue;
        const modelName = modelDisplayName(config, value);
        const label = `${modelName} · ${group.label}`;
        const icon = modelLogoIcon(config, value);
        group.icon ||= icon;
        // Platform model IDs are internal routing details; search their public names only.
        const channel = channels.get(decoded.channelId)!;
        group.options.push({ value, label, title: label, modelName, channelName: group.label,
            searchLabel: `${modelName} ${group.label} ${channel.scope === 'system' ? '' : decoded.model}`,
            channelId: decoded.channelId, upstreamModel: decoded.model, icon });
    }
    return [...groups.values()].filter(group => group.options.length);
}

export function assistantPickerOptions(config: AiConfig, selected = resolveAssistantModel(config)): ChannelModelOptionGroup[] {
    const groups = channelModelOptions(config, assistantModelOptions(config));
    if (selected && !config.assistantModel) {
        // 跟随默认文本模型时仍选中真实的渠道和模型，只有回显需要标注来源。
        const current = groups.flatMap(group => group.options).find(option => option.value === selected);
        if (current) current.title = `默认 · ${current.label}`;
    }
    return groups;
}
