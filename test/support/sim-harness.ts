// Shared fakes for the trade simulator's tests: a chart that keeps its drawings and order lines, a
// replay standing on the last of twenty hourly bars, and the panel (or the bare session) on top.
import { TradingSimView, evidenceOf, methodsOf } from '../../src/widget/trading-sim/sim-panel';
import { SimSession, type SessionOptions } from '../../src/widget/trading-sim/sim-session';
import { MemoryEvidenceStore, type EvidenceStore } from '../../src/widget/trading-sim/evidence-store';
import { SimulationEngine } from '../../src/widget/trading-sim/sim-engine';
import { PipSizes } from '../../src/widget/trading-sim/pip-sizes';
import type { WidgetContext } from '../../src/widget/contributions';
import type { Vela } from '../../src/Vela';
import { createTranslator } from '../../src/plugin';
import { OrderLinesController } from '../../src/core/orderLines/OrderLinesController';
import { TypedEventBus } from '../../src/core/events/EventBus';
import type { IChartRenderer } from '../../src/core/ports/IChartRenderer';
import type { OrderLine, OrderLines, OrderZone } from '../../src/core/orderLines/types';

(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
};

export const HOUR = 3_600_000;
export const bars = Array.from({ length: 20 }, (_, i) => ({ time: i * HOUR, open: 100, high: 101, low: 99, close: 100 + i * 0.1, volume: 1 }));

export type Anchors = Array<{ time: number; price: number }>;

export function makeFakeChart(providerBars: typeof bars = bars) {
    const drawings: Array<{ id: string; anchors: Anchors; locked: boolean }> = [];
    const chartHandlers = new Map<string, Set<(payload: never) => void>>();
    // The order lines the chart shows, validated by the real controller: a set it would refuse throws.
    let shown: OrderLines = { lines: [], zones: [] };
    const renderer = { capabilities: { orderLines: true }, setOrderLines: (next: OrderLines) => (shown = next) } as unknown as IChartRenderer;
    const control = new OrderLinesController(renderer, new TypedEventBus());
    const chart = {
        market: { symbol: 'BTCUSDT', timeframe: '60' },
        on: onFor(chartHandlers),
        getVisibleRange: () => null,
        setVisibleRange: () => {},
        orderLines: {
            supported: true,
            set: (next: { lines: readonly OrderLine[]; zones?: readonly OrderZone[] }) => control.set(next),
            clear: () => control.clear(),
        },
        data: {
            resolve: () => ({ provider: 'p', ticker: 'BTCUSDT' }),
            providerInstance: () => ({ getBars: async () => providerBars }),
            symbolInfo: async () => ({ mintick: 0.01 }),
        },
        drawings: {
            add: (_type: string, init: { anchors: Anchors }) => {
                const d = { id: `d${drawings.length}`, anchors: init.anchors.map((a) => ({ ...a })), locked: false };
                drawings.push(d);
                return d;
            },
            all: () => drawings,
            update: (id: string, patch: { anchors?: Anchors }) => {
                const d = drawings.find((x) => x.id === id);
                if (d && patch.anchors) d.anchors = patch.anchors.map((a) => ({ ...a }));
            },
            lock: (id: string, v = true) => {
                const d = drawings.find((x) => x.id === id);
                if (d) d.locked = v;
            },
            remove: (id: string) => {
                const i = drawings.findIndex((x) => x.id === id);
                if (i >= 0) drawings.splice(i, 1);
            },
        },
    } as unknown as Vela;
    const lineSet = (): OrderLines => shown;
    const lineIds = (): string[] => shown.lines.map((l) => l.id);
    const lineOf = (id: string): OrderLine | undefined => shown.lines.find((l) => l.id === id);
    return { chart, drawings, emit: emitFor(chartHandlers), lineSet, lineIds, lineOf };
}

export type Handlers = Map<string, Set<(payload: never) => void>>;
export const onFor = (map: Handlers) => (event: string, h: (payload: never) => void) => {
    if (!map.has(event)) map.set(event, new Set());
    map.get(event)!.add(h);
    return () => map.get(event)!.delete(h);
};
export const emitFor = (map: Handlers) => (event: string, payload?: unknown): void => map.get(event)?.forEach((h) => h(payload as never));

export const SHOT = 'data:image/webp;base64,AAAA';
export const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

export type Download = { filename: string; text: string; mime: string };

export interface SetupOptions {
    store?: EvidenceStore;
    providerBars?: typeof bars;
    capture?: () => string | null;
    downloads?: Download[];
}

/** The chart, the replay, the widget context and the simulator's stores: everything but the session or view. */
function fakes(opts: SetupOptions) {
    const host = document.createElement('div');
    document.body.append(host);
    const fake = makeFakeChart(opts.providerBars);
    const replayHandlers: Handlers = new Map();
    const replay = { state: { active: true, cursorTime: bars[19]!.time }, pause: () => {}, on: onFor(replayHandlers) };
    const toasts: Array<[string, string | undefined]> = [];
    // The shell's strip area: docking appends, covering marks the strip, and calling the handle takes it out.
    const dockStrip = (el: HTMLElement) => {
        host.append(el);
        return Object.assign(() => el.remove(), { cover: (on: boolean) => void el.toggleAttribute('data-vela-cover', on) });
    };
    const panelCalls: Array<[string, boolean | undefined]> = [];
    const togglePanel = (id: string, open?: boolean): void => void panelCalls.push([id, open]);
    const ctx = { host, i18n: createTranslator({ locale: 'en' }), toast: (m: string, kind?: string) => toasts.push([m, kind]), stateChanged: () => {}, replay, dockStrip, togglePanel } as unknown as WidgetContext;
    const engine = new SimulationEngine();
    const pips = new PipSizes();
    const store = opts.store ?? new MemoryEvidenceStore();
    const evidence = evidenceOf(ctx, store);
    const options: SessionOptions = { capture: opts.capture ?? (() => SHOT), paint: async () => {}, download: (filename, text, mime) => void opts.downloads?.push({ filename, text, mime }) };
    const rest = { engine, pips, evidence, store, ctx, drawings: fake.drawings, toasts, host, chart: fake.chart, emitChart: fake.emit, emitReplay: emitFor(replayHandlers), lineSet: fake.lineSet, lineIds: fake.lineIds, lineOf: fake.lineOf, replay, panelCalls };
    return { rest, options };
}

export function setup(opts: SetupOptions = {}) {
    const { rest, options } = fakes(opts);
    const view = new TradingSimView(rest.ctx, rest.engine, rest.pips, rest.evidence, options);
    rest.host.append(view.el);
    view.bindChart(rest.chart);
    view.onPanelOpen(); // as the shell does when the simulator's panel is first shown
    return { view, ...rest };
}

/** The same fakes with no view mounted. */
export function setupSession(opts: SetupOptions = {}) {
    const { rest, options } = fakes(opts);
    const session = new SimSession(rest.ctx, rest.engine, rest.pips, rest.evidence, methodsOf(rest.ctx), options);
    session.bindChart(rest.chart);
    return { session, ...rest };
}

export const LAST_CLOSE = bars[19]!.close;
export const nextBar = (n: number, low: number, high: number, close: number) => ({ time: bars[19]!.time + n * HOUR, open: close, high, low, close, volume: 1 });
