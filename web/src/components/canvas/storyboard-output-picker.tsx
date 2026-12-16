import { Select } from "antd";
import { CanvasNodeType, type CanvasNodeData, type StoryboardRow } from "@/types/canvas";

export function storyboardOutputOptions(nodes: CanvasNodeData[]) {
    const choices = (type: CanvasNodeType) => nodes.filter(node => node.type === type && !node.metadata?.fileUpload && node.metadata?.workflowKind !== "character" && node.metadata?.assetCategory !== "character")
        .map(node => ({ label: node.metadata?.content || node.metadata?.storageKey ? node.title : `${node.title}（草稿）`, value: node.id }));
    return { images: choices(CanvasNodeType.Image), videos: choices(CanvasNodeType.Video) };
}

export function StoryboardOutputPicker({ row, options, onChange }: {
    row: StoryboardRow;
    options: ReturnType<typeof storyboardOutputOptions>;
    onChange: (patch: Partial<StoryboardRow>) => void;
}) {
    return <div className="grid min-w-0 gap-1.5">
        <Select size="small" aria-label={`第 ${row.shotNumber} 镜配图`} placeholder="关联配图" allowClear
            showSearch={{ optionFilterProp: "label" }} options={options.images} value={row.imageNodeId}
            onChange={imageNodeId => onChange({ imageNodeId })} />
        <Select size="small" aria-label={`第 ${row.shotNumber} 镜视频`} placeholder="关联视频" allowClear
            showSearch={{ optionFilterProp: "label" }} options={options.videos} value={row.videoNodeId}
            onChange={videoNodeId => onChange({ videoNodeId })} />
    </div>;
}
