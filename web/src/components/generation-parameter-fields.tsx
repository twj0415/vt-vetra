import { type ReactNode } from "react";
import { Input, InputNumber, Select } from "antd";
import { ChevronDown } from "lucide-react";
import { Switch } from "@/components/ui/base/switch";
import { modelCapabilityConfigFor, type GenerationParameter } from "@/lib/model-capabilities";
import { generationParameters, parameterVisible } from "@/lib/generation-parameters";
import type { AiConfig } from "@/stores/use-config-store";
import "./generation-settings.css";

type Parameters = Record<string, GenerationParameter>;
const order = ["mode", "source_task_id", "generate_tail_frame", "output_format"];

export function AdvancedGenerationSettings({ children, expanded = false }: { children: ReactNode; expanded?: boolean }) {
    return <details className="generation-more" data-canvas-no-zoom open={expanded} onToggle={event => {
        if (!event.currentTarget.open) return;
        const container = event.currentTarget.closest(".canvas-media-settings, .creation-parameter-body");
        if (container && container.scrollHeight > container.clientHeight) {
            container.scrollTop += event.currentTarget.getBoundingClientRect().top - container.getBoundingClientRect().top;
        }
    }}>
        <summary>高级设置<ChevronDown size={15} aria-hidden /></summary>
        <div className="generation-more-body">{children}</div>
    </details>;
}

export function GenerationParameterFields({ parameters, onEdit, config, onChange, collapsed }: {
    parameters?: Parameters;
    onEdit?: (parameters: Parameters) => void;
    config?: AiConfig;
    onChange?: (value: string) => void;
    collapsed?: boolean;
}) {
    const current = config && generationParameters(config);
    const fields = parameters || current?.fields || {};
    const entries = Object.entries(fields).filter(([, field]) => onEdit || parameterVisible(field, current?.values || {}));
    if (!entries.length) return null;
    entries.sort(([a], [b]) => order.indexOf(a) - order.indexOf(b));
    const content = <div className="generation-fields" data-canvas-no-zoom>
        {entries.map(([name, field]) => {
            const edit = (patch: Partial<GenerationParameter>) => onEdit?.({ ...fields, [name]: { ...field, ...patch } });
            const value = current?.values[name] ?? field.default;
            const set = (next?: string | number | boolean) => {
                if (onEdit) edit({ default: next });
                else if (current) onChange?.(JSON.stringify({ scope: current.scope, values: { ...current.selected, [name]: next } }));
            };
            const choices = Object.entries(field.choices || {}).filter(([choice]) => {
                if (current?.protocol !== "metaso-video" || name !== "mode" || choice === "generation") return true;
                if (choice === "regeneration" && fields.source_task_id?.enabled === false) return false;
                return Boolean(config && modelCapabilityConfigFor(config, config.model).video?.resolutions.includes("2K"));
            });
            if (!onEdit && field.type === "select" && choices.length === 1 && choices[0][0] === value) return null;
            const disabled = field.enabled === false;
            return <section key={name} className="generation-group">
                <div className="generation-heading">{field.label}
                    {onEdit && <Switch size="sm" aria-label={`启用${field.label}`} checked={!disabled} onChange={enabled => edit({ enabled })} />}
                </div>
                {field.type === "boolean" && <div className="generation-choices" role="group" aria-label={field.label}>
                    <button type="button" disabled={disabled} aria-pressed={value === true} onClick={() => set(true)}>开启</button>
                    <button type="button" disabled={disabled} aria-pressed={value === false} onClick={() => set(false)}>关闭</button>
                </div>}
                {field.type === "select" && (choices.length <= 3 ? <div className="generation-choices" role="group" aria-label={field.label} style={{ gridTemplateColumns: `repeat(${Math.max(1, choices.length)}, minmax(0, 1fr))` }}>
                    {choices.map(([key, label]) => <button type="button" key={key} aria-pressed={value === key} disabled={disabled} onClick={() => set(key)}>{label}</button>)}
                </div> : <Select aria-label={field.label} className="generation-field-input" disabled={disabled} getPopupContainer={node => node.parentElement!} value={value} options={choices.map(([key, label]) => ({ value: key, label }))} onChange={set} />)}
                {field.type === "integer" && <InputNumber className="generation-field-input" aria-label={field.label} placeholder="自动" disabled={disabled} min={field.min} max={field.max} precision={0} value={typeof value === "number" ? value : null} onChange={next => set(next ?? undefined)} />}
                {field.type === "string" && !onEdit && <Input className="generation-field-input" aria-label={field.label}
                    value={String(current?.selected[name] ?? value ?? "")} onChange={event => set(event.target.value)} />}
            </section>;
        })}
    </div>;
    return collapsed ? <AdvancedGenerationSettings>{content}</AdvancedGenerationSettings> : content;
}
