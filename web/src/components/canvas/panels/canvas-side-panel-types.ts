import type { InsertAssetPayload } from "@/components/canvas/asset-picker-modal";
import type { CanvasProjectChapterPayload } from "@/components/canvas/panels/canvas-project-panel";
import type { CapturedUserScope } from "@/lib/user-scope-guard";
import type { GenerationTask } from "@/services/api/task-center";
import type { CanvasNodeData, Position } from "@/types/canvas";

export type CanvasSidePanelId = "project" | "nodes" | "assets" | "tasks";

/** 面板只发出意图，具体的画布写入、任务操作都由画布页现有的流程完成。 */
export type CanvasSidePanelActions = {
    locateNode: (nodeId: string) => void;
    renameNode: (nodeId: string, title: string) => void;
    retryNode: (node: CanvasNodeData) => void;
    reloadNodeResource: (node: CanvasNodeData) => void;
    retrieveProviderResult?: (node: CanvasNodeData) => void;
    openNodeTaskDetails: (node: CanvasNodeData) => void;
    cancelNodeTask: (node: CanvasNodeData) => void;
    cancelTask: (task: GenerationTask) => void;
    restoreTask: (task: GenerationTask) => Promise<void>;
    insertAssets: (payloads: InsertAssetPayload[], position: Position | undefined, expectedScope: CapturedUserScope) => Promise<unknown>;
    uploadFiles: () => void;
    addProjectChapter: (chapter: CanvasProjectChapterPayload) => void | Promise<void>;
    locateProjectStyle: () => void;
};
