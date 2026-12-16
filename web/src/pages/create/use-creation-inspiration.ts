import { useEffect, useRef, useState } from "react";
import { modelCapabilityConfigFor } from "@/lib/model-capabilities";
import { creationAttachmentLimit } from "./creation-upload";
import { assertUserScope, captureUserScope } from "@/lib/user-scope-guard";
import { referenceAssistantImageResource, type CreationInputSettings } from "@/services/assistant-attachments";
import type { AssistantAttachment } from "@/services/api/agent-assistant";
import { listAvailableSkills } from "@/services/api/skills";
import { selectableModelsByCapability, type AiConfig } from "@/stores/use-config-store";
import { INSPIRATION_MODES, type Inspiration } from "./inspiration-model";
import { inspirationSkills, validateInspirationCreation, validateInspirationReferences } from "./inspiration-creation";
import type { useCreationInput } from "./use-creation-input";

type Input = ReturnType<typeof useCreationInput>;
function draftIdentity(input: Input, creation: CreationInputSettings) {
    return JSON.stringify([input.requestId(), input.text, input.attachments, input.skills, creation, input.uploads, input.pendingGeneration]);
}

export function useCreationInspiration(input: Input, creation: CreationInputSettings, config: AiConfig, conversationId: string, disabled: boolean, onApplied: () => void, openDraftConversation: () => Promise<void>) {
    const [busy, setBusy] = useState(false), running = useRef(false), mounted = useRef(true);
    const latest = useRef({ input, creation, config, conversationId, disabled, onApplied, openDraftConversation });
    latest.current = { input, creation, config, conversationId, disabled, onApplied, openDraftConversation };
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const apply = async (item: Inspiration, referenceOnly: boolean) => {
        const start = latest.current, expected = captureUserScope();
        if (running.current || start.disabled || !start.input.ready || start.input.uploads.length || start.input.pendingGeneration) throw new Error("请先等待当前输入准备完成");
        const identity = draftIdentity(start.input, start.creation);
        const guard = () => {
            assertUserScope(expected);
            const live = latest.current;
            if (!mounted.current || live.conversationId !== start.conversationId || live.config !== start.config || live.disabled || draftIdentity(live.input, live.creation) !== identity) throw new Error("当前草稿、模型设置或对话已变化，请重新选择作品");
        };
        running.current = true; setBusy(true);
        try {
            const nextCreation = structuredClone(start.creation);
            if (!referenceOnly) nextCreation.mode = item.creation.mode;
            const kind = nextCreation.mode;
            const modelReady = kind === "text" || selectableModelsByCapability(start.config, kind).includes(nextCreation[kind].model);
            if (!referenceOnly && modelReady) validateInspirationCreation(start.config, nextCreation);
            if (!referenceOnly && !modelReady) nextCreation[kind].model = "";
            const images = referenceOnly ? [item.cover] : item.references;
            const existing = referenceOnly ? start.input.attachments : [];
            const limit = creationAttachmentLimit(kind, kind === "video" && modelReady ? modelCapabilityConfigFor(start.config, nextCreation.video.model) : undefined);
            if (existing.length + images.length > limit) throw new Error("参考素材数量已达上限，请先移除部分素材");
            if (modelReady) validateInspirationReferences(start.config, nextCreation, [...existing.filter(value => value.kind === "image").map(value => value.bytes), ...images.map(image => image.size)]);
            const skills = referenceOnly ? start.input.skills : item.skillIds.length ? inspirationSkills(item.skillIds, (await listAvailableSkills()).skills) : [];
            guard();
            const attachments: AssistantAttachment[] = [...existing];
            for (const image of images) {
                guard();
                attachments.push(await referenceAssistantImageResource(image.resourceId, image.name, expected));
            }
            guard();
            if (modelReady) validateInspirationReferences(start.config, nextCreation, attachments.filter(value => value.kind === "image").map(value => value.bytes));
            try { await start.input.restoreGeneration(referenceOnly ? start.input.text : item.prompt, attachments, nextCreation, skills); }
            catch { throw new Error("内容已填入，但草稿保存到本机失败，请在输入框中点击重新保存"); }
            assertUserScope(expected);
            if (!referenceOnly && !start.conversationId) await start.openDraftConversation();
            assertUserScope(expected);
            if (mounted.current && latest.current.conversationId === start.conversationId) start.onApplied();
            if (!referenceOnly && !modelReady) return `已进入${INSPIRATION_MODES.find(mode => mode.value === kind)?.label}并填入草稿，请先选择可用模型`;
        } finally { running.current = false; if (mounted.current) setBusy(false); }
    };
    return { busy, apply };
}
