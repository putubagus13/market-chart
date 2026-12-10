// Trading simulator — a side panel for practicing trades during a bar replay. Buy or Sell
// drops a long/short position on the chart at the replay's current close, with a stop and a
// target the user drags into place; placing it opens a simulated trade that the replayed
// bars close at its stop or target. Closed trades build a history with statistics, saved in
// the shell's document.
import { MethodBook } from './methods';
import { MethodCards, METHOD_TEXT } from './method-cards';
import type { HistoryFilter } from './history-filter';
import type { Vela } from '../../Vela';
import type { WidgetContext } from '../contributions';
import { registerSidePanel, registerStatePersistence } from '../contributions';
import { injectChromeStyles } from '../../ui/chromeStyles';
import { registerIcon, svg16 } from '@luxalgo/vela-ui/icons';
import { createTabs } from '@luxalgo/vela-ui/tabs';
import { SimulationEngine, type StopMove, type TradeSide } from './sim-engine';
import { SimStatsView } from './sim-stats-view';
import { PipSizes } from './pip-sizes';
import { createIndexedDbStore, type EvidenceStore } from './evidence-store';
import { TradeEvidence } from './trade-evidence';
import { SimSession, type SessionOptions } from './sim-session';
import { SIM_CSS, SIM_STYLE_ID } from './sim-dom';
import { OrderView } from './order-view';
import { PositionsView } from './positions-view';
import { HistoryView } from './history-view';
import { TEXT } from './sim-text';

registerIcon('trade', svg16('<path d="M2 12.5 6 8.5l2.5 2.5L14 5.5"/><path d="M10.5 5.5H14V9"/>'));

/** One simulator per shell, keyed by its root — the panel and the saved document share it. */
const engines = new WeakMap<HTMLElement, SimulationEngine>();

/** Per-symbol pip sizes, one store per shell like the simulator. */
const pipStores = new WeakMap<HTMLElement, PipSizes>();

export function pipSizesOf(ctx: Pick<WidgetContext, 'host'>): PipSizes {
    let p = pipStores.get(ctx.host);
    if (!p) pipStores.set(ctx.host, (p = new PipSizes()));
    return p;
}

export function simulatorOf(ctx: Pick<WidgetContext, 'host'>): SimulationEngine {
    let e = engines.get(ctx.host);
    if (!e) engines.set(ctx.host, (e = new SimulationEngine()));
    return e;
}

/** The user's trading methods, one book per shell like the simulator. */
const methodBooks = new WeakMap<HTMLElement, MethodBook>();

export function methodsOf(ctx: Pick<WidgetContext, 'host'>): MethodBook {
    let b = methodBooks.get(ctx.host);
    if (!b) methodBooks.set(ctx.host, (b = new MethodBook()));
    return b;
}

const evidences = new WeakMap<HTMLElement, TradeEvidence>();

/** The candles and screenshots of a shell's trades. `store` applies when the shell has none yet (tests pass a fake). */
export function evidenceOf(ctx: Pick<WidgetContext, 'host' | 'i18n' | 'toast'>, store?: EvidenceStore | null): TradeEvidence {
    let e = evidences.get(ctx.host);
    if (!e) {
        const toast = (): void => ctx.toast(ctx.i18n.t(TEXT.evidenceFailed), 'error');
        evidences.set(ctx.host, (e = new TradeEvidence(store === undefined ? createIndexedDbStore() : store, toast)));
    }
    return e;
}

/** What the shell's document keeps of the simulator, or undefined when there is nothing to keep. */
export function serializeSim(engine: SimulationEngine, pips: PipSizes, evidence: TradeEvidence, methods: MethodBook): Record<string, unknown> | undefined {
    const pipSizes = pips.toJSON();
    if (!(engine.history.length || engine.orderLog.length || Object.keys(pipSizes).length || !evidence.screenshots || methods.methods.length)) return undefined;
    return { ...engine.toJSON(), pipSizes, settings: { screenshots: evidence.screenshots }, methods: methods.toJSON() };
}

export function restoreSim(payload: unknown, engine: SimulationEngine, pips: PipSizes, evidence: TradeEvidence, methods: MethodBook): void {
    const saved = payload as { pipSizes?: unknown; settings?: { screenshots?: unknown }; methods?: unknown } | null;
    engine.restoreHistory(payload);
    methods.restore(saved?.methods);
    pips.restore(saved?.pipSizes);
    if (typeof saved?.settings?.screenshots === 'boolean') evidence.screenshots = saved.settings.screenshots;
}

export { averageTrueRange } from './sim-session';

export class TradingSimView {
    readonly el: HTMLElement;
    private readonly tabs: ReturnType<typeof createTabs>;
    private readonly offs: Array<() => void> = [];
    /** The user's trading methods (shared with the saved document through `methodsOf`). */
    private readonly methods: MethodBook;
    /** The draft, the order settings, the replay and the actions. */
    private readonly session: SimSession;
    private readonly methodCards: MethodCards;
    private readonly orderView: OrderView;
    private readonly pendingView: PositionsView;
    private readonly openView: PositionsView;
    private readonly historyView: HistoryView;
    private readonly statsView: SimStatsView;

    constructor(
        private readonly ctx: WidgetContext,
        private readonly engine: SimulationEngine,
        pips: PipSizes,
        evidence: TradeEvidence,
        opts: SessionOptions = {},
    ) {
        injectChromeStyles(SIM_STYLE_ID, SIM_CSS);
        this.methods = methodsOf(ctx);
        this.session = new SimSession(ctx, engine, pips, evidence, this.methods, opts);
        const doc = ctx.host.ownerDocument;
        this.el = doc.createElement('div');
        this.el.className = 'vela-sim';
        const page = (): HTMLElement => Object.assign(doc.createElement('div'), { className: 'vela-sim-page' });
        const pages = { methods: page(), order: page(), positions: page(), history: page(), stats: page() };
        // With methods to pick from, the panel opens on them; a first visit opens on the order form as before.
        this.tabs = createTabs({ items: this.tabItems(), defaultValue: this.methods.methods.length ? 'methods' : 'order', className: 'vela-sim-tabs', onValueChange: () => this.render() });
        for (const [value, el] of Object.entries(pages)) this.tabs.panel(value, el);
        this.statsView = new SimStatsView(ctx, pips);
        this.methodCards = new MethodCards(ctx, this.methods, {
            onContinue: (id) => void this.continueMethod(id),
            onDelete: (id) => {
                this.engine.unassignMethod(id); // its trades move to "No method" before the method goes
                this.methods.remove(id);
            },
        });
        this.orderView = new OrderView(ctx, this.session);
        this.pendingView = new PositionsView(ctx, this.session, 'pending');
        this.openView = new PositionsView(ctx, this.session, 'open');
        this.historyView = new HistoryView(ctx, this.session, () => this.tabs.value === 'history');
        pages.methods.append(this.methodCards.el);
        pages.order.append(this.orderView.el);
        pages.positions.append(this.pendingView.el, this.openView.el);
        pages.history.append(this.historyView.el);
        pages.stats.append(this.statsView.el);
        this.el.append(this.tabs.el, ...Object.values(pages));
        this.offs.push(
            this.session.subscribe(() => this.render()),
            this.session.onShow((name) => this.tabs.setValue(name)),
        );
        this.render();
    }

    private tabItems() {
        const tr = this.ctx.i18n;
        return [
            { value: 'methods', label: tr.t(METHOD_TEXT.tabMethods), count: this.methods.methods.length || null },
            { value: 'order', label: tr.t(TEXT.tabOrder) },
            { value: 'positions', label: tr.t(TEXT.tabPositions), count: this.engine.openTrades.length || null },
            { value: 'history', label: tr.t(TEXT.tabHistory), count: this.engine.history.length || null },
            { value: 'stats', label: tr.t(TEXT.tabStats) },
        ];
    }

    // ── actions: the session's, under the names the view has always had ──

    bindChart(chart: Vela): void {
        this.session.bindChart(chart);
    }

    openDraft(side: TradeSide): Promise<void> {
        return this.session.openDraft(side);
    }

    setOrderType(type: 'market' | 'limit'): void {
        this.session.setOrderType(type);
    }

    setLimitPrice(price: number): void {
        this.session.setLimitPrice(price);
    }

    setTrail(on: boolean, pct?: number): void {
        this.session.setTrail(on, pct);
    }

    /** Place the draft with the tags and note typed in the form. */
    placeDraft(): void {
        this.orderView.placeDraft();
    }

    cancelDraft(): void {
        this.session.cancelDraft();
    }

    moveStop(id: string, sl: number): StopMove {
        return this.session.moveStop(id, sl);
    }

    stopToBreakeven(id: string): StopMove {
        return this.session.stopToBreakeven(id);
    }

    setTradeTrail(id: string, pct: number | null): boolean {
        return this.session.setTradeTrail(id, pct);
    }

    cancelPendingOrder(id: string): void {
        this.session.cancelPendingOrder(id);
    }

    closeTrade(id: string): void {
        this.session.closeTrade(id);
    }

    setHistoryFilter(f: Partial<HistoryFilter>): void {
        this.historyView.setFilter(f);
    }

    chooseMethod(methodId: string | null): void {
        this.session.chooseMethod(methodId);
    }

    moveToMethod(id: string, methodId: string | null): void {
        this.session.moveToMethod(id, methodId);
    }

    continueMethod(methodId: string | null): Promise<void> {
        return this.session.continueMethod(methodId);
    }

    exportBackup(): Promise<void> {
        return this.session.exportBackup();
    }

    exportDataset(): Promise<void> {
        return this.session.exportDataset();
    }

    importText(text: string): Promise<void> {
        return this.session.importText(text);
    }

    destroy(): void {
        this.session.destroy();
        this.statsView.destroy();
        this.methodCards.destroy();
        this.orderView.destroy();
        this.pendingView.destroy();
        this.openView.destroy();
        this.historyView.destroy();
        for (const off of this.offs.splice(0)) off();
        this.tabs.destroy();
        this.el.remove();
    }

    private render(): void {
        this.tabs.setItems(this.tabItems());
        this.methodCards.render(this.engine.history);
        this.orderView.render();
        this.pendingView.render();
        this.openView.render();
        this.historyView.render();
        this.statsView.render(this.engine.history, this.session.chart?.market.symbol ?? '', { book: this.methods, follow: this.methods.activeId ?? 'all' });
    }
}

let installed = false;

/** The trading simulator's id in the side-panel dock (a host can unregister it to leave the simulator out). */
export const TRADING_SIM_PANEL = 'vela.tradingSim';

/** Register the trading simulator panel and its saved history. Idempotent. */
export function installTradingSimulator(): void {
    if (installed) return;
    installed = true;
    registerSidePanel({
        id: TRADING_SIM_PANEL,
        title: TEXT.title,
        icon: 'trade',
        order: 40,
        width: 380, // five tabs (Methods … Stats) with their counts fit side by side
        resizable: true,
        minWidth: 340,
        maxWidth: 560,
        mount(ctx, body) {
            const view = new TradingSimView(ctx, simulatorOf(ctx), pipSizesOf(ctx), evidenceOf(ctx));
            body.append(view.el);
            return {
                onChart: (chart) => view.bindChart(chart),
                destroy: () => view.destroy(),
            };
        },
    });

    registerStatePersistence({
        key: 'vela.tradingSim',
        scope: 'global',
        serialize: (ctx) => serializeSim(simulatorOf(ctx), pipSizesOf(ctx), evidenceOf(ctx), methodsOf(ctx)),
        restore: (payload, ctx) => restoreSim(payload, simulatorOf(ctx), pipSizesOf(ctx), evidenceOf(ctx), methodsOf(ctx)),
    });
}
