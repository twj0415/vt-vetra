import { App } from "antd";
import { creativeCopy } from "@/constants/creative-copy";
import { ChannelModelSelect } from "@/components/channel-model-select";
import { assistantModelOptions, resolveAssistantModel } from "@/lib/assistant-model";
import { assistantPickerOptions } from "@/lib/model-picker-options";
import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";

export function AssistantModelPicker({ busy, disabled = false, popupClassName }: { busy: boolean; disabled?: boolean; popupClassName?: string }) {
    const { message } = App.useApp();
    const config = useEffectiveConfig();
    const selected = resolveAssistantModel(config);
    const options = assistantPickerOptions(config, selected);
    return (
        <ChannelModelSelect
            className="canvas-assistant-model"
            aria-label={`${creativeCopy.assistantName}模型`}
            size="small"
            variant="borderless"
            value={selected || undefined}
            placeholder={config.assistantModel && !selected ? "已选模型不可用，请重新选择" : options.length ? "请选择模型" : "暂无可用模型"}
            groups={options}
            popupClassName={popupClassName}
            disabled={disabled || options.length === 0}
            placement="topLeft"
            onChange={(value) => {
                if (disabled) return;
                if (busy) {
                    if (value !== selected) message.warning("助手正在执行任务，请等待本轮结束后再切换模型。");
                    return;
                }
                if (assistantModelOptions(useConfigStore.getState().config).includes(value)) {
                    useConfigStore.getState().updateConfig("assistantModel", value);
                }
            }}
        />
    );
}
