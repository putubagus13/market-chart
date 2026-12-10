import type { Unsubscribe } from '../util/types';
import type { IChartRenderer } from '../ports/IChartRenderer';
import type { TypedEventBus } from '../events/EventBus';
import type { VelaEventMap } from '../events/types';
import type { OrderLine, OrderLineTone, OrderLines, OrderZone } from './types';

const TONES: ReadonlySet<OrderLineTone> = new Set(['neutral', 'positive', 'negative', 'danger']);

/**
 * Renderer-agnostic owner of the order lines (backs `chart.orderLines`). Holds what the host
 * set, pushes it through the renderer's optional `setOrderLines` seam, and re-emits what the
 * user does to a line. Inert on a renderer without the `orderLines` capability.
 */
export class OrderLinesController {
    private current: OrderLines = { lines: [], zones: [] };
    private readonly enabled: boolean;
    private readonly subs: Unsubscribe[] = [];

    constructor(
        private readonly renderer: IChartRenderer,
        events: TypedEventBus<VelaEventMap>,
    ) {
        this.enabled = !!renderer.capabilities.orderLines && typeof renderer.setOrderLines === 'function';
        if (this.enabled && renderer.onOrderLine) {
            this.subs.push(
                renderer.onOrderLine((e) => {
                    if (e.kind === 'close') events.emit('orderLine:close', { id: e.id });
                    else events.emit(e.kind === 'drag' ? 'orderLine:drag' : 'orderLine:drop', { id: e.id, price: e.price });
                }),
            );
        }
    }

    /** Whether the active renderer paints order lines. */
    get supported(): boolean {
        return this.enabled;
    }

    /** Replace every line and zone. A malformed set is refused whole: the lines shown stay. */
    set(next: { lines: readonly OrderLine[]; zones?: readonly OrderZone[] }): void {
        const lines = unique(next.lines.map(validateLine));
        const zones = unique((next.zones ?? []).map(validateZone));
        this.current = { lines, zones };
        this.sync();
    }

    clear(): void {
        if (!this.current.lines.length && !this.current.zones.length) return;
        this.current = { lines: [], zones: [] };
        this.sync();
    }

    destroy(): void {
        for (const unsub of this.subs) unsub();
        this.subs.length = 0;
    }

    private sync(): void {
        if (this.enabled) this.renderer.setOrderLines!(this.current);
    }
}

function fail(message: string): never {
    throw new Error(`[vela] orderLines: ${message}`);
}

/** The shape both lines and zones share. */
function validate(item: { id: string; tone: OrderLineTone }): void {
    if (!item || typeof item !== 'object') fail('a line or zone must be an object');
    if (typeof item.id !== 'string' || item.id.length === 0) fail('`id` must be a non-empty string');
    if (!TONES.has(item.tone)) fail(`"${item.id}" has an unknown \`tone\``);
}

function validateLine(line: OrderLine): OrderLine {
    validate(line);
    if (!Number.isFinite(line.price)) fail(`line "${line.id}" needs a finite \`price\``);
    if (typeof line.label !== 'string') fail(`line "${line.id}" needs a string \`label\``);
    return { ...line };
}

function validateZone(zone: OrderZone): OrderZone {
    validate(zone);
    if (![zone.from, zone.to, zone.startTime].every(Number.isFinite)) fail(`zone "${zone.id}" needs finite \`from\`, \`to\` and \`startTime\``);
    return { ...zone };
}

function unique<T extends { id: string }>(items: T[]): T[] {
    const seen = new Set<string>();
    for (const { id } of items) {
        if (seen.has(id)) fail(`the id "${id}" is repeated`);
        seen.add(id);
    }
    return items;
}
