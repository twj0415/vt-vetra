// Adapted from Open AI Canvas. See LICENSE and NOTICE.

export type CanvasOverlayBounds = { left: number; top: number; right: number; bottom: number };
type Size = { width: number; height: number };

export function canvasToolbarLayoutLevel(availableWidth: number, measuredWidths: readonly number[], current: number) {
    for (let level = 0; level < current; level++) {
        if (measuredWidths[level] > 0 && measuredWidths[level] <= availableWidth) return level;
    }
    return measuredWidths[current] > availableWidth ? Math.min(2, current + 1) : current;
}

export function avoidCanvasNodePanels(anchor: { left: number; top: number }, size: Size, bounds: CanvasOverlayBounds, panels: readonly CanvasOverlayBounds[]) {
    let { left, top } = anchor;
    const halfWidth = size.width / 2;
    for (const panel of panels) {
        if (left + halfWidth <= panel.left || left - halfWidth >= panel.right || top <= panel.top || top - size.height >= panel.bottom) continue;
        if (panel.left - bounds.left >= size.width + 8) left = panel.left - halfWidth - 8;
        else if (bounds.right - panel.right >= size.width + 8) left = panel.right + halfWidth + 8;
        else if (panel.top - bounds.top >= size.height + 8) top = panel.top - 8;
        else if (bounds.bottom - panel.bottom >= size.height + 8) top = panel.bottom + size.height + 8;
    }
    return { left, top };
}
