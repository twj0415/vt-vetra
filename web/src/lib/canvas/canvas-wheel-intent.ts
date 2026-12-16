export const CANVAS_WHEEL_HOVER_MS = 160;
export const CANVAS_WHEEL_GESTURE_IDLE_MS = 180;
const CANVAS_WHEEL_POINTER_SLOP = 6;

export const CANVAS_WHEEL_INTENT_SELECTOR = "[data-canvas-wheel-intent]";
export const CANVAS_POPUP_SELECTOR = ".ant-modal,.ant-modal-wrap,.ant-popover,.ant-dropdown,.ant-select-dropdown,.ant-picker-dropdown,[role='dialog'],[role='menu'],[role='listbox'],[data-canvas-context-menu]";

type WheelPoint = { clientX: number; clientY: number };

/**
 * 画布内可滚动区域（如分镜表）的滚轮归属：
 * 指针在区域上停稳 160ms 后开始的滚轮手势才归区域滚动；
 * 画布平移途中划过该区域时，同一手势的余势仍归画布，不会被区域抢走。
 */
export function createCanvasWheelIntent<T>() {
    let hovered: T | null = null;
    let settledAt = 0;
    let anchorX = 0;
    let anchorY = 0;
    let lastWheelAt = -Infinity;
    let scrollOwner: T | null = null;
    let gestureActive = false;

    const move = (target: T | null, point: WheelPoint, now: number) => {
        if (target !== hovered || Math.hypot(point.clientX - anchorX, point.clientY - anchorY) > CANVAS_WHEEL_POINTER_SLOP) {
            hovered = target;
            settledAt = now;
            anchorX = point.clientX;
            anchorY = point.clientY;
        }
    };

    return {
        move,
        resolve(target: T | null, point: WheelPoint, now: number, forceCanvas = false): "canvas" | "scroll" {
            move(target, point, now);
            if (forceCanvas) {
                scrollOwner = null;
                gestureActive = true;
            } else if (!gestureActive || now - lastWheelAt >= CANVAS_WHEEL_GESTURE_IDLE_MS) {
                // 新手势：只有已经停稳的区域才能认领。
                scrollOwner = target && now - settledAt >= CANVAS_WHEEL_HOVER_MS ? target : null;
                gestureActive = true;
            } else if (scrollOwner !== target) {
                scrollOwner = null;
            }
            lastWheelAt = now;
            return scrollOwner ? "scroll" : "canvas";
        },
        reset() {
            hovered = null;
            scrollOwner = null;
            lastWheelAt = -Infinity;
            gestureActive = false;
        },
    };
}

export function canvasWheelIntentTarget(target: Element | null) {
    if (target?.closest(CANVAS_POPUP_SELECTOR) || target?.closest("input,select")) return null;
    return target?.closest(CANVAS_WHEEL_INTENT_SELECTOR) ?? null;
}
