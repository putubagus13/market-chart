// @vitest-environment jsdom
// Order lines in the native renderer: where the tags go, what a press hits, how a price snaps to
// the tick, the painting of the layer on its own canvas, and dragging or closing a line.
import { describe, it, expect, afterEach, vi } from 'vitest';

(globalThis as { CSS?: unknown }).CSS ??= { escape: (v: string) => v };
// A screenshot also rasterizes the legend's icons, which jsdom has no paths for.
(globalThis as { Path2D?: unknown }).Path2D ??= class {};
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
};

import { Vela } from '../src/index';
import { DARK_THEME } from '../src/core/theme';
import type { OrderLine, OrderLineEvent } from '../src/core/orderLines/types';
import { TAG_HEIGHT, hitLine, layoutLines, snapPrice, type LaidLine } from '../src/renderers/native/orderLines/layout';
import { OrderLinesLayer, type OrderLinesDeps } from '../src/renderers/native/orderLines/OrderLinesLayer';
import { installCanvasStandIn, painted } from './support/canvas-stand-in';

const line = (id: string, price: number, extra: Partial<OrderLine> = {}): OrderLine => ({ id, price, tone: 'neutral', label: id, ...extra });
const input = { width: 800, height: 400, priceToY: (p: number) => 400 - (p - 90) * 20, measure: (t: string) => t.length * 7 };
const apart = (a: LaidLine, b: LaidLine): boolean => a.tag.y + a.tag.h <= b.tag.y || b.tag.y + b.tag.h <= a.tag.y;

describe('order line layout', () => {
    it('keeps the tags of two lines at one price apart, and the draggable one grabbable', () => {
        const laid = layoutLines([line('entry', 100), line('sl', 100, { draggable: true })], input);
        const [a, b] = laid;
        expect(apart(a!, b!)).toBe(true);
        expect(hitLine(laid, b!.tag.x + 2, b!.tag.y + 2, false)).toEqual({ id: 'sl', part: 'line' });
        expect(hitLine(laid, 100, 200, false)?.id).toBe('sl');
    });

    it('keeps tags stacked against the bottom edge inside the plot and apart', () => {
        const laid = layoutLines([line('a', 90.1), line('b', 90.1), line('c', 90.2)], input);
        for (const l of laid) expect(l.tag.y >= 0 && l.tag.y + l.tag.h <= 400).toBe(true);
        for (const [i, a] of laid.entries()) for (const b of laid.slice(i + 1)) expect(apart(a, b)).toBe(true);
    });

    it('right-aligns tags inside the plot, wide enough for the label, the value and the close button', () => {
        const [plain, full] = layoutLines([line('entry', 100), line('target', 105, { value: '+$40', closable: true })], input);
        expect(full!.tag.x + full!.tag.w).toBeLessThanOrEqual(800);
        expect(plain!.tag.x + plain!.tag.w).toBe(full!.tag.x + full!.tag.w);
        expect(full!.tag.w).toBeGreaterThan(plain!.tag.w);
        expect(full!.tag.h).toBe(TAG_HEIGHT);
        expect(full!.close!.x + full!.close!.w).toBeLessThanOrEqual(full!.tag.x + full!.tag.w);
        expect(plain!.close).toBeNull();
    });

    it('gives a grip to the tag of a line that can be dragged, and to no other', () => {
        const [fixed, free] = layoutLines([line('sl', 98), line('sl', 102, { draggable: true })], input);
        expect(fixed!.grip).toBeNull();
        expect(free!.tag.w).toBeGreaterThan(fixed!.tag.w);
        const { grip, tag } = free!;
        expect(grip!.x > tag.x && grip!.x + grip!.w < tag.x + tag.w).toBe(true);
        expect(grip!.y >= tag.y && grip!.y + grip!.h <= tag.y + tag.h).toBe(true);
        expect(hitLine([free!], grip!.x + 1, grip!.y + 1, false)).toEqual({ id: 'sl', part: 'line' });
        // Out of view it cannot be dragged, so it offers no grip.
        expect(layoutLines([line('tp', 120, { draggable: true })], input)[0]!.grip).toBeNull();
    });

    it('pins a line out of view and does not let it be dragged', () => {
        const [l] = layoutLines([line('tp', 120, { draggable: true, closable: true })], input);
        expect(l!.pinned).toBe('top');
        expect(hitLine([l!], l!.tag.x + 2, l!.tag.y + 2, false)).toBeNull();
        expect(hitLine([l!], l!.close!.x + 2, l!.close!.y + 2, false)?.part).toBe('close');
        expect(layoutLines([line('sl', 60)], input)[0]!.pinned).toBe('bottom');
    });

    it('gives a finger a larger hit area than a mouse', () => {
        const laid = layoutLines([line('sl', 100, { draggable: true })], input);
        expect(hitLine(laid, 100, 210, false)).toBeNull();
        expect(hitLine(laid, 100, 210, true)).toEqual({ id: 'sl', part: 'line' });
    });

    it('works on a price pane that does not start at the top of the plot', () => {
        const [l] = layoutLines([line('sl', 100, { draggable: true })], { ...input, top: 150, priceToY: (p: number) => 150 + input.priceToY(p) });
        expect(l!.pinned).toBeNull();
        expect(l!.y).toBe(350);
        expect(hitLine([l!], 100, 350, false)?.id).toBe('sl');
    });
});

describe('snapPrice', () => {
    it('snaps to the tick without float noise', () => {
        expect(snapPrice(101.237, 0.01)).toBe(101.24);
        expect(snapPrice(0.000012345678, 1e-8)).toBe(0.00001235);
        expect(snapPrice(61090.84, 0.01)).toBe(61090.84);
        expect(snapPrice(103, 5)).toBe(105);
        expect(snapPrice(5.5, undefined)).toBe(5.5);
        expect(snapPrice(5.5, 0)).toBe(5.5);
    });
});

describe('the order lines layer', () => {
    let restore: (() => void) | null = null;
    afterEach(() => {
        restore?.();
        restore = null;
        painted.length = 0;
        document.body.replaceChildren();
    });

    function layer(overrides: Partial<OrderLinesDeps> = {}) {
        restore = installCanvasStandIn();
        const canvas = document.createElement('canvas');
        canvas.width = 860;
        canvas.height = 400;
        const ctx = canvas.getContext('2d')!;
        const rects: number[][] = [];
        ctx.fillRect = (x: number, y: number, w: number, h: number) => void rects.push([x, y, w, h]);
        const requestPaint = vi.fn();
        const lines = new OrderLinesLayer({
            priceToY: input.priceToY,
            yToPrice: (y) => 90 + (400 - y) / 20,
            timeToX: () => 300,
            plot: () => ({ width: 800, height: 400 }),
            dpr: () => 1,
            theme: () => DARK_THEME,
            mintick: () => 0.01,
            formatPrice: (p) => p.toFixed(2),
            requestPaint,
            ...overrides,
        });
        const texts = (): string[] => painted.map((p) => p.text);
        return { lines, ctx, rects, texts, requestPaint };
    }

    it("paints each line's tag in the plot and its price in the axis strip", () => {
        const { lines, ctx, texts, requestPaint } = layer();
        lines.set({ lines: [line('sl', 98, { label: 'Stop', value: '-$12', closable: true })], zones: [] });
        expect(requestPaint).toHaveBeenCalled();
        lines.render(ctx);
        expect(texts()).toEqual(expect.arrayContaining(['Stop', '-$12', '×', '98.00']));
        expect(painted.find((p) => p.text === 'Stop')!.x).toBeLessThan(800);
        expect(painted.find((p) => p.text === '98.00')!.x).toBeGreaterThan(800);
    });

    it('draws the grip of a draggable line before its label', () => {
        const { lines, ctx } = layer();
        const dots: [number, number][] = [];
        ctx.arc = (x: number, y: number) => void dots.push([x, y]);
        lines.set({ lines: [line('sl', 98, { label: 'Stop', draggable: true })], zones: [] });
        lines.render(ctx);
        const grip = lines.layout()[0]!.grip!;
        expect(dots).toHaveLength(6); // two columns of three dots, the mark of a drag handle
        expect(new Set(dots.map(([x]) => x)).size).toBe(2);
        expect(new Set(dots.map(([, y]) => y)).size).toBe(3);
        for (const [x, y] of dots) expect(x > grip.x && x < grip.x + grip.w && y > grip.y && y < grip.y + grip.h).toBe(true);
        expect(painted.find((p) => p.text === 'Stop')!.x).toBeGreaterThan(grip.x + grip.w);
    });

    it('shades a zone between its prices from its start time to the right edge', () => {
        const { lines, ctx, rects } = layer();
        lines.set({ lines: [], zones: [{ id: 'reward', from: 100, to: 105, startTime: 0, tone: 'positive' }] });
        lines.render(ctx);
        expect(rects).toEqual([[300, 100, 500, 100]]);
    });

    it('paints nothing while the price pane is hidden', () => {
        const { lines, ctx, rects, texts } = layer({ priceToY: () => null });
        lines.set({ lines: [line('sl', 98)], zones: [{ id: 'z', from: 1, to: 2, startTime: 0, tone: 'neutral' }] });
        lines.render(ctx);
        expect(texts()).toEqual([]);
        expect(rects).toEqual([]);
        expect(lines.layout()).toEqual([]);
    });

    it('paints on its own canvas in a chart, and that canvas is part of a screenshot', async () => {
        restore = installCanvasStandIn();
        const drawn: unknown[] = [];
        const getContext = HTMLCanvasElement.prototype.getContext as (this: HTMLCanvasElement, kind: string) => CanvasRenderingContext2D | null;
        HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string) {
            const ctx = getContext.call(this, kind);
            if (ctx) ctx.drawImage = ((source: unknown) => void drawn.push(source)) as CanvasRenderingContext2D['drawImage'];
            return ctx;
        } as typeof HTMLCanvasElement.prototype.getContext;
        const host = document.createElement('div');
        document.body.append(host);
        const bars = Array.from({ length: 20 }, (_, i) => ({ time: i * 3_600_000, open: 100, high: 101, low: 99, close: 100, volume: 1 }));
        const chart = new Vela(host, { data: bars, live: false, volume: false }, { engines: [] });
        await chart.ready();
        expect(chart.orderLines.supported).toBe(true);
        chart.orderLines.set({ lines: [line('sl', 100, { label: 'My stop' })] });
        painted.length = 0;
        chart.renderer.screenshotCanvas();
        const label = painted.find((p) => p.text === 'My stop');
        expect(label).toBeDefined();
        expect(drawn).toContain(label!.canvas);
        chart.destroy();
    });
});

describe('dragging and closing an order line', () => {
    let restore: (() => void) | null = null;
    afterEach(() => {
        restore?.();
        restore = null;
    });

    function setup(overrides: Partial<OrderLinesDeps> = {}) {
        restore = installCanvasStandIn(); // tags are measured to know where they are
        const events: OrderLineEvent[] = [];
        const requestPaint = vi.fn();
        const layer = new OrderLinesLayer({
            priceToY: input.priceToY,
            yToPrice: (y) => 90 + (400 - y) / 20,
            timeToX: () => 300,
            plot: () => ({ width: 800, height: 400 }),
            dpr: () => 1,
            theme: () => DARK_THEME,
            mintick: () => 0.01,
            formatPrice: (p) => p.toFixed(2),
            requestPaint,
            ...overrides,
        });
        layer.subscribe((e) => events.push(e));
        const last = (): OrderLineEvent | undefined => events[events.length - 1];
        const stop = (extra: Partial<OrderLine> = {}) => layer.set({ lines: [line('sl', 100, { draggable: true, ...extra })], zones: [] });
        return { layer, events, last, stop, requestPaint };
    }

    it('reports drag and drop at snapped prices, then returns to the owner price', () => {
        const { layer, last, stop } = setup();
        stop();
        layer.pointerDown(100, 200, false);
        layer.pointerMove(100, 213.6);
        expect(last()).toEqual({ kind: 'drag', id: 'sl', price: 99.32 });
        expect(layer.layout()[0]!.y).toBeCloseTo(213.6, 6); // the line follows while held
        layer.pointerUp(100, 213.6);
        expect(last()).toEqual({ kind: 'drop', id: 'sl', price: 99.32 });
        expect(layer.layout()[0]!.y).toBe(200);
    });

    it('keeps the distance to the pointer, so a tag moved aside does not jump its line', () => {
        const { layer, last } = setup();
        layer.set({ lines: [line('entry', 100), line('sl', 100, { draggable: true })], zones: [] });
        const tag = layer.layout()[1]!.tag;
        const [x, y] = [tag.x + 2, tag.y + tag.h / 2];
        expect(y).not.toBe(200);
        layer.pointerDown(x, y, false);
        layer.pointerMove(x, y + 20);
        expect(last()).toEqual({ kind: 'drag', id: 'sl', price: 99 });
    });

    it('drops nothing for a press that never moves', () => {
        const { layer, events, stop } = setup();
        stop();
        layer.pointerDown(100, 203, false);
        layer.pointerUp(100, 203);
        expect(events).toEqual([]);
    });

    it('stays inside the price pane while dragged past its edge', () => {
        const { layer, last, stop } = setup();
        stop();
        layer.pointerDown(100, 200, false);
        layer.pointerMove(100, -80);
        expect(last()).toEqual({ kind: 'drag', id: 'sl', price: 110 });
    });

    it('drops nothing when the dragged line leaves the set', () => {
        const { layer, events, stop } = setup();
        stop();
        layer.pointerDown(100, 200, false);
        layer.pointerMove(100, 220);
        layer.set({ lines: [], zones: [] });
        layer.pointerMove(100, 240);
        layer.pointerUp(100, 240);
        expect(events.map((e) => e.kind)).toEqual(['drag']);
    });

    it('cancels without a drop, handing back the price the drag started from', () => {
        const { layer, events, last, stop, requestPaint } = setup();
        stop();
        layer.pointerDown(100, 200, false);
        layer.pointerMove(100, 220);
        requestPaint.mockClear();
        expect(layer.cancel()).toBe(true);
        // An owner that followed the drag goes back too.
        expect(last()).toEqual({ kind: 'drag', id: 'sl', price: 100 });
        expect(requestPaint).toHaveBeenCalled();
        expect(layer.layout()[0]!.y).toBe(200);
        layer.pointerUp(100, 220);
        expect(events.map((e) => e.kind)).toEqual(['drag', 'drag']);
        expect(layer.cancel()).toBe(false);
    });

    it('reports nothing when a press that never moved is cancelled', () => {
        const { layer, events, stop } = setup();
        stop();
        layer.pointerDown(100, 200, false);
        expect(layer.cancel()).toBe(true);
        expect(events).toEqual([]);
    });

    it('fires close from the × and never drags it', () => {
        const { layer, events, stop } = setup();
        stop({ closable: true });
        const c = layer.layout()[0]!.close!;
        layer.pointerDown(c.x + 2, c.y + 2, false);
        layer.pointerMove(c.x + 2, c.y + 4);
        layer.pointerUp(c.x + 2, c.y + 4);
        expect(events).toEqual([{ kind: 'close', id: 'sl' }]);
    });

    it('does not close when the press is released off the ×', () => {
        const { layer, events, stop } = setup();
        stop({ closable: true });
        const c = layer.layout()[0]!.close!;
        layer.pointerDown(c.x + 2, c.y + 2, false);
        layer.pointerUp(c.x - 60, c.y + 2);
        expect(events).toEqual([]);
    });

    it('claims a press only where it can act, and only inside the price pane', () => {
        const { layer } = setup();
        layer.set({ lines: [line('entry', 105), line('sl', 100, { draggable: true }), line('note', 95, { closable: true })], zones: [] });
        expect(layer.claim(100, 200, false)).toBe(true);
        expect(layer.claim(100, 100, false)).toBe(false); // a fixed line leaves the press to the chart
        const c = layer.layout()[2]!.close!;
        expect(layer.claim(c.x + 2, c.y + 2, false)).toBe(true);
        expect(layer.claim(820, 200, false)).toBe(false); // the price axis keeps its own drag
        expect(layer.claim(100, 450, false)).toBe(false);
    });

    it('shows a resize cursor over a draggable line and a pointer over the ×', () => {
        const { layer, stop } = setup();
        stop({ closable: true });
        const c = layer.layout()[0]!.close!;
        expect(layer.cursorAt(100, 200)).toBe('ns-resize');
        expect(layer.cursorAt(c.x + 2, c.y + 2)).toBe('pointer');
        expect(layer.cursorAt(100, 100)).toBeNull();
    });
});

describe('order lines under the pointer in a chart', () => {
    let restore: (() => void) | null = null;
    afterEach(() => {
        restore?.();
        restore = null;
        painted.length = 0;
        document.body.replaceChildren();
    });

    async function setup() {
        restore = installCanvasStandIn();
        const host = document.createElement('div');
        document.body.append(host);
        const bars = Array.from({ length: 20 }, (_, i) => ({ time: i * 3_600_000, open: 100, high: 101, low: 99, close: 100, volume: 1 }));
        const chart = new Vela(host, { data: bars, live: false, volume: false }, { engines: [] });
        await chart.ready();
        chart.orderLines.set({ lines: [line('sl', 100, { label: 'My stop', draggable: true })] });
        painted.length = 0;
        chart.renderer.screenshotCanvas();
        const label = painted.find((p) => p.text === 'My stop')!;
        const events: string[] = [];
        chart.on('orderLine:drag', () => events.push('drag'));
        chart.on('orderLine:drop', () => events.push('drop'));
        const target = (chart as unknown as { rendererPort: { dataCanvas: HTMLCanvasElement } }).rendererPort.dataCanvas;
        const fire = (type: string, y: number): void => {
            const e = new MouseEvent(type, { bubbles: true, button: 0, clientX: label.x + 2, clientY: y });
            Object.defineProperties(e, { pointerId: { value: 1 }, pointerType: { value: 'mouse' } });
            target.dispatchEvent(e);
        };
        const drag = (): void => {
            fire('pointerdown', label.y);
            fire('pointermove', label.y + 30);
            fire('pointerup', label.y + 30);
        };
        return { chart, events, drag };
    }

    it('drags a line with the mouse', async () => {
        const { chart, events, drag } = await setup();
        drag();
        expect(events).toEqual(['drag', 'drop']);
        chart.destroy();
    });

    it('leaves the press to an armed drawing tool', async () => {
        const { chart, events, drag } = await setup();
        chart.drawings.setTool('hline');
        drag();
        expect(events).toEqual([]);
        chart.destroy();
    });

    it('stands aside while the chart asks for a point', async () => {
        const { chart, events, drag } = await setup();
        chart.renderer.set({ drawingsInteractive: false });
        drag();
        expect(events).toEqual([]);
        chart.destroy();
    });
});
