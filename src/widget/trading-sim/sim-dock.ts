// The simulator's bottom dock: the active method's account over the tabs for positions, pending orders,
// history and statistics. It stays when the side panel closes; Statistics lays it over the whole chart column.
import { createButton, type ButtonHandle } from '@luxalgo/vela-ui/button';
import { createTabs } from '@luxalgo/vela-ui/tabs';
import { css } from '@luxalgo/vela-ui/css';
import { t } from '@luxalgo/vela-ui/t';
import { injectChromeStyles } from '../../ui/chromeStyles';
import type { DockedStrip, WidgetContext } from '../contributions';
import { priceDecimals } from '../price-decimals';
import { resolveAccount } from './account';
import type { HistoryView } from './history-view';
import { METHOD_TEXT } from './method-cards';
import { methodSummary, tradesOfMethod } from './methods';
import type { PositionsView } from './positions-view';
import { fmtPrice, signed } from './sim-dom';
import type { SimSession } from './sim-session';
import { signedR } from './sim-stats-model';
import type { SimStatsView } from './sim-stats-view';
import { TEXT, fmtMoney } from './sim-text';
import type { TradeSide } from './sim-engine';

/** The simulator's id in the side-panel dock. */
export const TRADING_SIM_PANEL = 'vela.tradingSim';

export type DockTab = 'positions' | 'pending' | 'history' | 'stats';

export interface DockViews {
    positions: PositionsView;
    pending: PositionsView;
    history: HistoryView;
    stats: SimStatsView;
}

type Figure = 'balance' | 'equity' | 'margin' | 'result' | 'winrate';
const FIGURE_TEXT = { balance: TEXT.balance, equity: TEXT.equity, margin: TEXT.usedMargin, result: TEXT.sinceStart, winrate: TEXT.winRate };
const NONE = '—';

const STYLE_ID = 'vela-widget-sim-dock';
const CSS = css`@layer vela.chrome {

/* Last of the strips, whenever it docked: the replay bar stays against the chart. */
.vela-sim-dock:where(:not([hidden])) { order: 1; display: flex; flex-direction: column; min-width: 0; min-height: 0; border-top: 1px solid ${t.border}; background: ${t.bg}; color: ${t.fg}; font-size: 12px; }
.vela-sim-dock-bar:where(:not([hidden])) { display: flex; align-items: center; gap: 18px; padding: 6px 10px; }
/* The controls stay at the corner; in a narrow dock the figures take a line of their own. */
.vela-sim-dock-lead:where(:not([hidden])) { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 18px; flex: 1; min-width: 0; }
.vela-sim-dock-quick:where(:not([hidden])) { display: flex; gap: 6px; font-variant-numeric: tabular-nums; }
.vela-sim-dock-account { max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: ${t.fg.bright}; font-weight: 600; }
.vela-sim-dock-figures:where(:not([hidden])) { display: flex; flex-wrap: wrap; gap: 4px 20px; flex: 1 1 360px; min-width: 0; margin: 0; }
.vela-sim-dock-figures dt { color: ${t.fg.muted}; font-size: 11px; }
.vela-sim-dock-figures dd { margin: 0; color: ${t.fg.bright}; font-weight: 600; font-variant-numeric: tabular-nums; unicode-bidi: isolate; white-space: nowrap; }
.vela-sim-dock-figures dd[data-dir='up'] { color: ${t.up}; }
.vela-sim-dock-figures dd[data-dir='down'] { color: ${t.down}; }
.vela-sim-dock-controls:where(:not([hidden])) { display: flex; flex: none; gap: 2px; }
.vela-sim-dock-tabs { padding: 0 8px; border-bottom: 1px solid ${t.border}; overflow-x: auto; scrollbar-width: thin; }
/* 220px, less on a short window so the chart keeps room. */
.vela-sim-dock-body:where(:not([hidden])) { height: clamp(120px, 100vh - 560px, 220px); min-height: 0; overflow: auto; padding: 0 0 8px; container-type: inline-size; }
/* The tables reach the edges; what is not a table keeps a margin. */
.vela-sim-dock-body .vela-sim-positions > .vela-sim-note, .vela-sim-dock-body .vela-sim-history > .vela-sim-note { margin: 0; padding: 8px 10px; }
.vela-sim-dock-body .vela-sim-stats { padding: 8px 10px 0; }
/* Over the chart column, the body takes what height there is. */
.vela-sim-dock[data-vela-cover] .vela-sim-dock-body { height: auto; flex: 1; }

}`;

export class SimDock {
    readonly el: HTMLElement;
    private strip: DockedStrip | null = null;
    private current: DockTab = 'positions';
    /** Where Shrink goes back to. */
    private previous: Exclude<DockTab, 'stats'> = 'positions';
    private collapsed = false;
    private readonly buyBtn: ButtonHandle;
    private readonly sellBtn: ButtonHandle;
    private readonly account: HTMLElement;
    private readonly figures = new Map<Figure, { label: HTMLElement; value: HTMLElement }>();
    private readonly shrinkBtn: ButtonHandle;
    private readonly collapseBtn: ButtonHandle;
    private readonly closeBtn: ButtonHandle;
    private readonly tabs: ReturnType<typeof createTabs>;
    private readonly body: HTMLElement;

    constructor(
        private readonly ctx: WidgetContext,
        private readonly session: SimSession,
        private readonly views: DockViews,
    ) {
        injectChromeStyles(STYLE_ID, CSS);
        const doc = ctx.host.ownerDocument;
        const el = (tag: string, className: string): HTMLElement => Object.assign(doc.createElement(tag), { className });
        const named = <T extends HTMLElement>(name: string, node: T): T => {
            node.dataset.sim = name;
            return node;
        };
        this.el = el('div', 'vela-sim-dock');
        this.el.setAttribute('role', 'region');

        const quick = el('div', 'vela-sim-dock-quick');
        const side = (value: TradeSide, name: string): ButtonHandle => {
            const button = createButton({ text: ' ', size: 'sm', variant: value === 'long' ? 'up' : 'down', onClick: () => this.trade(value) });
            named(name, button.el);
            quick.append(button.el);
            return button;
        };
        this.buyBtn = side('long', 'dock-buy');
        this.sellBtn = side('short', 'dock-sell');
        this.account = named('dock-account', el('span', 'vela-sim-dock-account'));

        const figures = el('dl', 'vela-sim-dock-figures');
        for (const key of Object.keys(FIGURE_TEXT) as Figure[]) {
            const group = doc.createElement('div');
            group.dataset.figure = key;
            const label = doc.createElement('dt');
            const value = doc.createElement('dd');
            value.dataset.value = '';
            group.append(label, value);
            figures.append(group);
            this.figures.set(key, { label, value });
        }

        const controls = el('div', 'vela-sim-dock-controls');
        this.shrinkBtn = createButton({ icon: 'restore', size: 'icon-xs', variant: 'ghost', label: ' ', onClick: () => this.showTab(this.previous) });
        this.collapseBtn = createButton({ icon: 'chevron-down', iconPressed: 'chevron-up', pressed: false, size: 'icon-xs', variant: 'ghost', label: ' ', onClick: () => this.setCollapsed(!this.collapsed) });
        this.closeBtn = createButton({ icon: 'close', size: 'icon-xs', variant: 'ghost', label: ' ', onClick: () => this.close() });
        named('dock-shrink', this.shrinkBtn.el);
        named('dock-collapse', this.collapseBtn.el);
        named('dock-close', this.closeBtn.el);
        controls.append(this.shrinkBtn.el, this.collapseBtn.el, this.closeBtn.el);

        const lead = el('div', 'vela-sim-dock-lead');
        lead.append(quick, this.account, figures);
        const bar = el('div', 'vela-sim-dock-bar');
        bar.append(lead, controls);

        this.body = el('div', 'vela-sim-dock-body');
        this.tabs = createTabs({
            items: this.tabItems(),
            defaultValue: this.current,
            variant: 'line',
            className: 'vela-sim-dock-tabs',
            onValueChange: (v) => this.showTab(v as DockTab),
        });
        for (const [value, view] of Object.entries(this.views) as Array<[DockTab, DockViews[DockTab]]>) {
            const page = el('div', 'vela-sim-dock-page');
            page.append(view.el);
            this.tabs.panel(value, page);
            this.body.append(page);
        }
        this.el.append(bar, this.tabs.el, this.body);
    }

    get isOpen(): boolean {
        return this.strip !== null;
    }

    get tab(): DockTab {
        return this.current;
    }

    /** Whether the user can see this tab's content now. */
    showing(tab: DockTab): boolean {
        return this.isOpen && !this.collapsed && this.current === tab;
    }

    open(): void {
        if (this.strip) return;
        this.strip = this.ctx.dockStrip(this.el);
        this.apply();
        this.render();
    }

    /** Hide the dock. Only the view goes: trades keep running and their lines stay on the chart. */
    close(): void {
        const strip = this.strip;
        if (!strip) return;
        this.strip = null;
        if (this.current === 'stats') this.select(this.previous); // it comes back beside the chart, not over it
        strip.cover(false);
        strip();
    }

    showTab(tab: DockTab): void {
        this.collapsed = false;
        this.select(tab);
        this.apply();
        this.render();
    }

    render(): void {
        if (!this.isOpen) return;
        this.renderBar();
        this.tabs.setItems(this.tabItems());
        const { engine, methods, chart } = this.session;
        this.views.positions.render();
        this.views.pending.render();
        this.views.history.render();
        this.views.stats.render(engine.history, chart?.market.symbol ?? '', { book: methods, follow: methods.activeId ?? 'all' });
    }

    destroy(): void {
        this.close();
        this.buyBtn.destroy();
        this.sellBtn.destroy();
        this.shrinkBtn.destroy();
        this.collapseBtn.destroy();
        this.closeBtn.destroy();
        this.tabs.destroy();
        this.el.remove();
    }

    private select(tab: DockTab): void {
        if (tab !== 'stats') this.previous = tab;
        this.current = tab;
        this.tabs.setValue(tab);
    }

    private setCollapsed(collapsed: boolean): void {
        this.collapsed = collapsed;
        this.apply();
        this.render();
    }

    /** Lay the dock out for the tab and the collapsed state. */
    private apply(): void {
        const covering = this.current === 'stats' && !this.collapsed;
        this.strip?.cover(covering);
        this.body.hidden = this.collapsed;
        this.tabs.el.hidden = this.collapsed;
        this.shrinkBtn.el.hidden = !covering;
        this.collapseBtn.el.hidden = covering;
        this.collapseBtn.setPressed(this.collapsed);
    }

    private tabItems() {
        const tr = this.ctx.i18n;
        const { openTrades, pendingOrders, history } = this.session.engine;
        return [
            { value: 'positions', label: tr.t(TEXT.tabPositions), count: openTrades.length || null },
            { value: 'pending', label: tr.t(TEXT.tabPending), count: pendingOrders.length || null },
            { value: 'history', label: tr.t(TEXT.tabHistory), count: history.length || null },
            { value: 'stats', label: tr.t(TEXT.tabStats) },
        ];
    }

    /** Buy or Sell from the bar: the ticket, with a draft on that side. Without a replay the ticket offers one. */
    private trade(side: TradeSide): void {
        const session = this.session;
        this.ctx.togglePanel(TRADING_SIM_PANEL, true);
        session.showTicket();
        if (!session.replayActive) return;
        if (session.draft) session.setDraft({ side });
        else void session.openDraft(side);
    }

    private renderBar(): void {
        const tr = this.ctx.i18n;
        const fmt = tr.format;
        const session = this.session;
        this.el.setAttribute('aria-label', tr.t(TEXT.dockLabel));

        const symbol = session.chart?.market.symbol ?? '';
        const price = session.replayActive ? session.lastBarOf(symbol)?.close : undefined;
        const shown = price === undefined ? null : fmtPrice(this.ctx, price, session.decimalsOf(symbol) ?? priceDecimals(price));
        this.buyBtn.setText(shown === null ? tr.t(TEXT.buy) : tr.t(TEXT.buyAt, { price: shown }));
        this.sellBtn.setText(shown === null ? tr.t(TEXT.sell) : tr.t(TEXT.sellAt, { price: shown }));

        const methods = session.methods;
        const id = methods.activeId;
        this.account.textContent = methods.nameOf(id ?? undefined) ?? tr.t(METHOD_TEXT.noMethod);

        const account = resolveAccount(methods.accountOf(id));
        const state = session.accountState();
        const money = (v: number, sign = false): string => `${state.estimated && v !== state.usedMargin ? '≈ ' : ''}${fmtMoney(this.ctx, v, sign)}`;
        const gain = state.balance - account.startBalance;
        const summary = methodSummary(tradesOfMethod(session.engine.history, id, methods));
        const percent = account.startBalance > 0 ? (gain / account.startBalance) * 100 : 0;
        const mark = percent <= -0.05 ? '−' : percent >= 0.05 ? '+' : '';
        const values: Record<Figure, string> = {
            balance: money(state.balance),
            equity: money(state.equity),
            margin: fmtMoney(this.ctx, state.usedMargin),
            result: `${money(gain, true)} · ${mark}${fmt.percent(Math.abs(percent), { decimals: 1, signed: false })} · ${tr.t(METHOD_TEXT.netR, { value: signedR(fmt, summary.netR).slice(0, -1) })}`,
            winrate: summary.total
                ? tr.t(TEXT.winSplit, { pct: fmt.percent(summary.winRate * 100, { decimals: 0, signed: false }), wins: String(Math.round(summary.winRate * summary.total)), total: String(summary.total) })
                : NONE,
        };
        for (const [key, { label, value }] of this.figures) {
            label.textContent = tr.t(FIGURE_TEXT[key]);
            value.textContent = values[key];
            value.title = values[key].includes('≈') ? tr.t(METHOD_TEXT.estimated) : '';
            delete value.dataset.dir;
        }
        signed(this.figures.get('result')!.value, Math.abs(gain) < 0.005 ? 0 : gain);

        this.shrinkBtn.setText(tr.t(TEXT.shrink));
        this.collapseBtn.setText(tr.t(this.collapsed ? TEXT.expand : TEXT.collapse));
        this.closeBtn.setText(tr.t(TEXT.closeDock));
    }
}
