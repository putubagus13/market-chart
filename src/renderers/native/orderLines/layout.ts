// Where order-line tags go and what a press on them hits. Pure geometry: no canvas, no scene.
import { tickDecimals } from '../../../core/format/numbers';
import type { OrderLine } from '../../../core/orderLines/types';

export const TAG_HEIGHT = 18;
/** How far from a line a mouse press still takes it. */
export const LINE_HIT = 5;
/** The same for a finger. */
export const TOUCH_HIT = 14;
export const CLOSE_SIZE = 16;
/** The mark at the start of a draggable line's tag, and the space after it. */
const GRIP_WIDTH = 6;
const GRIP_HEIGHT = 12;
export const GRIP_GAP = 5;
/** Space between a tag and the plot's right edge, and inside a tag around its texts. */
const TAG_MARGIN = 6;
const TAG_PAD = 6;

export interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
}

export interface LaidLine {
    line: OrderLine;
    /** Where the price is, which may be outside the pane. */
    y: number;
    /** The pane edge the tag waits at while its price is out of view. */
    pinned: 'top' | 'bottom' | null;
    tag: Rect;
    /** Where the tag shows that its line can be dragged. */
    grip: Rect | null;
    close: Rect | null;
}

export interface LayoutInput {
    /** The price pane's width and height, and where it starts. */
    width: number;
    height: number;
    top?: number;
    priceToY(price: number): number;
    measure(text: string): number;
}

/**
 * One tag per line, right-aligned in the pane and centred on its price. Tags that would overlap
 * move down; tags pushed past the bottom edge move back up. Results keep the input order.
 */
export function layoutLines(lines: readonly OrderLine[], input: LayoutInput): LaidLine[] {
    const top = input.top ?? 0;
    const bottom = top + input.height;
    const placed = lines.map((line) => {
        const y = input.priceToY(line.price);
        const pinned = y < top ? ('top' as const) : y > bottom ? ('bottom' as const) : null;
        const texts = input.measure(line.label) + (line.value ? TAG_PAD + input.measure(line.value) : 0);
        const gripped = !!line.draggable && !pinned; // out of view it cannot be dragged
        const w = Math.ceil(texts) + TAG_PAD * 2 + (gripped ? GRIP_WIDTH + GRIP_GAP : 0) + (line.closable ? CLOSE_SIZE + 2 : 0);
        const tag = { x: Math.max(0, input.width - TAG_MARGIN - w), y: Math.min(Math.max(y - TAG_HEIGHT / 2, top), bottom - TAG_HEIGHT), w, h: TAG_HEIGHT };
        return { line, y, pinned, tag, grip: gripped ? { x: 0, y: 0, w: GRIP_WIDTH, h: GRIP_HEIGHT } : null, close: null as Rect | null };
    });
    const byHeight = [...placed].sort((a, b) => a.tag.y - b.tag.y);
    for (let i = 1; i < byHeight.length; i += 1) byHeight[i]!.tag.y = Math.max(byHeight[i]!.tag.y, byHeight[i - 1]!.tag.y + TAG_HEIGHT);
    for (let i = byHeight.length - 1; i >= 0; i -= 1) {
        const limit = i === byHeight.length - 1 ? bottom - TAG_HEIGHT : byHeight[i + 1]!.tag.y - TAG_HEIGHT;
        byHeight[i]!.tag.y = Math.min(byHeight[i]!.tag.y, limit);
    }
    for (const l of placed) {
        if (l.grip) Object.assign(l.grip, { x: l.tag.x + TAG_PAD, y: l.tag.y + (TAG_HEIGHT - GRIP_HEIGHT) / 2 });
        if (l.line.closable) l.close = { x: l.tag.x + l.tag.w - CLOSE_SIZE - 1, y: l.tag.y + (TAG_HEIGHT - CLOSE_SIZE) / 2, w: CLOSE_SIZE, h: CLOSE_SIZE };
    }
    return placed;
}

function within(r: Rect, x: number, y: number, pad: number): boolean {
    return x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad;
}

/**
 * What a press at (x, y) takes: a close button first, then a tag, then the nearest line. Where
 * two lines are as near, the draggable one wins. A pinned line only offers its close button.
 */
export function hitLine(laid: readonly LaidLine[], x: number, y: number, touch: boolean): { id: string; part: 'close' | 'line' } | null {
    const pad = touch ? (TOUCH_HIT - LINE_HIT) / 2 : 0;
    const close = laid.find((l) => l.close && within(l.close, x, y, pad));
    if (close) return { id: close.line.id, part: 'close' };
    const inView = laid.filter((l) => !l.pinned);
    const tag = inView.find((l) => within(l.tag, x, y, pad));
    if (tag) return { id: tag.line.id, part: 'line' };
    const reach = touch ? TOUCH_HIT : LINE_HIT;
    let best: LaidLine | null = null;
    let bestDistance = Infinity;
    for (const l of inView) {
        const distance = Math.abs(l.y - y);
        if (distance > reach) continue;
        if (distance < bestDistance || (distance === bestDistance && l.line.draggable && !best?.line.draggable)) {
            best = l;
            bestDistance = distance;
        }
    }
    return best ? { id: best.line.id, part: 'line' } : null;
}

/** `price` on the symbol's tick grid, without float noise; unchanged when the tick is unknown. */
export function snapPrice(price: number, mintick: number | undefined): number {
    if (!mintick || !(mintick > 0) || !Number.isFinite(price)) return price;
    return Number((Math.round(price / mintick) * mintick).toFixed(tickDecimals(mintick)));
}
