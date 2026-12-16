import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { canvasResourceMentionToken, type CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { ASSISTANT_ATTACHMENT_LIMIT, ASSISTANT_ATTACHMENT_LIMIT_TEXT } from "@/lib/assistant-attachment-files";
import { captureUserScope, userScopeMatches } from "@/lib/user-scope-guard";
import { listAvailableSkills, type Skill } from "@/services/api/skills";
import type { AssistantAttachment, AssistantSkillSelection, AssistantTurn } from "@/services/api/agent-assistant";
import type { CreationDraftDetail } from "@/services/api/creation-chat";
import type { Asset } from "@/stores/use-asset-store";
import { buildAssetMentionReferences } from "@/lib/canvas/canvas-resource-references";
import { creationTaskMedia } from "./creation-media-state";
import { creationSkillText } from "./creation-skill-selection";
import { skillCategoryLabel } from "@/pages/skills/skill-catalog";
import { useSkillFavoritesStore } from "@/stores/use-skill-favorites-store";
import type { useCreationInput } from "./use-creation-input";
import { creationChatReferences, creationReferenceAttachment } from "./creation-chat-references";
import type { ReferenceInputHandle } from "@/components/canvas/canvas-resource-mention-textarea";
import { getErrorMessage } from "@/lib/errors";
import { APP_EVENTS } from "@/constants/events";

export function useCreationReferences(input: ReturnType<typeof useCreationInput>, accountId: string, conversationId: string, notify: (text: string) => void, turns: AssistantTurn[] = [], drafts: CreationDraftDetail[] = [], assets: Asset[] = [], limit: number = ASSISTANT_ATTACHMENT_LIMIT) {
    const [availableSkills, setSkills] = useState<Skill[]>([]);
    const favorites = useSkillFavoritesStore(state => state.favorites);
    const [loading, setLoading] = useState(false), [error, setError] = useState("");
    const [open, setOpen] = useState(false);
    const referenceInputRef = useRef<ReferenceInputHandle>(null);
    const pendingSkill = useRef<AssistantSkillSelection | null>(null);
    const identity = `${accountId}:${conversationId}`;
    const request = useRef(0);
    const load = useCallback(async () => {
        const expected = captureUserScope(), id = ++request.current;
        setLoading(true); setError("");
        try { const [result] = await Promise.all([listAvailableSkills(), useSkillFavoritesStore.getState().load()]); if (id === request.current && userScopeMatches(expected)) setSkills(result.skills.filter(skill => skill.status === 1 && !skill.disabled)); }
        catch { if (id === request.current && userScopeMatches(expected)) { setSkills([]); setError("技能读取失败，请重试"); } }
        finally { if (id === request.current && userScopeMatches(expected)) setLoading(false); }
    }, []);
    useEffect(() => {
        setSkills([]); void load();
        const refresh = () => { void load(); };
        window.addEventListener(APP_EVENTS.skillsChanged, refresh);
        return () => { request.current += 1; window.removeEventListener(APP_EVENTS.skillsChanged, refresh); };
    }, [accountId, load]);
    useEffect(() => { setOpen(false); pendingSkill.current = null; }, [identity]);
    const references = useMemo(() => {
        const attachmentKey = (item: AssistantAttachment) => item.resourceId || item.assetId || item.name;
        const current = creationChatReferences(input.attachments, [], input.skills).map(reference => ({ ...reference, mentionGroup: "本条消息" }));
        const seenMessages = new Set(input.attachments.map(attachmentKey).filter(Boolean));
        const historyAttachments: AssistantAttachment[] = [];
        for (const turn of turns) {
            for (const attachment of [...turn.attachments || [], ...turn.supplementInputs?.flatMap(item => item.attachments || []) || []]) {
                const key = attachmentKey(attachment);
                if (!key || seenMessages.has(key)) continue;
                seenMessages.add(key);
                historyAttachments.push(attachment);
            }
        }
        const messageReferences = creationChatReferences(historyAttachments, []).map(reference => ({ ...reference, mentionGroup: "消息附件" }));
        const attachedAssetIds = new Set([...input.attachments, ...historyAttachments].flatMap(attachment => attachment.assetId ? [attachment.assetId] : []));
        const generatedAssetIds = new Set(drafts.flatMap(draft => draft.submissions.flatMap(submission => {
            if (!submission.task) return [];
            return creationTaskMedia(submission.task).media.flatMap(media => media.assetId ? [media.assetId] : []);
        })).filter(id => !attachedAssetIds.has(id)));
        const generatedReferences = buildAssetMentionReferences(assets)
            .filter(reference => Boolean(reference.assetId && generatedAssetIds.has(reference.assetId)))
            .map(reference => ({ ...reference, mentionGroup: "生成作品", active: true }));
        const knownTokens = new Set([...current, ...messageReferences].map(reference => reference.mentionToken));
        return [...current, ...messageReferences, ...generatedReferences.filter(reference => !knownTokens.has(reference.mentionToken))];
    }, [assets, drafts, input.attachments, input.skills, turns]);
    const slashReferences = useMemo(() => creationChatReferences([], availableSkills).map(reference => ({
        ...reference,
        skillGroup: skillCategoryLabel(reference.skill?.tag || "others"),
        skillFavorite: Boolean(favorites[reference.skill?.skillId || reference.id.slice(6)]),
        mentionSelectable: true,
    })), [availableSkills, favorites]);
    const onSelectReference = (reference: CanvasResourceReference) => {
        try {
            if (reference.kind === "skill") {
                throw new Error("请使用 / 选择本轮技能");
            } else if (!input.attachments.some(item => canvasResourceMentionToken(creationChatReferences([item], [])[0]) === canvasResourceMentionToken(reference))) {
                const attachment = creationReferenceAttachment(reference);
                const existing = input.attachments.find(item => item.resourceId === attachment.resourceId);
                if (existing) return creationChatReferences([existing], [])[0];
                if (input.attachments.length + input.uploads.length >= limit) throw new Error(limit === ASSISTANT_ATTACHMENT_LIMIT ? ASSISTANT_ATTACHMENT_LIMIT_TEXT : `当前视频模型最多引用 ${limit} 个素材`);
                input.setAttachments(value => value.some(item => item.resourceId === attachment.resourceId) ? value : [...value, attachment]);
            }
            return reference;
        } catch (cause) {
            notify(getErrorMessage(cause, "引用失败，请重试"));
            return undefined;
        }
    };
    const selectSlashReference = (reference: CanvasResourceReference) => {
        try {
            if (reference.kind !== "skill" || !reference.skill) throw new Error("技能暂不可用，请重新选择");
            const skill = reference.skill;
            const selected = { skillId: skill.skillId, versionId: skill.versionId, contentHash: skill.contentHash, skillName: skill.skillName, version: skill.version };
            pendingSkill.current = selected;
            input.setSkills([selected]);
            return reference;
        } catch (cause) {
            notify(getErrorMessage(cause, "技能选择失败，请重试"));
            return false;
        }
    };
    const onChange = (value: string) => {
        const selected = pendingSkill.current;
        if (selected) { value = creationSkillText(value, selected); pendingSkill.current = null; }
        const removedSkills = selected ? [] : input.skills.filter(skill => input.text.includes(`@[skill:${skill.skillId}]`) && !value.includes(`@[skill:${skill.skillId}]`));
        if (removedSkills.length) input.setSkills(items => items.filter(item => !removedSkills.some(skill => skill.skillId === item.skillId)));
        const removedAttachments = creationChatReferences(input.attachments, []).filter(reference => input.text.includes(canvasResourceMentionToken(reference)) && !value.includes(canvasResourceMentionToken(reference)));
        if (removedAttachments.length) input.setAttachments(items => items.filter(item => !removedAttachments.some(reference => reference.id === `attachment:${item.resourceId}`)));
        input.setText(value);
    };
    return { loading, error, open, references, referenceInputRef, load, onSelectReference, selectSlashReference, onChange, slashReferences,
        setOpen: (value: boolean) => { setOpen(value); if (value) void load(); },
        close: () => setOpen(false),
    };
}
