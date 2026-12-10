import type { OrderLinesController } from './orderLines/OrderLinesController';
import type { OrderLine, OrderZone } from './orderLines/types';

/**
 * The chart's order-line surface (`chart.orderLines`): horizontal price levels with tags, the
 * way a trading ticket shows an entry, a stop and a target, plus shaded zones between prices.
 * Lines are DATA, not drawings: they are not listed, saved or undone, and the chart never
 * changes them. Dragging is controlled — the chart reports `orderLine:drag` and
 * `orderLine:drop` (and `orderLine:close`), and the line goes back to its price unless the
 * host sets the lines again. Set them again after `market:changed` too. On a renderer
 * without the `orderLines` capability nothing paints (`supported` reports it).
 */
export class OrderLinesControl {
    constructor(private readonly ctrl: OrderLinesController) {}

    /** Whether the active renderer paints order lines. */
    get supported(): boolean {
        return this.ctrl.supported;
    }

    /** Replace every line and zone. */
    set(next: { lines: readonly OrderLine[]; zones?: readonly OrderZone[] }): this {
        this.ctrl.set(next);
        return this;
    }

    clear(): this {
        this.ctrl.clear();
        return this;
    }
}
