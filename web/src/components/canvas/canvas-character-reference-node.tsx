import { Image as ImageIcon, Pencil, UserRound, Volume2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { isManualCanvasCharacterCard } from "@/lib/canvas/canvas-node-semantics";
import { resolveImageUrl } from "@/services/image-storage";
import type { CanvasNodeData } from "@/types/canvas";

export function CanvasCharacterReferenceNodeContent({ node, onEdit, showFullDetails = false }: { node: CanvasNodeData; onEdit?: () => void; showFullDetails?: boolean }) {
    const manual = isManualCanvasCharacterCard(node);
    const storageKey = node.metadata?.characterImage?.storageKey;
    const [preview, setPreview] = useState<{ storageKey: string; url: string }>();
    useEffect(() => {
        if (!storageKey) return;
        let active = true;
        void resolveImageUrl(storageKey).then((url) => {
            if (active) setPreview({ storageKey, url });
        }).catch(() => undefined);
        return () => { active = false; };
    }, [storageKey]);

    const coverUrl = manual ? (preview?.storageKey === storageKey ? preview?.url : undefined) : node.metadata?.characterCoverUrl;
    const name = manual ? node.title : node.metadata?.characterName || node.title;
    const appearance = node.metadata?.characterDefinition?.appearance;
    const personality = node.metadata?.characterDefinition?.personality;
    const summary = [appearance, personality].filter((value): value is string => typeof value === "string" && Boolean(value)).join("\n");
    const visualReady = node.metadata?.characterVisualStatus === "ready";
    const voiceReady = node.metadata?.characterVoiceStatus === "ready";
    return <div className={showFullDetails ? "flex w-full flex-col" : "flex h-full w-full flex-col overflow-hidden bg-background"}>
        <div className={showFullDetails ? "relative h-52 overflow-hidden bg-foreground/[.045]" : "relative min-h-0 flex-1 overflow-hidden bg-foreground/[.045]"}>
            {coverUrl ? <img src={coverUrl} alt={name} className="h-full w-full object-contain p-2" draggable={false} /> : <div className="grid h-full place-items-center text-foreground/22"><UserRound className="size-12" /></div>}
            <span className="absolute left-3 top-3 rounded bg-black/60 px-2 py-1 text-[var(--fs-tiny)] font-medium text-white">{manual ? "角色卡" : "角色引用"}</span>
        </div>
        <div className="shrink-0 border-t border-border/70 px-3 py-2.5">
            <div className="flex items-center justify-between gap-2">
                <div className="truncate text-sm font-semibold">{name}</div>
                {manual && onEdit ? <button type="button" aria-label="编辑角色卡" title="编辑角色卡" data-canvas-no-zoom
                    className="grid size-7 shrink-0 place-items-center rounded-[var(--r-sm)] text-foreground/60 hover:bg-foreground/10 focus-visible:ring-2"
                    onPointerDown={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()}
                    onDoubleClick={(event) => event.stopPropagation()}
                    onClick={(event) => { event.stopPropagation(); onEdit(); }}><Pencil size={14} /></button> : null}
            </div>
            {manual ? (summary ? <p className={`${showFullDetails ? "" : "line-clamp-2"} whitespace-pre-line break-words text-[var(--fs-caption)] text-foreground/65`}>{summary}</p> : null) : <div className="mt-2 flex min-w-0 gap-1.5">
                <State icon={<ImageIcon className="size-3" />} ready={visualReady} label={visualReady ? "形象就绪" : "形象待完善"} />
                <State icon={<Volume2 className="size-3" />} ready={voiceReady} label={voiceReady ? node.metadata?.characterVoiceName || "声音已绑定" : "声音未绑定"} />
            </div>}
        </div>
    </div>;
}

function State({ icon, ready, label }: { icon: ReactNode; ready: boolean; label: string }) {
    return <span className={`inline-flex min-w-0 items-center gap-1 rounded px-1.5 py-1 text-[var(--fs-tiny)] ${ready ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-foreground/[.055] text-foreground/45"}`}>{icon}<span className="truncate">{label}</span></span>;
}
