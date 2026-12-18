import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { nanoid } from "nanoid";
import { ASSISTANT_ATTACHMENT_FILE_TYPES, ASSISTANT_ATTACHMENT_LIMIT, assistantAttachmentFileKind } from "@/lib/assistant-attachment-files";
import { captureUserScope, userScopeMatches } from "@/lib/user-scope-guard";
import { readAssistantInputDraft, saveAssistantInputDraft, uploadAssistantAttachment, type CreationInputSettings, type AssistantInputDraft } from "@/services/assistant-attachments";
import type { AssistantAttachment, AssistantSkillSelection } from "@/services/api/agent-assistant";
import type { AssistantSkillMode } from "@/constants/assistant";
import { creationChatReferences } from "./creation-chat-references";
import { insertCreationMaterial, withVideoSelection, type CreationFrameTarget } from "./creation-upload";
import { creationVideoSelection } from "@/lib/video-mode";
import { canvasResourceMentionToken } from "@/lib/canvas/canvas-resource-references";
import { getErrorMessage } from "@/lib/errors";

// Requests cached by the removed direct-submit flow (preflight: false) have no
// preparation turn to resume, so they are dropped instead of being re-prepared.
export function restorablePendingGeneration(pending?: AssistantInputDraft["pendingGeneration"]) {
    if (!pending) return undefined;
    const { preflight, ...current } = pending as typeof pending & { preflight?: boolean };
    return preflight === false ? undefined : current;
}

export type CreationInputUpload = { id: string; file: File; progress: number | null; order: number; error?: string; attachment?: AssistantAttachment; target?: CreationFrameTarget };
export class CreationDraftSaveError extends Error {
    constructor(cause: unknown) {
        super("输入草稿未能缓存，请在离开前重新保存", { cause });
    }
}

/**
 * 已点击发送、尚未确认受理的输入。输入框立即清空，本地草稿仍保存这份内容：
 * 确认受理后由 clearSubmitted 清除，被明确拒绝时由 restoreSubmission 放回输入框。
 */
export type CreationInputSubmission = { key: string; requestId: string; text: string; attachments: AssistantAttachment[]; skills: AssistantSkillSelection[]; skillMode: AssistantSkillMode; createdAt: string };
type Upload = CreationInputUpload;
export function useCreationInput(conversationId: string, accountId: string) {
    const [text, setText] = useState("");
    const [attachments, setAttachmentState] = useState<AssistantAttachment[]>([]);
    const [skills, setSkills] = useState<AssistantSkillSelection[]>([]);
    const [skillMode, setSkillMode] = useState<"default" | "disabled" | "explicit">("default");
    const [creation, setCreation] = useState<CreationInputSettings>();
    const [pendingGeneration, setPendingGeneration] = useState<AssistantInputDraft["pendingGeneration"]>();
    const [uploads, setUploads] = useState<Upload[]>([]);
    const [loadedKey, setLoadedKey] = useState("");
    const [readAttempt, setReadAttempt] = useState(0);
    const [cacheError, setCacheError] = useState("");
    const [saveFailed, setSaveFailed] = useState(false);
    const requestId = useRef(nanoid());
    const submissionRef = useRef<CreationInputSubmission | null>(null);
    const [submissionState, setSubmissionState] = useState<CreationInputSubmission | null>(null);
    const setSubmission = (value: CreationInputSubmission | null) => { submissionRef.current = value; setSubmissionState(value); };
    // 首条消息随 transferTo 进入新对话时，模式设置一起带过去，新对话不再从草稿读回输入框。
    const carriedSettings = useRef<{ key: string; creation?: CreationInputSettings; pendingGeneration?: AssistantInputDraft["pendingGeneration"] } | null>(null);
    const generation = useRef(0), active = useRef(0);
    const queue = useRef<Upload[]>([]), removed = useRef(new Set<string>());
    const pendingIds = useRef(new Set<string>());
    const retrying = useRef(new Set<string>());
    const controllers = useRef(new Map<string, AbortController>());
    const attachmentOrder = useRef(new Map<string, number>());
    const nextAttachmentOrder = useRef(0);
    const orderAttachments = (items: AssistantAttachment[]) => [...items].sort((left, right) => (attachmentOrder.current.get(left.resourceId) ?? 0) - (attachmentOrder.current.get(right.resourceId) ?? 0));
    const setAttachments = (next: AssistantAttachment[] | ((current: AssistantAttachment[]) => AssistantAttachment[])) => {
        setAttachmentState(current => {
            const updated = typeof next === "function" ? next(current) : next;
            const present = new Set(updated.map(attachment => attachment.resourceId));
            for (const attachment of updated) {
                if (!attachmentOrder.current.has(attachment.resourceId)) attachmentOrder.current.set(attachment.resourceId, nextAttachmentOrder.current++);
            }
            for (const resourceId of attachmentOrder.current.keys()) if (!present.has(resourceId)) attachmentOrder.current.delete(resourceId);
            return orderAttachments(updated);
        });
    };
    const effectiveSkillMode: "default" | "disabled" | "explicit" = skills.length ? "explicit" : skillMode === "disabled" ? "disabled" : "default";
    const saved = useRef({ text, attachments, skills, skillMode: effectiveSkillMode, creation, pendingGeneration }); saved.current = { text, attachments, skills, skillMode: effectiveSkillMode, creation, pendingGeneration };
    const key = `creation:${conversationId}`;
    const scopedKey = `${accountId}:${key}`;
    const ready = loadedKey === scopedKey;
    const flushRef = useRef<() => Promise<void>>(async () => {});
    // 待确认的发送期间，草稿始终保存发送时的内容，而不是已清空的输入框。
    const persisted = (draftKey: string) => {
        const pending = submissionRef.current, current = saved.current;
        return pending && pending.key === draftKey && pending.requestId === requestId.current
            ? { ...current, text: pending.text, attachments: pending.attachments, skills: pending.skills, skillMode: pending.skillMode } : current;
    };
    // 用 layout effect：切换对话时在首帧绘制前完成重置与接管，避免输入框先以“未就绪”置灰一帧再恢复。
    useLayoutEffect(() => {
        const expected = captureUserScope(), epoch = ++generation.current;
        const draftKey = `${accountId}:${key}`;
        const carried = submissionRef.current?.key === draftKey ? submissionRef.current : null;
        if (!carried && submissionRef.current) setSubmission(null);
        active.current = 0; queue.current = []; removed.current.clear(); pendingIds.current.clear(); retrying.current.clear(); attachmentOrder.current.clear(); nextAttachmentOrder.current = 0;
        setText(""); setAttachmentState([]); setSkills([]); setUploads([]); setLoadedKey(""); setCacheError(""); setSaveFailed(false);
        setCreation(undefined); setPendingGeneration(undefined);
        setSkillMode("default");
        let restored = false;
        requestId.current = nanoid();
        const flush = async () => {
            if (!restored || !userScopeMatches(expected)) return;
            try {
                await saveAssistantInputDraft(key, { ...persisted(draftKey), clientRequestId: requestId.current }, expected);
                if (epoch === generation.current && userScopeMatches(expected)) { setCacheError(""); setSaveFailed(false); }
            } catch (cause) {
                const error = new CreationDraftSaveError(cause);
                if (epoch === generation.current && userScopeMatches(expected)) { setCacheError(error.message); setSaveFailed(true); }
                throw error;
            }
        };
        flushRef.current = flush;
        if (carried) {
            // transferTo 已把这份内容写入新对话的草稿；直接接管，避免输入框先回填再清空。
            const settings = carriedSettings.current?.key === draftKey ? carriedSettings.current : null;
            requestId.current = carried.requestId;
            setCreation(settings?.creation); setPendingGeneration(restorablePendingGeneration(settings?.pendingGeneration));
            restored = true; setLoadedKey(draftKey);
        } else void readAssistantInputDraft(key, expected).then(draft => {
            if (epoch !== generation.current || !userScopeMatches(expected)) return;
            requestId.current = draft?.clientRequestId || nanoid();
            setText(draft?.text || ""); setAttachments(draft?.attachments || []); setSkills(draft?.skills || []); restored = true; setLoadedKey(`${accountId}:${key}`);
            setCreation(draft?.creation); setPendingGeneration(restorablePendingGeneration(draft?.pendingGeneration));
            setSkillMode(draft?.skillMode || "default");
        }).catch(() => {
            // 保留原草稿，读取成功前避免自动保存空输入。
            if (epoch === generation.current && userScopeMatches(expected)) setCacheError("无法读取草稿");
        });
        return () => { void flush().catch(() => undefined); generation.current += 1; for (const controller of controllers.current.values()) controller.abort(); controllers.current.clear(); };
    }, [key, accountId, readAttempt]);
    useEffect(() => { if (!ready) return; const timer = setTimeout(() => { void flushRef.current().catch(() => undefined); }, 400); return () => clearTimeout(timer); }, [text, attachments, skills, skillMode, creation, pendingGeneration, ready]);
    useEffect(() => {
        const promotable: Upload[] = [];
        for (const upload of [...uploads].sort((left, right) => left.order - right.order)) {
            // 失败项留给用户重试或移除，不能挡住排在后面、已经上传成功的附件。
            if (upload.error) continue;
            if (!upload.attachment) break;
            promotable.push(upload);
        }
        if (!promotable.length) return;
        const promotedIds = new Set(promotable.map(upload => upload.id));
        let { attachments: next, creation: settings } = saved.current;
        for (const upload of promotable) {
            const resourceId = upload.attachment!.resourceId;
            if (!attachmentOrder.current.has(resourceId)) attachmentOrder.current.set(resourceId, upload.order);
            const inserted = insertCreationMaterial(next, settings, upload.attachment!, upload.target);
            next = orderAttachments(inserted.attachments);
            settings = inserted.creation;
            pendingIds.current.delete(upload.id);
        }
        if (settings !== saved.current.creation) setCreation(settings);
        saved.current = { ...saved.current, attachments: next, creation: settings };
        setAttachments(next);
        setUploads(value => value.filter(upload => !promotedIds.has(upload.id)));
    }, [uploads]);
    const pump = () => {
        while (active.current < 2 && queue.current.length) {
            const item = queue.current.shift()!;
            if (removed.current.has(item.id)) continue;
            const epoch = generation.current, expected = captureUserScope(); active.current += 1;
            const controller = new AbortController(); controllers.current.set(item.id, controller);
            void uploadAssistantAttachment(item.file, expected, item.id, (loaded, total) => {
                if (epoch === generation.current) setUploads(value => value.map(upload => upload.id === item.id ? { ...upload, progress: total && total > 0 ? Math.max(0, Math.min(100, Math.round(loaded / total * 100))) : null } : upload));
            }, controller.signal).then(attachment => {
                if (epoch !== generation.current || removed.current.has(item.id) || !userScopeMatches(expected)) return;
                setUploads(value => value.map(upload => upload.id === item.id ? { ...upload, attachment, progress: 100, error: undefined } : upload));
            }).catch(cause => { if (epoch === generation.current && !removed.current.has(item.id)) setUploads(value => value.map(upload => upload.id === item.id ? { ...upload, error: getErrorMessage(cause, "素材导入失败") } : upload)); })
                .finally(() => { if (epoch === generation.current) { controllers.current.delete(item.id); retrying.current.delete(item.id); active.current -= 1; pump(); } });
        }
    };
    const addFiles = (files: File[], fileTypes = ASSISTANT_ATTACHMENT_FILE_TYPES, limit: number = ASSISTANT_ATTACHMENT_LIMIT, target?: CreationFrameTarget) => {
        if (!files.length) return "";
        if (target && files.length !== 1) return "每个帧位请选择一张图片";
        if (target && uploads.some(upload => upload.target?.role === target.role)) return "该帧已有上传任务，请先等待完成或移除任务";
        const rejected = files.filter(file => !assistantAttachmentFileKind(file, fileTypes));
        const capacity = Math.max(0, limit - saved.current.attachments.length - pendingIds.current.size + (target?.replaceId ? 1 : 0));
        const feedback = [
            rejected.length ? `有 ${rejected.length} 个文件不支持：${rejected.slice(0, 3).map(file => file.name).join("、")}${rejected.length > 3 ? "等" : ""}` : "",
            files.length > capacity ? `本次选择 ${files.length} 个文件，超过当前可添加的 ${capacity} 个，不能导入（每条消息上限 ${limit} 个）` : "",
        ].filter(Boolean).join("；");
        if (feedback) return `${feedback}；本次选择的文件均未导入`;
        const next = files.map(file => ({ id: nanoid(), file, progress: null, order: nextAttachmentOrder.current++, target }));
        next.forEach(item => pendingIds.current.add(item.id));
        setUploads(value => [...value, ...next]); queue.current.push(...next); pump();
        return feedback;
    };
    const removeUpload = (id: string) => { removed.current.add(id); controllers.current.get(id)?.abort(); pendingIds.current.delete(id); setUploads(value => value.filter(upload => upload.id !== id)); };
    const retry = (id: string) => { const item = uploads.find(upload => upload.id === id); if (!item?.error || retrying.current.has(id)) return; retrying.current.add(id); const next = { ...item, error: undefined, progress: null }; setUploads(value => value.map(upload => upload.id === id ? next : upload)); queue.current.push(next); pump(); };
    const clearSubmitted = async (submitted: { requestId: string; text: string; attachments: AssistantAttachment[]; skills?: AssistantSkillSelection[]; skillMode?: "default" | "disabled" | "explicit" }, consumePrefix = false) => {
        if (requestId.current !== submitted.requestId) return;
        if (submissionRef.current?.requestId === submitted.requestId) setSubmission(null);
        const current = saved.current;
        const nextText = current.text === submitted.text ? "" : consumePrefix && current.text.startsWith(submitted.text) ? current.text.slice(submitted.text.length).trimStart() : current.text;
        const nextAttachments = current.attachments.filter(item => nextText.includes(canvasResourceMentionToken(creationChatReferences([item], [])[0])) || !submitted.attachments.some(sent => Object.keys({ ...sent, ...item }).every(key => sent[key as keyof AssistantAttachment] === item[key as keyof AssistantAttachment])));
        requestId.current = nanoid();
        const nextSkills = current.skills.filter(skill => !submitted.skills?.some(sent => sent.skillId === skill.skillId && sent.versionId === skill.versionId && sent.contentHash === skill.contentHash));
        const nextMode: "default" | "disabled" | "explicit" = current.skillMode === (submitted.skillMode || (submitted.skills?.length ? "explicit" : "default")) ? "default" : current.skillMode;
        let nextCreation = current.creation;
        if (nextCreation?.video.options.videoIntent && !nextAttachments.length && submitted.attachments.length) {
            try {
                const { videoMode } = creationVideoSelection(nextCreation.video.options.videoIntent);
                nextCreation = withVideoSelection(nextCreation, { videoMode });
                setCreation(nextCreation);
            } catch { /* 无效草稿交给模式选择器提示重置。 */ }
        }
        saved.current = { ...current, text: nextText, attachments: nextAttachments, skills: nextSkills, skillMode: nextMode, creation: nextCreation };
        setSkillMode(nextMode);
        setText(nextText); setAttachments(nextAttachments); setSkills(nextSkills);
        await flushRef.current();
    };
    const transferTo = async (nextConversationId: string) => {
        const expected = captureUserScope(), epoch = generation.current;
        await flushRef.current();
        if (epoch !== generation.current || !userScopeMatches(expected)) throw new Error("对话已切换，请重新发送");
        const nextKey = `creation:${nextConversationId}`;
        const pending = submissionRef.current?.key === scopedKey && submissionRef.current.requestId === requestId.current ? submissionRef.current : null;
        const content = persisted(scopedKey);
        // Persist the complete first message before leaving the landing input.
        await saveAssistantInputDraft(nextKey, { ...content, clientRequestId: requestId.current }, expected);
        if (epoch !== generation.current || !userScopeMatches(expected)) throw new Error("对话已切换，请重新发送");
        const nextRequestId = nanoid();
        await saveAssistantInputDraft(key, { text: "", attachments: [], skills: [], clientRequestId: nextRequestId }, expected);
        if (epoch !== generation.current || !userScopeMatches(expected)) throw new Error("对话已切换，请重新发送");
        if (pending && submissionRef.current === pending) {
            const movedKey = `${accountId}:${nextKey}`;
            carriedSettings.current = { key: movedKey, creation: content.creation, pendingGeneration: content.pendingGeneration };
            setSubmission({ ...pending, key: movedKey });
        }
        requestId.current = nextRequestId;
        // 模式设置保留：跳转前清空会让图片/视频模式先闪回文本模式；新对话已通过 carriedSettings 接管同一份设置。
        saved.current = { ...saved.current, text: "", attachments: [], skills: [], skillMode: "default", pendingGeneration: undefined };
        setSkillMode("default");
        setText(""); setAttachments([]); setSkills([]); setPendingGeneration(undefined);
    };
    const releaseSettledRequest = async (id: string) => {
        if (requestId.current !== id) return;
        requestId.current = nanoid();
        await flushRef.current();
    };
    /** 点击发送时立即清空输入框；草稿仍保存这份内容，直到确认受理或被拒绝。 */
    const beginSubmit = (): CreationInputSubmission | null => {
        if (!ready) return null;
        const current = saved.current;
        if (!current.text.trim() && !current.attachments.length) return null;
        const submission: CreationInputSubmission = { key: scopedKey, requestId: requestId.current, text: current.text, attachments: current.attachments, skills: current.skills, skillMode: current.skillMode, createdAt: new Date().toISOString() };
        setSubmission(submission);
        saved.current = { ...current, text: "", attachments: [], skills: [], skillMode: "default" };
        setSkillMode("default"); setText(""); setAttachments([]); setSkills([]);
        return submission;
    };
    /** 请求被明确拒绝：把发送内容放回输入框，等待期间新输入的内容接在后面。 */
    const restoreSubmission = async (id: string) => {
        const pending = submissionRef.current;
        if (!pending || pending.requestId !== id || pending.key !== scopedKey || requestId.current !== id) return;
        setSubmission(null);
        const current = saved.current;
        const nextText = !current.text.trim() ? pending.text : pending.text ? `${pending.text}${/\s$/.test(pending.text) ? "" : "\n"}${current.text}` : current.text;
        const nextAttachments = [...pending.attachments, ...current.attachments.filter(item => !pending.attachments.some(sent => sent.resourceId === item.resourceId))];
        const nextSkills = [...pending.skills, ...current.skills.filter(skill => !pending.skills.some(sent => sent.skillId === skill.skillId))];
        const nextMode: AssistantSkillMode = nextSkills.length ? "explicit" : pending.skillMode;
        saved.current = { ...current, text: nextText, attachments: nextAttachments, skills: nextSkills, skillMode: nextMode };
        setSkillMode(nextMode); setText(nextText); setAttachments(nextAttachments); setSkills(nextSkills);
        await flushRef.current();
    };
    /**
     * 生成没有被受理（准备完成后 /generate 被拒绝）：准备轮次受理时清空的内容放回输入框。
     * 按内容去重，输入框里已有的文字和素材不会重复；等待期间新输入的内容接在后面。
     */
    const restoreUnsent = async (sent: { text: string; attachments: AssistantAttachment[]; skills?: AssistantSkillSelection[]; skillMode?: AssistantSkillMode }) => {
        const submission = submissionRef.current;
        if (submission && submission.text === sent.text && submission.attachments.map(item => item.resourceId).join("\0") === sent.attachments.map(item => item.resourceId).join("\0")) setSubmission(null);
        const current = saved.current;
        const sentText = sent.text.trim() ? sent.text : "";
        const nextText = !sentText || current.text.includes(sentText.trim()) ? current.text : !current.text.trim() ? sentText : `${sentText}${/\s$/.test(sentText) ? "" : "\n"}${current.text}`;
        const nextAttachments = [...sent.attachments.filter(item => !current.attachments.some(existing => existing.resourceId === item.resourceId)), ...current.attachments];
        const nextSkills = [...(sent.skills || []).filter(skill => !current.skills.some(existing => existing.skillId === skill.skillId)), ...current.skills];
        if (nextText === current.text && nextAttachments.length === current.attachments.length && nextSkills.length === current.skills.length) return;
        const nextMode: AssistantSkillMode = nextSkills.length ? "explicit" : sent.skillMode || current.skillMode;
        saved.current = { ...current, text: nextText, attachments: nextAttachments, skills: nextSkills, skillMode: nextMode };
        setSkillMode(nextMode); setText(nextText); setAttachments(nextAttachments); setSkills(nextSkills);
        await flushRef.current();
    };
    const markPendingGeneration = async (pending: AssistantInputDraft["pendingGeneration"]) => {
        saved.current = { ...saved.current, pendingGeneration: pending }; setPendingGeneration(pending); await flushRef.current();
    };
    const restoreGeneration = async (nextText: string, nextAttachments: AssistantAttachment[], nextCreation: CreationInputSettings, nextSkills: AssistantSkillSelection[] = [], nextSkillMode: AssistantSkillMode = nextSkills.length ? "explicit" : "default") => {
        requestId.current = nanoid();
        saved.current = { ...saved.current, text: nextText, attachments: nextAttachments, skills: nextSkills, skillMode: nextSkillMode, creation: nextCreation, pendingGeneration: undefined };
        setSkillMode(nextSkillMode); setText(nextText); setAttachments(nextAttachments); setSkills(nextSkills); setCreation(nextCreation); setPendingGeneration(undefined);
        await flushRef.current();
    };
    return { text, setText, attachments, setAttachments, attachmentPosition: (resourceId: string) => attachmentOrder.current.get(resourceId) ?? 0, skills, setSkills, skillMode: effectiveSkillMode, setSkillMode, creation, setCreation, pendingGeneration, markPendingGeneration, restoreGeneration, uploads, ready, error: cacheError, saveFailed, addFiles, retry, removeUpload, clearSubmitted, releaseSettledRequest, transferTo, requestId: () => requestId.current, flush: () => flushRef.current(),
        retryRead: () => setReadAttempt(value => value + 1),
        submission: submissionState?.key === scopedKey ? submissionState : null, beginSubmit, restoreSubmission, restoreUnsent };
}
