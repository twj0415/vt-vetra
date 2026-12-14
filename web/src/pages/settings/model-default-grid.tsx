import { AudioLines, Bot, Film, Image, MessageSquareText } from "lucide-react";
import { Button } from "antd";
import { ChannelModelSelect } from "@/components/channel-model-select";
import { useEffect, useRef } from "react";

import { assistantModelOptions, resolveAssistantModel } from "@/lib/assistant-model";
import { groupModelsByDisplayName } from "@/lib/model-selection";
import { assistantPickerOptions, channelModelOptions } from "@/lib/model-picker-options";
import {
    filterModelsByCapability,
    type AiConfig,
    type ModelCapability,
} from "@/stores/use-config-store";
import { workspaceCapabilities } from "@/services/workspace-mode";

import { recordModelPickerChange, recordModelPickerOpenChange, recordModelPickerPress, watchModelPickerBlockers, type ModelPickerSnapshot } from "./model-settings-diagnostics";

export type DefaultModelKey = "imageModel" | "videoModel" | "textModel" | "audioModel" | "assistantModel";

type CapabilityRow = {
    kind: "capability";
    id: string;
    capability: ModelCapability;
    modelKey: DefaultModelKey;
    title: string;
    icon: typeof Image;
};

type AssistantRow = {
    kind: "assistant";
    id: string;
    modelKey: DefaultModelKey;
    title: string;
    icon: typeof Image;
};

const rows: Array<CapabilityRow | AssistantRow> = [
    { kind: "capability", id: "image", capability: "image", modelKey: "imageModel", title: "默认生图模型", icon: Image },
    { kind: "capability", id: "video", capability: "video", modelKey: "videoModel", title: "默认视频模型", icon: Film },
    { kind: "capability", id: "text", capability: "text", modelKey: "textModel", title: "默认文本模型", icon: MessageSquareText },
    { kind: "assistant", id: "assistant", modelKey: "assistantModel", title: "助手模型", icon: Bot },
    { kind: "capability", id: "audio", capability: "audio", modelKey: "audioModel", title: "默认音频模型", icon: AudioLines },
];

export function ModelDefaultGrid({ config, onChange, onOpenChannels, modelKeys }: { config: AiConfig; onChange: (key: DefaultModelKey, model: string) => void; onOpenChannels?: () => void; modelKeys?: DefaultModelKey[] }) {
    const localMode = workspaceCapabilities().local;
    const rootRef = useRef<HTMLDivElement>(null);
    useEffect(() => (rootRef.current ? watchModelPickerBlockers(rootRef.current) : undefined), []);
    const buildStartedAt = performance.now();
    const assistantModel = resolveAssistantModel(config);
    const assistantOptions = assistantModelOptions(config);
    return (
        <div ref={rootRef} className="model-default-settings">
            {(modelKeys ? modelKeys.flatMap(key => rows.filter(row => row.modelKey === key)) : rows).map((row) => {
                const isAssistant = row.kind === "assistant";
                const models = isAssistant ? assistantOptions : filterModelsByCapability(config.models, row.capability, config.channels);
                const selected = isAssistant ? assistantModel : config[row.modelKey];
                const groups = !isAssistant && row.capability === "video"
                    ? groupModelsByDisplayName(config, models)
                    : models.map((model) => ({ key: model, models: [model] }));
                const options = isAssistant ? assistantPickerOptions(config, selected) : channelModelOptions(config, groups.map(group => group.models.includes(selected) ? selected : group.models[0]));
                const leaves = options.flatMap(group => group.options);
                const unavailable = isAssistant ? Boolean(config.assistantModel && !selected) : Boolean(selected && !leaves.some(option => option.value === selected));
                const value = !unavailable && selected ? selected : undefined;
                const Icon = row.icon;
                const snapshot: ModelPickerSnapshot = { pickerId: row.id, title: row.title, optionCount: leaves.length, hasValue: value !== undefined && value !== "", unavailable, disabled: !models.length, buildMs: performance.now() - buildStartedAt };
                return (
                    <section key={row.id} className="model-default-setting-row" aria-labelledby={`default-${row.id}-title`}>
                        <div className="model-default-setting-label">
                            <Icon className="size-4 shrink-0 text-foreground/50" />
                            <h3 id={`default-${row.id}-title`}>{row.title}</h3>
                        </div>
                        <div className="model-default-setting-control" onPointerDownCapture={(event) => {
                            if (event.target instanceof Element && event.target.closest(".model-default-select")) recordModelPickerPress(snapshot, { x: event.clientX, y: event.clientY });
                        }}>
                            <ChannelModelSelect
                                aria-label={row.title}
                                className="model-default-select"
                                data-model-picker-id={row.id}
                                value={value}
                                groups={options}
                                placeholder={unavailable ? "已选模型不可用，请重新选择" : models.length ? "请选择模型" : "暂无可用模型"}
                                disabled={!models.length}
                                popupClassName={`model-default-select-popup model-default-select-popup-${row.id}`}
                                onOpenChange={(open) => recordModelPickerOpenChange(snapshot, open)}
                                onChange={(model) => {
                                    recordModelPickerChange(snapshot);
                                    onChange(row.modelKey, model);
                                }}
                            />
                            {!models.length && localMode && onOpenChannels ? <Button type="link" size="small" onClick={onOpenChannels}>添加模型渠道</Button> : null}
                        </div>
                    </section>
                );
            })}
        </div>
    );
}
