// The order lines on their own canvas over the drawings: shaded zones, price lines, tags and the
// price chips in the axis strip, and the pointer gestures that drag a line or close it.
import type { Unsubscribe } from '../../../core/util/types';
import type { VelaTheme } from '../../../core/options';
import type { OrderLine, OrderLineEvent, OrderLines, OrderLineTone } from '../../../core/orderLines/types';
import { withAlpha } from '../../../core/color';
import { WARNING } from '../../../core/palette';
import { tagTextColor } from '../chrome/contrast';
import { beginPlotFrame } from '../core/plotDirection';
import { CLOSE_SIZE, GRIP_GAP, TAG_HEIGHT, hitLine, layoutLines, snapPrice, type LaidLine, type Rect } from './layout';

const FONT_PX = 11;
const ZONE_ALPHA = 0.12;
/** The grip's dots: their radius, and how far the columns and rows sit from its middle. */
const GRIP_DOT = 1.2;
const GRIP_COLUMN = 1.75;
const GRIP_ROW = 4;

export interface OrderLinesDeps {
    /** Null while the price pane cannot be drawn on (collapsed, or no data yet). */
    priceToY(price: number): number | null;
    yToPrice(y: number): number | null;
    timeToX(time: number): number;
    /** The price pane: its width, height, and where it starts. */
    plot(): { width: number; height: number; top?: number };
    dpr(): number;
    theme(): VelaTheme;
    mintick(): number | undefined;
    formatPrice(price: number): string;
    requestPaint(): void;
}

export class OrderLinesLayer {
    private data: OrderLines = { lines: [], zones: [] };
    private readonly listeners = new Set<(e: OrderLineEvent) => void>();
    private measuring: CanvasRenderingContext2D | null = null;
    /** The line under a held press. `from` is its price at the press, `offset` line height minus pointer height; `price` stays null until the pointer moves. */
    private drag: { id: string; from: number; offset: number; price: number | null } | null = null;
    /** The × under a held press. */
    private closing: { id: string; touch: boolean } | null = null;

    constructor(private readonly deps: OrderLinesDeps) {}

    set(next: OrderLines): void {
        this.data = next;
        // The owner took the dragged line away: the gesture ends with nothing to report.
        if (this.drag && !next.lines.some((l) => l.id === this.drag!.id && l.draggable)) this.drag = null;
        this.deps.requestPaint();
    }

    /** Whether a press at (x, y) belongs to a line: its × or, when it can be dragged, itself. */
    claim(x: number, y: number, touch: boolean): boolean {
        return this.target(x, y, touch) !== null;
    }

    pointerDown(x: number, y: number, touch: boolean): void {
        const hit = this.target(x, y, touch);
        if (!hit) return;
        const { id } = hit.laid.line;
        if (hit.part === 'close') this.closing = { id, touch };
        else this.drag = { id, from: hit.laid.line.price, offset: hit.laid.y - y, price: null };
    }

    pointerMove(_x: number, y: number): void {
        const drag = this.drag;
        if (!drag) return;
        const { height, top = 0 } = this.deps.plot();
        const raw = this.deps.yToPrice(Math.min(Math.max(y + drag.offset, top), top + height));
        if (raw === null || !Number.isFinite(raw)) return;
        const price = snapPrice(raw, this.deps.mintick());
        drag.price = price;
        this.deps.requestPaint();
        this.emit({ kind: 'drag', id: drag.id, price });
    }

    pointerUp(x: number, y: number): void {
        const { drag, closing } = this;
        this.drag = null;
        this.closing = null;
        if (closing) {
            const hit = this.target(x, y, closing.touch);
            if (hit?.part === 'close' && hit.laid.line.id === closing.id) this.emit({ kind: 'close', id: closing.id });
        } else if (drag && drag.price !== null) {
            this.deps.requestPaint(); // back to the owner's price unless it takes the new one
            this.emit({ kind: 'drop', id: drag.id, price: drag.price });
        }
    }

    /**
     * Abandon the held press; nothing is dropped or closed. A drag already reported ends with one
     * more `drag` at the price it started from, so an owner that followed it goes back. True when
     * there was a press.
     */
    cancel(): boolean {
        const { drag, closing } = this;
        this.drag = null;
        this.closing = null;
        if (!drag && !closing) return false;
        this.deps.requestPaint();
        if (drag && drag.price !== null) this.emit({ kind: 'drag', id: drag.id, price: drag.from });
        return true;
    }

    cursorAt(x: number, y: number): 'ns-resize' | 'pointer' | null {
        const hit = this.target(x, y, false);
        return hit ? (hit.part === 'close' ? 'pointer' : 'ns-resize') : null;
    }

    subscribe(cb: (e: OrderLineEvent) => void): Unsubscribe {
        this.listeners.add(cb);
        return () => void this.listeners.delete(cb);
    }

    /** The tags as they stand now; empty while the price pane is hidden. */
    layout(): readonly LaidLine[] {
        const { width, height, top = 0 } = this.deps.plot();
        const lines = this.shownLines();
        if (!lines.length || height <= 0 || this.deps.priceToY(lines[0]!.price) === null) return [];
        return layoutLines(lines, { width, height, top, priceToY: (p) => this.deps.priceToY(p)!, measure: (t) => this.measure(t) });
    }

    /** The lines as drawn: the dragged one at the price under the pointer. */
    private shownLines(): readonly OrderLine[] {
        const drag = this.drag;
        if (!drag || drag.price === null) return this.data.lines;
        return this.data.lines.map((l) => (l.id === drag.id ? { ...l, price: drag.price! } : l));
    }

    /** What a press at (x, y) would act on, inside the price pane: the axis strip keeps its own drag. */
    private target(x: number, y: number, touch: boolean): { laid: LaidLine; part: 'close' | 'line' } | null {
        const { width, height, top = 0 } = this.deps.plot();
        if (x < 0 || x > width || y < top || y > top + height) return null;
        const all = this.layout();
        const hit = hitLine(all, x, y, touch);
        if (!hit) return null;
        const laid = all.find((l) => l.line.id === hit.id)!;
        return hit.part === 'close' || laid.line.draggable ? { laid, part: hit.part } : null;
    }

    private emit(event: OrderLineEvent): void {
        for (const cb of [...this.listeners]) cb(event);
    }

    render(ctx: CanvasRenderingContext2D): void {
        const dpr = this.deps.dpr();
        beginPlotFrame(ctx, dpr);
        ctx.clearRect(0, 0, ctx.canvas.width / dpr, ctx.canvas.height / dpr);
        const theme = this.deps.theme();
        ctx.font = this.font();
        this.renderZones(ctx, theme);
        const laid = this.layout();
        const { width } = this.deps.plot();
        for (const l of laid) this.renderLine(ctx, theme, l, width);
        for (const l of laid) this.renderTag(ctx, theme, l, width);
    }

    private renderZones(ctx: CanvasRenderingContext2D, theme: VelaTheme): void {
        const { width, height, top = 0 } = this.deps.plot();
        const clampY = (y: number): number => Math.min(Math.max(y, top), top + height);
        for (const zone of this.data.zones) {
            const a = this.deps.priceToY(zone.from);
            const b = this.deps.priceToY(zone.to);
            if (a === null || b === null) continue;
            const x = Math.min(Math.max(this.deps.timeToX(zone.startTime), 0), width);
            const y0 = clampY(Math.min(a, b));
            const y1 = clampY(Math.max(a, b));
            if (width - x <= 0 || y1 - y0 <= 0) continue;
            ctx.fillStyle = withAlpha(this.color(zone.tone, theme), ZONE_ALPHA);
            ctx.fillRect(x, y0, width - x, y1 - y0);
        }
    }

    private renderLine(ctx: CanvasRenderingContext2D, theme: VelaTheme, l: LaidLine, width: number): void {
        if (l.pinned) return;
        const y = Math.round(l.y) + 0.5;
        ctx.strokeStyle = this.color(l.line.tone, theme);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
    }

    private renderTag(ctx: CanvasRenderingContext2D, theme: VelaTheme, l: LaidLine, width: number): void {
        const color = this.color(l.line.tone, theme);
        const text = tagTextColor(color, theme.background);
        const { tag, close, line } = l;
        const middle = tag.y + TAG_HEIGHT / 2;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.roundRect(tag.x, tag.y, tag.w, tag.h, 3);
        ctx.fill();
        ctx.fillStyle = text;
        const start = l.grip ? this.renderGrip(ctx, l.grip, text) : tag.x + 6;
        ctx.fillText(line.label, start, middle);
        if (line.value) ctx.fillText(line.value, start + 6 + this.measure(line.label), middle);
        if (close) {
            ctx.strokeStyle = withAlpha(text, 0.35);
            ctx.beginPath();
            ctx.moveTo(close.x - 0.5, tag.y + 3);
            ctx.lineTo(close.x - 0.5, tag.y + tag.h - 3);
            ctx.stroke();
            ctx.textAlign = 'center';
            ctx.fillText('×', close.x + CLOSE_SIZE / 2, middle);
        }
        // The price chip in the axis strip, level with the tag so two chips never cover each other.
        const price = this.deps.formatPrice(line.price);
        const w = this.measure(price) + 8;
        ctx.fillStyle = color;
        ctx.fillRect(width + 1, tag.y + 1, w, tag.h - 2);
        ctx.fillStyle = text;
        ctx.textAlign = 'center';
        ctx.fillText(price, width + 1 + w / 2, middle);
        ctx.textAlign = 'start';
    }

    /** Two columns of three dots, the mark of a drag handle. Returns where the tag's text starts. */
    private renderGrip(ctx: CanvasRenderingContext2D, { x, y, w, h }: Rect, color: string): number {
        ctx.fillStyle = color;
        ctx.beginPath();
        for (const dx of [-GRIP_COLUMN, GRIP_COLUMN]) {
            for (const dy of [-GRIP_ROW, 0, GRIP_ROW]) {
                const cx = x + w / 2 + dx;
                const cy = y + h / 2 + dy;
                ctx.moveTo(cx + GRIP_DOT, cy); // each dot its own shape, with no stroke joining them
                ctx.arc(cx, cy, GRIP_DOT, 0, Math.PI * 2);
            }
        }
        ctx.fill();
        return x + w + GRIP_GAP;
    }

    private color(tone: OrderLineTone, theme: VelaTheme): string {
        return tone === 'positive' ? theme.upColor : tone === 'negative' ? theme.downColor : tone === 'danger' ? WARNING : theme.textColor; // danger: neither a gain nor an ordinary loss
    }

    private font(): string {
        return `${FONT_PX}px ${this.deps.theme().fontFamily}`;
    }

    /** Text width in the tag font; an estimate where no canvas can measure. */
    private measure(text: string): number {
        this.measuring ??= document.createElement('canvas').getContext('2d');
        if (!this.measuring) return text.length * 6.5;
        this.measuring.font = this.font();
        return this.measuring.measureText(text).width;
    }
}
