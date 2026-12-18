import { Button, Dropdown, Popover, Tooltip } from "antd";
import { ArrowUp, ChevronRight, Square, X, Paperclip, LibraryBig, FolderOpen, Eye, PanelsTopLeft, ShieldCheck, Check, Images, MonitorUp } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Ref } from "react";

import { creativeCopy } from "@/constants/creative-copy";
import { CanvasResourceMentionTextarea, type ReferenceInputHandle } from "@/components/canvas/canvas-resource-mention-textarea";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { DEFAULT_PERMISSION_MODE, PERMISSION_MODE_COPY, PERMISSION_MODES, type AssistantPermissionMode } from "@/constants/assistant";
import { AssistantModelPicker } from "./assistant-model-picker";
import { ASSISTANT_EDITOR_CLASS_NAME, AssistantComposerFooter, AssistantComposerInput, AssistantComposerSurface } from "./assistant-composer-surface";
import { AssistantPromptHints } from "./assistant-prompt-hints";
import { AssistantContextUsageIndicator } from "./assistant-context-usage";
import { AssistantStatusBanner, type AssistantNotice } from "./assistant-status-banner";
import type { AssistantContextUsage } from "@/services/api/agent-assistant";
import "./assistant-composer.css";

const LINE_HEIGHT = 21;
const COMPOSER_TOOLTIP = { root: "assistant-composer-tooltip" };
const MIN_LINES = 3;
const MAX_LINES = 8;

type Props = {
    contextUsage?: AssistantContextUsage | null;
    showContextUsage?: boolean;
    value: string;
    onChange: (value: string) => void;
    onSend: () => void;
    onStop: () => void;
    streaming: boolean;
    sendBusy?: boolean;
    sendDisabled?: boolean;
    showSendTooltip?: boolean;
    stopBusy?: boolean;
    stopDisabled?: boolean;
    stopLabel?: string;
    stopDescription?: string;
    primaryAction?: React.ReactNode;
    singleAction?: boolean;
    disabled: boolean;
    disabledReason?: string;
    references: CanvasResourceReference[];
    onSelectReference?: (reference: CanvasResourceReference) => CanvasResourceReference | undefined;
    slashReferences?: CanvasResourceReference[];
    onSelectSlashReference?: (reference: CanvasResourceReference) => CanvasResourceReference | boolean | void;
    onSlashMenuOpen?: () => void;
    slashLoading?: boolean;
    slashLoadError?: string;
    referenceSectionLabel?: string;
    mentionSearchPlaceholder?: string;
    mentionEmptyText?: string;
    mentionFooter?: React.ReactNode;
    mentionMenuLayout?: "caret" | "composer";
    mentionMenuClassName?: string;
    mentionSourceFilters?: boolean;
    mentionExcludeKinds?: CanvasResourceReference["kind"][];
    mentionQuickActions?: boolean;
    skillsLabel?: string;
    selectedCount?: number;
    selectionAttached?: boolean;
    onDetachSelection?: () => void;
    modelBusy?: boolean;
    canSupplement?: boolean;
    supplementBusy?: boolean;
    hasAttachments?: boolean;
    inputBusy?: boolean;
    onFiles?: (files: File[]) => void;
    onOpenSkills?: () => void;
    skillsContent?: React.ReactNode;
    skillsOpen?: boolean;
    onSkillsOpenChange?: (open: boolean) => void;
    referenceInputRef?: Ref<ReferenceInputHandle>;
    onOpenReferences?: () => void;
    onOpenCanvasMaterials?: () => void;
    inputContent?: React.ReactNode;
    inputOverlayContent?: React.ReactNode;
    headerContent?: React.ReactNode;
    notice?: AssistantNotice | null;
    feedback?: AssistantNotice | null;
    parameterContent?: React.ReactNode;
    actionLabel?: string;
    placeholder?: string;
    placeholderSuggestions?: readonly string[];
    fileAccept?: string;
    fileUploadDisabled?: boolean;
    includeAssetLibrary?: boolean;
    modelContent?: React.ReactNode | ((tools: React.ReactNode) => React.ReactNode);
    layout?: "sidebar" | "chat";
    referenceLabel?: string;
    combineMaterialSources?: boolean;
    /** 合并素材入口旁显示的文字（如"参考"）；不传时只显示图标。 */
    materialLabel?: string;
    /** 技能入口旁显示的文字（如"技能"）；不传时只显示图标。 */
    skillsText?: string;
    permissionMode?: AssistantPermissionMode;
    permissionLocked?: boolean;
    onPermissionChange?: (mode: AssistantPermissionMode) => void;
};

export function AssistantComposer({
    contextUsage,
    showContextUsage = true,
    value,
    onChange,
    onSend,
    onStop,
    streaming,
    sendBusy,
    sendDisabled,
    showSendTooltip = true,
    stopBusy,
    stopDisabled,
    stopLabel = "停止回复",
    stopDescription,
    primaryAction,
    singleAction = false,
    disabled,
    disabledReason,
    references,
    onSelectReference,
    slashReferences,
    onSelectSlashReference,
    onSlashMenuOpen,
    slashLoading,
    slashLoadError,
    referenceSectionLabel,
    mentionSearchPlaceholder,
    mentionEmptyText,
    mentionFooter,
    mentionMenuLayout,
    mentionMenuClassName,
    mentionSourceFilters = false,
    mentionExcludeKinds,
    mentionQuickActions = false,
    skillsLabel = "选择技能",
    selectedCount = 0,
    selectionAttached,
    onDetachSelection,
    modelBusy,
    canSupplement,
    supplementBusy,
    hasAttachments,
    inputBusy,
    onFiles,
    onOpenSkills,
    skillsContent,
    skillsOpen,
    onSkillsOpenChange,
    referenceInputRef,
    onOpenReferences,
    onOpenCanvasMaterials,
    inputContent,
    inputOverlayContent,
    headerContent,
    notice,
    feedback,
    parameterContent,
    actionLabel,
    placeholder,
    placeholderSuggestions,
    fileAccept = "image/*,video/*,audio/*",
    fileUploadDisabled = false,
    includeAssetLibrary = true,
    modelContent,
    layout = "sidebar",
    referenceLabel = "画布素材",
    combineMaterialSources = false,
    materialLabel,
    skillsText,
    permissionMode = DEFAULT_PERMISSION_MODE,
    permissionLocked,
    onPermissionChange,
}: Props) {
    const [contentHeight, setContentHeight] = useState(LINE_HEIGHT);
    const fileInput = useRef<HTMLInputElement>(null);
    const skillsButton = useRef<HTMLButtonElement>(null);
    const dragDepth = useRef(0);
    const [dragging, setDragging] = useState(false);
    const inputPlaceholder = placeholder || (streaming ? canSupplement ? "补充这次创作的要求" : "可先输入下一条消息，等待回复结束后发送" : creativeCopy.composerPlaceholder);
    const promptHints = useMemo(() => [...new Set([inputPlaceholder, ...(placeholderSuggestions || [])].filter(text => text.trim()))], [inputPlaceholder, placeholderSuggestions]);
    const clearDrag = () => { dragDepth.current = 0; setDragging(false); };
    useEffect(() => { if (disabled || !onFiles) clearDrag(); }, [disabled, Boolean(onFiles)]);
    const maxLines = inputOverlayContent ? 4 : MAX_LINES;
    const height = Math.min(maxLines * LINE_HEIGHT, Math.max((layout === "chat" ? 2 : MIN_LINES) * LINE_HEIGHT, contentHeight));
    const canSend = !primaryAction && !disabled && !sendDisabled && !sendBusy && (!streaming || canSupplement) && !supplementBusy && !inputBusy && (Boolean(value.trim()) || Boolean(hasAttachments));
    const supplementAction = singleAction && streaming && canSupplement && (Boolean(value.trim()) || Boolean(hasAttachments));
    const sendLabel = sendBusy ? "正在提交" : supplementAction ? "补充" : actionLabel || "发送";
    const combinedSources = combineMaterialSources && onFiles && (onOpenReferences || onOpenCanvasMaterials);
    const permissionIcons: Record<AssistantPermissionMode, React.ReactNode> = { "read-only": <Eye size={16} aria-hidden />, canvas: <PanelsTopLeft size={16} aria-hidden />, "full-access": <ShieldCheck size={16} aria-hidden /> };
    const permissionOptions = PERMISSION_MODES.map((value) => ({ value, ...PERMISSION_MODE_COPY[value], icon: permissionIcons[value] }));
    const activePermission = permissionOptions.find(item => item.value === permissionMode) || permissionOptions[PERMISSION_MODES.indexOf(DEFAULT_PERMISSION_MODE)];
    const materialMenu = (close?: () => void) => ({ items: [
        ...(onFiles ? [{ key: "computer", label: "从电脑选择文件", disabled: Boolean(inputBusy) || fileUploadDisabled, icon: <MonitorUp size={16} aria-hidden /> }] : []),
        ...(onOpenCanvasMaterials ? [{ key: "canvas", label: "从当前画布添加素材", icon: <Images size={16} aria-hidden /> }] : []),
        ...(onOpenReferences ? [{ key: "library", label: "从资产库添加素材", icon: <FolderOpen size={16} aria-hidden /> }] : []),
    ], onClick: ({ key }: { key: string }) => { close?.(); if (key === "computer") fileInput.current?.click(); else if (key === "canvas") onOpenCanvasMaterials?.(); else if (key === "library") onOpenReferences?.(); } });
    const tools = <div className="canvas-assistant-composer-tools">
        {combinedSources ? <Dropdown trigger={["click"]} placement="topLeft" classNames={{ root: `assistant-material-menu${layout === "chat" ? " assistant-material-menu-chat" : ""}` }} menu={materialMenu()}><Tooltip classNames={COMPOSER_TOOLTIP} title="添加素材"><Button type="text" size="small" className={materialLabel ? "canvas-assistant-material-labeled" : undefined} aria-label="添加素材" disabled={disabled} icon={<Paperclip size={16} aria-hidden />}>{materialLabel}</Button></Tooltip></Dropdown> : <>
            {onFiles ? <Tooltip classNames={COMPOSER_TOOLTIP} title="添加参考素材"><Button type="text" size="small" aria-label="添加参考素材" disabled={disabled || inputBusy || fileUploadDisabled} icon={<Paperclip size={16} />} onClick={() => fileInput.current?.click()} /></Tooltip> : null}
            {onOpenReferences ? <Tooltip classNames={COMPOSER_TOOLTIP} title={referenceLabel}><Button type="text" size="small" aria-label={referenceLabel} disabled={disabled} icon={layout === "chat" ? <FolderOpen size={16} /> : undefined} onClick={onOpenReferences}>{layout === "chat" ? null : referenceLabel}</Button></Tooltip> : null}
        </>}
        {skillsContent ? <Popover trigger="click" placement="topLeft" align={{ overflow: { adjustX: true, adjustY: true, shiftX: true } }} arrow={false} open={skillsOpen} onOpenChange={onSkillsOpenChange} destroyOnHidden classNames={{ root: "assistant-skill-popover" }} content={<div onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onSkillsOpenChange?.(false); skillsButton.current?.focus(); } }}>{skillsContent}</div>}>
            <Button ref={skillsButton} type="text" size="small" className={skillsText ? "canvas-assistant-material-labeled" : undefined} aria-label="选择技能" aria-haspopup="dialog" aria-expanded={Boolean(skillsOpen)} disabled={disabled} icon={<LibraryBig size={16} aria-hidden />}>{skillsText}</Button>
        </Popover> : onOpenSkills ? <Tooltip classNames={COMPOSER_TOOLTIP} title={skillsLabel}><Button ref={skillsButton} type="text" size="small" className={skillsText ? "canvas-assistant-material-labeled" : undefined} aria-label={skillsLabel} disabled={disabled} icon={<LibraryBig size={16} aria-hidden />} onClick={onOpenSkills}>{skillsText}</Button></Tooltip> : null}
    </div>;

    return (<>
        <AssistantStatusBanner notice={notice} feedback={feedback} />
        {headerContent}
        <AssistantComposerSurface layout={layout} dragging={dragging}
            onDragEnter={event => { if (onFiles && !disabled && event.dataTransfer.types.includes("Files")) { event.preventDefault(); event.stopPropagation(); dragDepth.current += 1; setDragging(true); } }}
            onDragOver={event => { if (onFiles && !disabled && event.dataTransfer.types.includes("Files")) { event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = "copy"; } }}
            onDragLeave={event => { if (dragDepth.current > 0) { event.stopPropagation(); dragDepth.current -= 1; if (!dragDepth.current) setDragging(false); } }}
            onDragEnd={clearDrag}
            onDrop={event => { clearDrag(); if (onFiles && !disabled && event.dataTransfer.files.length) { event.preventDefault(); event.stopPropagation(); onFiles([...event.dataTransfer.files]); } }}
            onPasteCapture={event => { const files = [...event.clipboardData.files]; if (onFiles && !disabled && files.length) { event.preventDefault(); event.stopPropagation(); onFiles(files); const text = event.clipboardData.getData("text/plain"); if (text) onChange(value + text); } }}>
            <input ref={fileInput} type="file" accept={fileAccept} disabled={disabled || fileUploadDisabled} multiple hidden aria-label="添加参考素材文件" onChange={event => { onFiles?.([...event.target.files || []]); event.target.value = ""; }} />
            {dragging ? <span className="canvas-assistant-drop-feedback" role="status"><Paperclip size={18} aria-hidden />松开以添加参考素材</span> : null}
            {!streaming && selectionAttached && selectedCount > 0 ? <div className="canvas-assistant-chips">
                    <span className="canvas-assistant-chip">
                        已选 {selectedCount} 个节点
                        <button type="button" aria-label="这条消息不带已选节点" onClick={onDetachSelection}>
                            <X className="size-3" />
                        </button>
                    </span>
            </div> : null}

            {inputContent}

            <AssistantComposerInput height={height} overlay={inputOverlayContent}>
                <CanvasResourceMentionTextarea
                    value={value}
                    referenceInputRef={referenceInputRef}
                    references={references}
                    onSelectReference={onSelectReference}
                    slashReferences={slashReferences}
                    onSelectSlashReference={onSelectSlashReference}
                    onSlashMenuOpen={onSlashMenuOpen}
                    slashLoading={slashLoading}
                    slashLoadError={slashLoadError}
                    referenceSectionLabel={referenceSectionLabel}
                    mentionSearchPlaceholder={mentionSearchPlaceholder}
                    mentionEmptyText={mentionEmptyText}
                    mentionFooter={mentionFooter}
                    mentionMenuLayout={mentionMenuLayout}
                    mentionMenuClassName={mentionMenuClassName}
                    mentionSourceFilters={mentionSourceFilters}
                    mentionExcludeKinds={mentionExcludeKinds}
                    mentionActions={mentionQuickActions && combinedSources ? close => <div className="creation-mention-actions"><Dropdown trigger={["click"]} placement="bottomLeft" classNames={{ root: "assistant-material-menu" }} styles={{ root: { zIndex: "calc(var(--z-dialog-popover) + 1)" } }} menu={materialMenu(close)}><Button type="text" aria-label="添加素材" disabled={disabled} icon={<Paperclip size={16} aria-hidden />}>添加素材<ChevronRight size={14} aria-hidden /></Button></Dropdown></div> : undefined}
                    onChange={onChange}
                    onSubmit={() => { if (canSend) onSend(); }}
                    includeAssetLibrary={includeAssetLibrary}
                    containerClassName="canvas-assistant-input-editor h-full min-h-0"
                    className={ASSISTANT_EDITOR_CLASS_NAME}
                    onContentSizeChange={setContentHeight}
                    disabled={disabled}
                    placeholder={inputPlaceholder}
                    placeholderContent={placeholderSuggestions?.length ? <AssistantPromptHints key={JSON.stringify(promptHints)} hints={promptHints} /> : undefined}
                    aria-label={`给${creativeCopy.assistantName}的消息`}
                    style={{ color: "var(--foreground)" }}
                />
            </AssistantComposerInput>

            {disabled && disabledReason ? <span className="canvas-assistant-meta">{disabledReason}</span> : null}

            {parameterContent}
            {layout !== "chat" ? tools : null}
            <AssistantComposerFooter settings={<>
                {typeof modelContent === "function" ? modelContent(tools) : <>
                    {layout === "chat" ? tools : null}
                    {modelContent ?? <AssistantModelPicker disabled={disabled} busy={Boolean(modelBusy)} />}
                </>}
                {showContextUsage ? <AssistantContextUsageIndicator usage={contextUsage} busy={streaming} /> : null}
                {onPermissionChange ? <Tooltip classNames={COMPOSER_TOOLTIP} title={`${activePermission.label} · ${permissionLocked ? "本轮权限已固定，结束后可更改" : activePermission.description}`}>
                    <Dropdown trigger={["click"]} placement="topRight" menu={{ items: permissionOptions.map(item => ({ key: item.value, label: <span className="canvas-assistant-permission-option">{item.label}<span>{item.value === permissionMode ? <Check size={14} aria-label="当前" /> : item.description}</span></span>, icon: item.icon })), onClick: ({ key }) => onPermissionChange(key as AssistantPermissionMode) }}>
                        <Button className="canvas-assistant-permission-trigger" type="text" size="small" aria-label={`${creativeCopy.assistantName}权限：${activePermission.label}`} aria-haspopup="menu" disabled={disabled || permissionLocked} icon={activePermission.icon} />
                    </Dropdown>
                </Tooltip> : null}
                </>} actions={<>
                {primaryAction ?? (streaming && !sendBusy && !supplementAction ? (
                    <Tooltip classNames={COMPOSER_TOOLTIP} title={stopDisabled ? stopDescription || "消息接收后可停止回复" : stopLabel} placement="topRight"><Button type="text" className="canvas-assistant-stop" aria-label={stopBusy ? "正在停止" : stopLabel} aria-description={stopDescription} aria-busy={stopBusy || undefined} disabled={stopBusy || stopDisabled} icon={<span className="canvas-assistant-stop-indicator" aria-hidden><Square /></span>} onClick={onStop} /></Tooltip>
                ) : (
                    <Tooltip classNames={COMPOSER_TOOLTIP} title={showSendTooltip ? sendLabel : undefined} placement="topRight">
                        <Button className={`canvas-assistant-send${actionLabel ? " creation-generate-button" : ""}`} shape={actionLabel ? "default" : "circle"} type="primary" aria-label={sendLabel} loading={sendBusy || (supplementAction && supplementBusy)} disabled={!canSend} icon={actionLabel ? undefined : <ArrowUp className="size-4" />} onClick={onSend}>{actionLabel}</Button>
                    </Tooltip>
                ))}
                </>} />
        </AssistantComposerSurface>
    </>);
}
