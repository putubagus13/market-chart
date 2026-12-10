// The order-line model (src/core/orderLines/OrderLinesController) and its facade
// (src/core/OrderLinesControl): the push to the renderer, the re-emitted drag, drop and close,
// what is refused, and the inert path on a renderer without the capability.
import { describe, it, expect } from 'vitest';
import { TypedEventBus } from '../src/core/events/EventBus';
import type { VelaEventMap } from '../src/core/events/types';
import { OrderLinesController } from '../src/core/orderLines/OrderLinesController';
import { OrderLinesControl } from '../src/core/OrderLinesControl';
import type { OrderLine, OrderLineEvent, OrderLines, OrderZone } from '../src/core/orderLines/types';
import type { IChartRenderer } from '../src/core/ports/IChartRenderer';

function fakeRenderer(opts: { capable?: boolean } = {}) {
    const capable = opts.capable !== false;
    const pushes: OrderLines[] = [];
    let cb: ((e: OrderLineEvent) => void) | null = null;
    const renderer = {
        name: 'fake',
        capabilities: { orderLines: capable },
        setOrderLines: capable ? (next: OrderLines) => pushes.push(next) : undefined,
        onOrderLine: capable
            ? (f: (e: OrderLineEvent) => void) => {
                  cb = f;
                  return () => {
                      cb = null;
                  };
              }
            : undefined,
    } as unknown as IChartRenderer;
    return { renderer, pushes, fire: (e: OrderLineEvent) => cb?.(e), subscribed: () => cb !== null };
}

function setup(opts: { capable?: boolean } = {}) {
    const fake = fakeRenderer(opts);
    const events = new TypedEventBus<VelaEventMap>();
    const seen: Array<[string, unknown]> = [];
    events.on('orderLine:drag', (e) => seen.push(['drag', e]));
    events.on('orderLine:drop', (e) => seen.push(['drop', e]));
    events.on('orderLine:close', (e) => seen.push(['close', e]));
    const model = new OrderLinesController(fake.renderer, events);
    return { ...fake, model, ctrl: new OrderLinesControl(model), seen };
}

const line = (id: string, price: number, extra: Partial<OrderLine> = {}): OrderLine => ({ id, price, tone: 'neutral', label: id, ...extra });
const zone = (id: string, extra: Partial<OrderZone> = {}): OrderZone => ({ id, from: 100, to: 105, startTime: 0, tone: 'positive', ...extra });

const last = (pushes: OrderLines[]): OrderLines => pushes[pushes.length - 1]!;

describe('order lines', () => {
    it('pushes lines and zones to a capable renderer', () => {
        const { ctrl, pushes } = setup();
        expect(ctrl.supported).toBe(true);
        ctrl.set({ lines: [line('sl', 98)] });
        expect(last(pushes)).toEqual({ lines: [line('sl', 98)], zones: [] });
        ctrl.set({ lines: [line('tp', 105)], zones: [zone('reward')] });
        expect(last(pushes)).toEqual({ lines: [line('tp', 105)], zones: [zone('reward')] });
        ctrl.clear();
        expect(last(pushes)).toEqual({ lines: [], zones: [] });
    });

    it('keeps its own copy, so changing the host object afterwards changes nothing', () => {
        const { ctrl, pushes } = setup();
        const mine = line('sl', 98);
        ctrl.set({ lines: [mine] });
        mine.price = 1;
        expect(last(pushes).lines[0]!.price).toBe(98);
    });

    it("re-emits the renderer's drag, drop and close", () => {
        const { fire, seen } = setup();
        fire({ kind: 'drag', id: 'sl', price: 98.5 });
        fire({ kind: 'drop', id: 'sl', price: 99 });
        fire({ kind: 'close', id: 'entry' });
        expect(seen).toEqual([
            ['drag', { id: 'sl', price: 98.5 }],
            ['drop', { id: 'sl', price: 99 }],
            ['close', { id: 'entry' }],
        ]);
    });

    it('stops listening to the renderer once destroyed', () => {
        const { model, subscribed } = setup();
        expect(subscribed()).toBe(true);
        model.destroy();
        expect(subscribed()).toBe(false);
    });

    it('is inert on a renderer without the capability', () => {
        const { ctrl, pushes } = setup({ capable: false });
        expect(ctrl.supported).toBe(false);
        expect(() => ctrl.set({ lines: [line('a', 1)] }).clear()).not.toThrow();
        expect(pushes).toEqual([]);
    });

    it('rejects a price that is not finite and a repeated id, and keeps the lines it had', () => {
        const { ctrl, pushes } = setup();
        ctrl.set({ lines: [line('sl', 98)] });
        expect(() => ctrl.set({ lines: [line('a', NaN)] })).toThrow('[vela] orderLines');
        expect(() => ctrl.set({ lines: [line('a', 1), line('a', 2)] })).toThrow('[vela] orderLines');
        expect(() => ctrl.set({ lines: [line('', 1)] })).toThrow('[vela] orderLines');
        expect(() => ctrl.set({ lines: [], zones: [zone('z', { to: Infinity })] })).toThrow('[vela] orderLines');
        expect(() => ctrl.set({ lines: [], zones: [zone('z'), zone('z')] })).toThrow('[vela] orderLines');
        expect(pushes).toHaveLength(1);
    });
});
