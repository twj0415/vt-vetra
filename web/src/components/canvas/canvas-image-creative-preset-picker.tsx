import { useRef, useState } from "react";
import { Dropdown, type MenuProps } from "antd";
import { Clapperboard, ContactRound, Contrast, FastForward, Film, Grid2x2, Grid3x3, Images, Leaf, Moon, Package, PersonStanding, Rewind, Route, ScanFace, Shirt, Smile, Upload, ZoomIn } from "lucide-react";

import { IMAGE_PRESET_TOOLS, type ImagePresetToolId } from "@/lib/canvas/image-preset-tools";
import "./canvas-grid-split-picker.css";

const presetSections = [
    { label: "分镜", items: [["shortStoryboard", Clapperboard], ["blockingStoryboard", Route], ["storyPitchGrid", Grid2x2], ["storyboard25Grid", Film]] },
    { label: "角色", items: [["characterFourView", ContactRound], ["characterThreeView", PersonStanding], ["characterFaceThreeView", ScanFace], ["characterExpressions", Smile], ["characterWardrobe", Shirt]] },
    { label: "产品", items: [["productThreeView", Package], ["productPoster", Images], ["productDetails", ZoomIn]] },
    { label: "场景与时间", items: [["dayAndNight", Moon], ["fourSeasons", Leaf], ["projectionBefore", Rewind], ["projectionAfter", FastForward]] },
    { label: "机位与光影", items: [["multiCameraGrid", Grid3x3], ["cinematicLight", Contrast]] },
] as const;

function imageCreativePresetMenuItems(onSelect: (presetId: ImagePresetToolId) => void): NonNullable<MenuProps["items"]> {
    return presetSections.map(({ label, items }) => ({
        type: "group",
        key: label,
        label,
        children: items.map(([presetId, Icon]) => {
            const preset = IMAGE_PRESET_TOOLS[presetId];
            const detail = `${preset.ratio || "原图比例"} · ${preset.description}`;
            return {
                key: presetId,
                icon: <Icon className="size-3.5" />,
                label: <span title={detail} aria-description={detail}>{preset.label}</span>,
                onClick: () => onSelect(presetId),
            };
        }),
    }));
}

export function CanvasImageCreativePresetPicker({ hasSource, onUploadSource, onSelect, toolbar }: {
    hasSource: boolean;
    onUploadSource?: () => void;
    onSelect: (presetId: ImagePresetToolId) => void;
    toolbar?: { iconOnly: boolean; open: boolean; onOpenChange: (open: boolean) => void };
}) {
    const [localOpen, setLocalOpen] = useState(false);
    const open = toolbar?.open ?? localOpen;
    const setOpen = toolbar?.onOpenChange ?? setLocalOpen;
    const triggerRef = useRef<HTMLButtonElement>(null);
    const disabled = !hasSource && !onUploadSource;
    const items = hasSource
        ? imageCreativePresetMenuItems((presetId) => {
            setOpen(false);
            onSelect(presetId);
        })
        : [{
            key: "upload-source",
            icon: <Upload className="size-3.5" />,
            label: (
                <div>
                    <span>上传图片</span>
                    <span className="canvas-node-toolbar-menu-description">上传后即可使用创意预设</span>
                </div>
            ),
            onClick: () => {
                setOpen(false);
                onUploadSource?.();
            },
        }];
    return (
        <Dropdown
            open={open && !disabled}
            onOpenChange={setOpen}
            trigger={["click"]}
            placement={hasSource && !toolbar ? "topRight" : "bottomRight"}
            disabled={disabled}
            autoFocus
            menu={{ items }}
            popupRender={(menu) => (
                <div
                    className={`canvas-node-toolbar-menu ${hasSource ? "canvas-image-creative-preset-menu" : "canvas-node-toolbar-menu-detailed"}`}
                    data-canvas-no-drag
                    data-canvas-no-zoom
                    data-canvas-wheel-scroll
                    onPointerDown={(event) => event.stopPropagation()}
                    onMouseDown={(event) => event.stopPropagation()}
                    onWheel={(event) => event.stopPropagation()}
                    onKeyDown={(event) => {
                        event.stopPropagation();
                        if (event.key === "Escape") {
                            setOpen(false);
                            triggerRef.current?.focus();
                        }
                    }}
                >
                    <div className="canvas-node-toolbar-menu-stack">{menu}</div>
                </div>
            )}
        >
            <button ref={triggerRef} type="button" className={`canvas-node-composer-header-action ${toolbar?.iconOnly ? "is-icon" : "is-labeled"}`} aria-label="创意预设" aria-haspopup="menu" aria-expanded={open && !disabled} disabled={disabled} title={disabled ? "添加图片后可使用创意预设" : "创意预设"}>
                <Grid3x3 className="size-4 shrink-0" />
                {toolbar?.iconOnly ? null : <span>预设</span>}
            </button>
        </Dropdown>
    );
}
