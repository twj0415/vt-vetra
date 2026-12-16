/**
 * 浮在画布上的面板（左侧面板、助手浮窗）会挡住一部分画布。定位节点、居中插入、
 * 适合屏幕和空态入口都要避开这部分，否则内容会落在面板下面。
 *
 * 面板根节点用 data-canvas-occluder 标记；按它相对画布中线的位置判断挡住的是左侧还是右侧。
 */
export type CanvasOcclusion = { left: number; right: number };

export const CANVAS_OCCLUDER_ATTRIBUTE = "data-canvas-occluder";
export const CANVAS_OCCLUSION_ROOT_ATTRIBUTE = "data-canvas-occlusion-root";

const OCCLUDER_GAP = 16;
/** 只算覆盖了画布大半高度的面板；工具条、菜单这类小浮层不影响定位。 */
const MIN_OCCLUDER_HEIGHT_RATIO = 0.35;
/** 剩余可见宽度太窄时，避让反而让内容挤在缝里，退回整块画布。 */
const MIN_VISIBLE_WIDTH = 320;

const NO_OCCLUSION: CanvasOcclusion = { left: 0, right: 0 };

export function measureCanvasOcclusion(container: HTMLElement | null): CanvasOcclusion {
    if (!container) return NO_OCCLUSION;
    const box = container.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return NO_OCCLUSION;
    const root: ParentNode = container.closest(`[${CANVAS_OCCLUSION_ROOT_ATTRIBUTE}]`) || container.ownerDocument;
    let left = 0;
    let right = 0;
    root.querySelectorAll<HTMLElement>(`[${CANVAS_OCCLUDER_ATTRIBUTE}]`).forEach((element) => {
        if (container.contains(element)) return;
        const rect = element.getBoundingClientRect();
        const overlapLeft = Math.max(rect.left, box.left);
        const overlapRight = Math.min(rect.right, box.right);
        const overlapHeight = Math.min(rect.bottom, box.bottom) - Math.max(rect.top, box.top);
        const rail = element.getAttribute(CANVAS_OCCLUDER_ATTRIBUTE) === "rail";
        if (overlapRight <= overlapLeft || overlapHeight <= 0 || (!rail && overlapHeight < box.height * MIN_OCCLUDER_HEIGHT_RATIO)) return;
        if ((rect.left + rect.right) / 2 < box.left + box.width / 2) left = Math.max(left, overlapRight - box.left + OCCLUDER_GAP);
        else right = Math.max(right, box.right - overlapLeft + OCCLUDER_GAP);
    });
    return fitCanvasOcclusion({ left, right }, box.width);
}

/** 浮窗可以只移动而不改变尺寸。仅在遮挡物发生变化时重新测量，平移画布时复用结果。 */
export function observeCanvasOcclusion(container: HTMLElement, onChange: (insets: CanvasOcclusion) => void) {
    const root = container.closest(`[${CANVAS_OCCLUSION_ROOT_ATTRIBUTE}]`) ?? container.parentElement ?? container;
    const selector = `[${CANVAS_OCCLUDER_ATTRIBUTE}]`;
    const measure = () => onChange(measureCanvasOcclusion(container));
    const resize = new ResizeObserver(measure);
    const positions = new MutationObserver(measure);
    const refresh = () => {
        resize.disconnect();
        positions.disconnect();
        resize.observe(container);
        for (const panel of root.querySelectorAll(selector)) {
            resize.observe(panel);
            positions.observe(panel, { attributes: true, attributeFilter: ["style", "class", CANVAS_OCCLUDER_ATTRIBUTE] });
        }
        measure();
    };
    const panels = new MutationObserver(records => {
        if (records.some(record => record.type === "attributes" || [...record.addedNodes, ...record.removedNodes].some(node =>
            node instanceof Element && (node.matches(selector) || node.querySelector(selector))))) refresh();
    });
    panels.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: [CANVAS_OCCLUDER_ATTRIBUTE] });
    refresh();
    return () => {
        panels.disconnect();
        resize.disconnect();
        positions.disconnect();
    };
}

/** 两侧都避让后放不下时，只保留挡得少的一侧；仍放不下就不避让。 */
export function fitCanvasOcclusion(occlusion: CanvasOcclusion, width: number): CanvasOcclusion {
    // 窄屏仍为侧边工具栏预留空间，同时保留至少四分之三的画布。
    const minWidth = Math.min(MIN_VISIBLE_WIDTH, width * 0.75);
    if (width - occlusion.left - occlusion.right >= minWidth) return occlusion;
    const single = occlusion.left <= occlusion.right ? { left: occlusion.left, right: 0 } : { left: 0, right: occlusion.right };
    return width - single.left - single.right >= minWidth ? single : NO_OCCLUSION;
}
