import { useEffect, useRef, useState } from "react";
import { Alert, App, Button, Checkbox, Form, Input, Segmented, Select, Spin } from "antd";
import { Check, ChevronDown, KeyRound, Search, Settings2, ShieldCheck } from "lucide-react";
import { AppDialog, appConfirm } from "@/components/ui/product/app-modal";
import { ModelLogo } from "@/components/model-logo";
import { ChannelHeadersEditor, validateChannelHeaders } from "@/components/channel-headers-editor";
import { fetchChannelModels, type ChannelModelFetchResult } from "@/services/api/image-models";
import { fetchPluginProviderCatalog } from "@/services/api/plugin-catalog";
import { refreshModelCapabilities, type ChannelModelCatalogItem } from "@/lib/channel-model-catalog";
import { MODEL_SERVICE_PRESETS, serviceConnectionError, serviceModelProfile, servicePresetFor, type ModelServicePresetId, type SelectableModelServicePresetId } from "@/lib/model-service-presets";
import type { ModelProtocolDefinition } from "@/lib/model-protocols";
import { seedancePortraitLabel } from "@/lib/seedance-portrait";
import { createModelChannel, type ModelCapability, type ModelChannel } from "@/stores/use-config-store";
import { ChannelModelSettings } from "./channel-model-settings";
import { currentModelConnectionReceipt, useModelConnectionTests } from "@/stores/use-model-connection-tests";
import "./model-service-editor.css";
import { getTransportFailureKind } from "@/services/api/request";
import { getErrorMessage } from "@/lib/errors";
import { MEDIA_KIND_LABELS } from "@/constants/labels";
import { Tooltip } from "@/components/ui/base/tooltip/tooltip";
import { SettingsHelp } from "./settings-help";

export function ModelServiceEditor({ initial, initialTab = "connection", onClose, onSave }: { initial?: ModelChannel; initialTab?: "connection" | "models"; onClose: () => void; onSave: (channel: ModelChannel) => Promise<void> }) {
    const { message, modal } = App.useApp();
    const [draft, setDraft] = useState<ModelChannel>(() => initial ? structuredClone(initial) : { ...createModelChannel(), name: "", baseUrl: "" });
    const [presetId, setPresetId] = useState<ModelServicePresetId>(() => initial ? servicePresetFor(initial) : "compatible");
    const [tab, setTab] = useState(initialTab);
    const [advanced, setAdvanced] = useState(false);
    const [catalog, setCatalog] = useState<ChannelModelCatalogItem[]>(() => [...new Set([...(initial?.models || []), ...(initial?.modelProfiles || []).map((profile) => profile.model)])].map((id) => ({ id })));
    const [catalogRead, setCatalogRead] = useState(false);
    const [protocols, setProtocols] = useState<ModelProtocolDefinition[]>([]);
    const [protocolLoading, setProtocolLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [saving, setSaving] = useState(false);
    const catalogRequest = useRef<AbortController | null>(null);
    const [error, setError] = useState("");
    const [query, setQuery] = useState("");
    const [filter, setFilter] = useState("all");
    const [manualName, setManualName] = useState("");
    const [manualCapability, setManualCapability] = useState<ModelCapability>();
    const [editingCapabilities, setEditingCapabilities] = useState(false);
    const alive = useRef(true);
    const capabilitySettingsRef = useRef<HTMLDivElement | null>(null);
    const receipts = useModelConnectionTests((state) => state.receipts);

    useEffect(() => {
        alive.current = true;
        void fetchPluginProviderCatalog("user.custom-channel")
            .then((items) => { if (alive.current) setProtocols(items); })
            .catch(() => { if (alive.current) setError("无法读取模型能力，请关闭后重试"); })
            .finally(() => { if (alive.current) setProtocolLoading(false); });
        return () => { alive.current = false; catalogRequest.current?.abort(); };
    }, []);

    const patch = (value: Partial<ModelChannel>) => {
        setDraft((current) => ({ ...current, ...value }));
        setError("");
        if (value.baseUrl !== undefined || value.apiKey !== undefined || value.apiFormat !== undefined || value.headers !== undefined) setCatalogRead(false);
    };
    const applyPreset = (id: SelectableModelServicePresetId) => {
        const preset = MODEL_SERVICE_PRESETS.find((item) => item.id === id)!;
        setPresetId(id);
        setDraft({ ...createModelChannel({ id: draft.id, apiFormat: preset.apiFormat }), name: id === "compatible" ? "" : preset.name, baseUrl: preset.baseUrl });
        setCatalog([]);
        setCatalogRead(false);
        setAdvanced(false);
        setError("");
    };
    const choosePreset = (id: SelectableModelServicePresetId) => {
        if (id === presetId) return;
        const currentPreset = MODEL_SERVICE_PRESETS.find((item) => item.id === presetId)!;
        const hasEnteredConfiguration = Boolean(
            draft.name !== (presetId === "compatible" ? "" : currentPreset.name)
            || draft.baseUrl !== currentPreset.baseUrl
            || draft.apiFormat !== currentPreset.apiFormat
            || draft.apiKey.trim()
            || draft.secretKey?.trim()
            || draft.referenceAssetOrigin?.trim()
            || draft.headers?.length
            || draft.models.length
            || draft.modelProfiles?.length,
        );
        if (hasEnteredConfiguration) {
            appConfirm(modal, {
                title: "切换服务商将清空当前配置",
                content: "连接信息、模型选择和模型协议设置都会重置。",
                okText: "切换服务商",
                cancelText: "继续编辑",
                onOk: () => applyPreset(id),
            });
            return;
        }
        applyPreset(id);
    };
    const validateConnection = () => {
        const problem = serviceConnectionError(draft, { protocols }) || validateChannelHeaders(draft.headers);
        if (problem) setError(problem);
        return !problem;
    };
    const applyCatalog = (result: ChannelModelFetchResult) => {
        const byId = new Map(catalog.map((item) => [item.id, item]));
        for (const item of result.catalog) byId.set(item.id, item);
        for (const id of result.models) if (!byId.has(id)) byId.set(id, { id });
        const next = [...byId.values()];
        setDraft((current) => ({ ...current, modelProfiles: next.map((item) => {
            const profile = serviceModelProfile(current, item, protocols);
            const definition = protocols.find(p => p.value === profile.protocol);
            return definition && result.catalog.includes(item) ? refreshModelCapabilities(profile, definition, item) : profile;
        }) }));
        setCatalog(next);
        setCatalogRead(true);
        if (result.models.length) void message.success(`已获取 ${result.models.length} 个模型，勾选你要使用的模型后保存。`);
        else void message.info("渠道未返回模型，可以手动添加模型 ID。");
    };
    const fetchModels = async () => {
        if (!validateConnection()) { setTab("connection"); return; }
        catalogRequest.current?.abort();
        const request = new AbortController();
        catalogRequest.current = request;
        setBusy(true);
        setError("");
        try {
            const result = await fetchChannelModels(draft, true, request.signal);
            if (alive.current && !request.signal.aborted) applyCatalog(result);
        } catch (failure) {
            if (alive.current && !request.signal.aborted) {
                const detail = getTransportFailureKind(failure) === "timeout" ? "请求超时，请检查地址和网络后重试" : getErrorMessage(failure, "请检查连接配置");
                setError(`获取模型列表失败：${detail}`);
            }
        } finally { if (alive.current) setBusy(false); }
    };
    const toggleModel = (id: string, enabled: boolean) => {
        const item = catalog.find((candidate) => candidate.id === id) || { id };
        const profile = serviceModelProfile(draft, item, protocols);
        setDraft((current) => ({ ...current, models: enabled ? [...new Set([...current.models, id])] : current.models.filter((model) => model !== id), modelProfiles: [...(current.modelProfiles || []).filter((p) => p.model !== id), profile] }));
        if (enabled && !profile.protocol) {
            void message.info("请在模型协议、能力与参数中，按服务商文档选择请求协议。");
            setEditingCapabilities(true);
        }
        setError("");
    };
    const addManual = () => {
        const id = manualName.trim();
        if (!id) return;
        if (draft.models.includes(id)) { setError("这个模型已在列表中"); return; }
        const item = catalog.find(entry => entry.id === id) || { id };
        const profile = serviceModelProfile(draft, item, protocols, manualCapability);
        if (!profile.protocol) {
            void message.info("请在模型协议、能力与参数中，为这个模型选择服务商要求的请求协议。");
            setEditingCapabilities(true);
        }
        setCatalog((current) => current.some((item) => item.id === id) ? current : [...current, { id, modelType: profile.capability }]);
        setDraft((current) => ({ ...current, models: [...current.models, id], modelProfiles: [...(current.modelProfiles || []).filter((p) => p.model !== id), profile] }));
        setManualName("");
        setManualCapability(undefined);
        setError("");
    };
    const save = async () => {
        if (busy || protocolLoading) return;
        if (!validateConnection()) { setTab("connection"); return; }
        if (!draft.models.length) { setError("请至少选择或添加一个模型"); setTab("models"); return; }
        const profiles = draft.models.map((id) => serviceModelProfile(draft, catalog.find((item) => item.id === id) || { id }, protocols));
        const missing = profiles.find((profile) => !profile.protocol);
        if (missing) { setError(`${missing.model} 还需要选择请求协议，请打开模型协议、能力与参数`); setTab("models"); setEditingCapabilities(true); return; }
        setBusy(true);
        setSaving(true);
        setError("");
        try {
            await onSave({ ...draft, name: draft.name.trim() || "我的模型渠道", baseUrl: draft.baseUrl.trim().replace(/\/+$/, ""), apiKey: draft.apiKey.trim(), modelProfiles: [...profiles, ...(draft.modelProfiles || []).filter((profile) => !draft.models.includes(profile.model))] });
            onClose();
        } catch (failure) { setError(getErrorMessage(failure, "保存失败，请重试")); }
        finally { if (alive.current) { setBusy(false); setSaving(false); } }
    };
    const visibleModels = catalog.filter((item) => {
        const profile = serviceModelProfile(draft, item, protocols);
        return `${item.id} ${seedancePortraitLabel(item.id) || item.displayName || ""}`.toLowerCase().includes(query.toLowerCase()) && (filter === "all" || profile.capability === filter);
    });

    const modelsNeedingProtocol = draft.models.filter((id) => !serviceModelProfile(draft, catalog.find((item) => item.id === id) || { id }, protocols).protocol);
    const openProtocolSettings = () => {
        setEditingCapabilities(true);
        requestAnimationFrame(() => capabilitySettingsRef.current?.scrollIntoView({ block: "nearest" }));
    };

    return <AppDialog
        open
        size="standard"
        busy={saving}
        maskClosable={false}
        title={initial ? `${initialTab === "models" ? "管理模型" : "编辑渠道"} · ${initial.name}` : "添加渠道"}
        onClose={() => { catalogRequest.current?.abort(); onClose(); }}
        className="model-service-modal"
        bodyClassName="!p-0"
        footer={<>
            <span className="app-dialog-footer-note">目录获取和生成测试可跳过，已选模型需配置请求协议</span>
            <Button disabled={saving} onClick={() => { catalogRequest.current?.abort(); onClose(); }}>取消</Button>
            <Button type="primary" loading={saving} disabled={busy || protocolLoading} icon={<Check size={15} />} onClick={() => void save()}>{initial ? "保存修改" : "保存渠道"}</Button>
        </>}
    >
        <div className="model-service-tabs"><Segmented block aria-label="渠道配置页签" value={tab} disabled={saving} onChange={setTab} options={[{ value: "connection", label: "连接配置" }, { value: "models", label: "模型管理" }]} /></div>
        <div className="model-service-body" aria-busy={busy} inert={busy}>
            {tab === "connection" ? <div className="model-service-connection">
                {!initial &&
                <aside className="model-service-providers" aria-label="选择服务商">
                    <p className="model-service-label">选择服务商</p>
                    {MODEL_SERVICE_PRESETS.map((preset) => <button key={preset.id} type="button" disabled={busy || Boolean(initial)} aria-pressed={presetId === preset.id} className="model-service-provider" onClick={() => choosePreset(preset.id)}>
                        <ModelLogo icon={preset.icon} size={24} />
                        <span><strong>{preset.name}</strong></span>
                        {presetId === preset.id && <Check size={15} />}
                    </button>)}
                    <div className="model-service-note"><ShieldCheck aria-hidden size={16} /><p>密钥保存在本机，生成费用由服务商结算。</p></div>
                </aside>}
                <Form layout="vertical" requiredMark={false} className="model-service-fields" disabled={busy} onFinish={() => void save()}>
                    <Form.Item label="渠道名称"><Input aria-label="渠道名称" placeholder="例如：我的创作账号" value={draft.name} onChange={(event) => patch({ name: event.target.value })} /></Form.Item>
                    <Form.Item label="API Key"><Input.Password prefix={<KeyRound size={15} />} aria-label="API Key" autoComplete="new-password" placeholder="无鉴权模型可留空" value={draft.apiKey} onChange={(event) => patch({ apiKey: event.target.value })} /></Form.Item>
                    <Form.Item label="API 地址"><Input aria-label="API 地址" inputMode="url" placeholder="https://api.example.com/v1" value={draft.baseUrl} onChange={(event) => patch({ baseUrl: event.target.value })} /></Form.Item>
                    <button type="button" className="model-service-advanced" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}><Settings2 size={15} />高级设置<ChevronDown size={14} /></button>
                    {advanced && <div className="model-service-advanced-fields">
                        <Form.Item label={<span className="settings-field-label">素材服务地址（可选）<SettingsHelp label="素材服务地址">公网素材域名使用 HTTPS。本机、局域网或 CGNAT 可填写 HTTP，并可带端口。留空时只接受与 API 同主机的素材。</SettingsHelp></span>}><Input aria-label="素材服务地址" inputMode="url" placeholder="https://assets.example.com" value={draft.referenceAssetOrigin || ""} onChange={(event) => patch({ referenceAssetOrigin: event.target.value })} /></Form.Item>
                        <Form.Item label="目录接口格式"><Select aria-label="目录接口格式" value={draft.apiFormat} options={[{ value: "openai", label: "OpenAI 兼容" }, { value: "gemini", label: "Gemini 原生" }]} onChange={(apiFormat) => patch({ apiFormat })} /></Form.Item>
                        <Form.Item label="Secret Key（按需填写）"><Input.Password aria-label="Secret Key" autoComplete="new-password" value={draft.secretKey} onChange={(event) => patch({ secretKey: event.target.value })} /></Form.Item>
                        <ChannelHeadersEditor value={draft.headers} onChange={(headers) => patch({ headers })} />
                    </div>}
                </Form>
            </div> : <div className="model-service-models">
                <div className="model-service-catalog-header"><div><h3>选择你要使用的模型</h3><p>{draft.name || "我的模型渠道"} · {catalogRead ? "列表已获取" : "支持手动添加模型"}</p></div><Button icon={<Search size={14} />} loading={busy} disabled={protocolLoading} onClick={() => void fetchModels()}>获取可用模型</Button></div>
                <Input aria-label="搜索模型" prefix={<Search size={16} />} placeholder="搜索模型名称" value={query} onChange={(event) => setQuery(event.target.value)} allowClear />
                <div className="model-service-filter"><Segmented value={filter} onChange={(value) => setFilter(String(value))} options={[{ label: "全部", value: "all" }, ...Object.entries(MEDIA_KIND_LABELS).map(([value, label]) => ({ value, label }))]} /><span>已选 {draft.models.length} 个</span></div>
                {modelsNeedingProtocol.length > 0 && <Alert
                    className="model-service-protocol-warning"
                    type="warning"
                    showIcon
                    title={`${modelsNeedingProtocol.length} 个已选模型需要配置请求协议后才能保存`}
                    description={`${modelsNeedingProtocol.join("、")} 尚未配置服务商要求的协议。`}
                    action={<Button size="small" onClick={openProtocolSettings}>展开协议设置</Button>}
                />}
                <div className="model-service-catalog">
                    {protocolLoading ? <Spin /> : visibleModels.length ? visibleModels.map((item) => {
                        const profile = serviceModelProfile(draft, item, protocols);
                        const receipt = currentModelConnectionReceipt(receipts, draft, item.id);
                        const displayName = seedancePortraitLabel(item.id) || item.displayName || item.id;
                        return <label key={item.id} className="model-service-model"><Checkbox disabled={busy} checked={draft.models.includes(item.id)} onChange={(event) => toggleModel(item.id, event.target.checked)} /><span><strong>{displayName}</strong>{displayName !== item.id && <small>{item.id}</small>}</span><span className="model-service-kind">{MEDIA_KIND_LABELS[profile.capability]}</span><Tooltip title={receipt?.detail}><small tabIndex={receipt ? 0 : undefined}>{receipt ? receipt.success ? "测试通过" : "测试失败" : "未测试"}</small></Tooltip></label>;
                    }) : <div className="model-service-empty"><Search size={23} /><strong>{query ? "没有找到匹配的模型" : "添加你的第一个模型"}</strong><p>{query ? "换个关键词，或在下方手动添加。" : "获取渠道的模型列表，或填写准确的模型 ID。"}</p></div>}
                </div>
                <div className="model-service-manual"><Input aria-label="模型 ID" placeholder="手动输入模型 ID" value={manualName} disabled={busy} onChange={(event) => setManualName(event.target.value)} onPressEnter={addManual} /><Select aria-label="模型类型" placeholder="自动识别" allowClear value={manualCapability} disabled={busy} onChange={setManualCapability} options={Object.entries(MEDIA_KIND_LABELS).map(([value, label]) => ({ value, label }))} /><Button disabled={busy || protocolLoading || !manualName.trim()} onClick={addManual}>添加</Button></div>
                {draft.models.length > 0 && <div ref={capabilitySettingsRef} className="model-service-capability-settings"><button type="button" className="model-service-advanced" aria-expanded={editingCapabilities} onClick={() => setEditingCapabilities(!editingCapabilities)}><Settings2 size={15} />模型协议、能力与参数<ChevronDown size={14} /></button>{editingCapabilities && <ChannelModelSettings draft channel={draft} catalog={catalog} onChange={(modelProfiles) => setDraft((current) => ({ ...current, modelProfiles }))} />}</div>}
            </div>}
            {error && <div className="model-service-feedback"><Alert type="error" showIcon title={error} /></div>}
        </div>
    </AppDialog>;
}
