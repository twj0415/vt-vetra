import { createCanvasNode } from "@/lib/canvas/canvas-project-domain";
import type { ProjectShot, ProjectUnit } from "@/services/api/projects";
import { CanvasNodeType } from "@/types/canvas";

// 章节已有的镜头按作品顺序导出成正文，编辑文档时按原文保存。
export function createChapterDocument(unit: Pick<ProjectUnit, "id" | "title">, shots: ProjectShot[]) {
    const entries = shots.filter(shot => shot.unitId === unit.id)
        .sort((left, right) => left.position - right.position)
        .map((shot, index) => {
            const title = shot.title.trim() || `镜头 ${index + 1}`;
            const duration = shot.durationMs > 0 ? `时长 ${shot.durationMs / 1000} 秒` : "";
            return [`## ${title}`, duration, shot.description].filter(Boolean).join("\n\n");
        });
    const node = createCanvasNode(CanvasNodeType.Markdown, { x: 540, y: 340 }, {
        content: entries.join("\n\n"), chapterId: unit.id, chapterTitle: unit.title,
    });
    node.title = unit.title;
    return node;
}
