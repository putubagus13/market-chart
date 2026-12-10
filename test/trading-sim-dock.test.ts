// @vitest-environment jsdom
// The simulator's bottom dock: the account bar over the tabs for positions, pending orders,
// history and statistics.
import { describe, it, expect, afterEach } from 'vitest';
import { methodsOf } from '../src/widget/trading-sim/sim-panel';
import type { SimTrade } from '../src/widget/trading-sim/sim-engine';
import { setup, flush, nextBar } from './support/sim-harness';

const PANEL = 'vela.tradingSim';
const OPEN = '.vela-sim-positions[data-kind="open"]';
const PENDING = '.vela-sim-positions[data-kind="pending"]';

/** The lines of one cell of a table row: the figure, then what stands under it. */
function lines(t: { el(selector: string): HTMLElement | null }, entry: string, cell: string): string[] {
    return [...t.el(`${entry} [data-cell="${cell}"]`)!.children].map((c) => c.textContent!);
}

function mount() {
    const t = setup();
    const el = <T extends HTMLElement = HTMLElement>(selector: string): T | null => t.host.querySelector<T>(selector);
    const click = (selector: string): void => el<HTMLButtonElement>(selector)!.click();
    const text = (selector: string): string => el(selector)!.textContent!;
    const figure = (name: string): string => text(`[data-figure="${name}"] [data-value]`);
    const tabs = (): string[] => [...t.host.querySelectorAll('.vela-sim-dock [role="tab"]')].map((b) => b.textContent!);
    const covered = (): boolean => el('.vela-sim-dock')!.hasAttribute('data-vela-cover');
    const hidden = (selector: string): boolean => el(selector)!.hidden;
    /** A market long, or a limit one waiting under the price. */
    const place = async (limit = false): Promise<void> => {
        await t.view.openDraft('long');
        t.view.setOrderType(limit ? 'limit' : 'market');
        if (limit) t.view.setLimitPrice(100.5);
        t.view.placeDraft();
        await flush();
    };
    return { ...t, el, click, text, figure, tabs, covered, hidden, place };
}

describe('the bottom dock', () => {
    afterEach(() => document.body.replaceChildren());

    it('opens with the simulator and stays when the side panel closes', () => {
        const t = mount();
        t.view.onPanelOpen();
        t.view.el.remove();
        expect(t.host.querySelectorAll('.vela-sim-dock')).toHaveLength(1);
    });

    it('keeps trades and their lines when it is closed, and comes back with the panel', async () => {
        const t = mount();
        await t.place();
        const id = t.engine.openTrades[0]!.id;
        t.click('[data-sim="dock-close"]');
        expect(t.el('.vela-sim-dock')).toBeNull();
        expect(t.engine.openTrades).toHaveLength(1);
        expect(t.lineIds()).toContain(`open:${id}:entry`);
        t.view.onPanelOpen();
        expect(t.el('.vela-sim-dock')).not.toBeNull();
    });

    it("shows the active method's account", async () => {
        const t = mount();
        expect(t.figure('balance')).toBe('$10,000.00');
        expect(t.figure('equity')).toBe('$10,000.00');
        expect(t.figure('margin')).toBe('$0.00');
        expect(t.figure('result')).toBe('$0.00 · 0.0% · 0.00R');
        expect(t.figure('winrate')).toBe('—');
        await t.place();
        expect(t.figure('margin')).not.toBe('$0.00');
        const stop = t.engine.openTrades[0]!.sl;
        t.emitChart('bar', nextBar(1, stop - 1, 102, stop));
        await flush();
        expect(t.figure('balance')).toBe('$9,900.00');
        expect(t.figure('result')).toBe('−$100.00 · −1.0% · −1.00R');
        expect(t.figure('winrate')).toBe('0% (0/1)');
        // another method has its own account
        const r = methodsOf(t.ctx).add('Breakout', 1);
        if (!r.ok) throw new Error('add');
        methodsOf(t.ctx).setAccount(r.method.id, { startBalance: 500 });
        t.view.chooseMethod(r.method.id);
        expect(t.figure('balance')).toBe('$500.00');
        expect(t.text('[data-sim="dock-account"]')).toBe('Breakout');
    });

    it('prices Buy and Sell at the last replayed price and opens the ticket with a draft', async () => {
        const t = mount();
        await flush(); // a replay at rest announces no bar: the price at its cursor is read
        expect(t.text('[data-sim="dock-buy"]')).toBe('Buy 101.90');
        expect(t.text('[data-sim="dock-sell"]')).toBe('Sell 101.90');
        t.click('[data-sim="dock-sell"]');
        await flush();
        expect(t.panelCalls).toContainEqual([PANEL, true]);
        expect(t.lineOf('draft:entry')!.label).toBe('Sell 10x');
        expect(t.text('[role="tab"][aria-selected="true"]')).toContain('Order');
        t.click('[data-sim="dock-buy"]'); // the draft there turns
        expect(t.lineOf('draft:entry')!.label).toBe('Buy 10x');
    });

    it('offers to start a replay from Buy without one', async () => {
        const t = mount();
        t.replay.state.active = false;
        t.emitReplay('replay:end');
        expect(t.text('[data-sim="dock-buy"]')).toBe('Buy');
        t.click('[data-sim="dock-buy"]');
        await flush();
        expect(t.lineIds()).toEqual([]);
        expect(t.panelCalls).toContainEqual([PANEL, true]);
        expect(t.hidden('.vela-sim-need')).toBe(false);
    });

    it('shows pending orders and positions on their own tabs, and turns to the one just placed', async () => {
        const t = mount();
        expect(t.view.dock.tab).toBe('positions');
        expect(t.text('.vela-sim-positions[data-kind="open"]')).toContain('No open positions.');
        expect(t.text('.vela-sim-positions[data-kind="pending"]')).toContain('No pending orders.');
        await t.place(true);
        expect(t.view.dock.tab).toBe('pending');
        expect(t.tabs()).toEqual(['Positions', 'Pending1', 'History', 'Stats']);
        await t.place();
        expect(t.view.dock.tab).toBe('positions');
        expect(t.tabs()).toEqual(['Positions1', 'Pending1', 'History', 'Stats']);
    });

    it('opens again for an order placed after it was closed', async () => {
        const t = mount();
        t.click('[data-sim="dock-close"]');
        await t.place();
        expect(t.el('.vela-sim-dock')).not.toBeNull();
        expect(t.view.dock.tab).toBe('positions');
    });

    it('covers the chart on Statistics and returns on Shrink', () => {
        const t = mount();
        expect(t.hidden('[data-sim="dock-shrink"]')).toBe(true);
        t.view.dock.showTab('history');
        t.view.dock.showTab('stats');
        expect(t.covered()).toBe(true);
        expect(t.hidden('[data-sim="dock-shrink"]')).toBe(false);
        expect(t.hidden('[data-sim="dock-collapse"]')).toBe(true);
        t.click('[data-sim="dock-shrink"]');
        expect(t.covered()).toBe(false);
        expect(t.view.dock.tab).toBe('history');
        t.view.dock.showTab('stats');
        t.click('[data-sim="dock-close"]');
        expect(t.el('.vela-sim-dock')).toBeNull();
        t.view.onPanelOpen(); // it does not come back covering the chart
        expect(t.covered()).toBe(false);
        expect(t.view.dock.tab).toBe('history');
    });

    it('collapses to the account bar', () => {
        const t = mount();
        t.click('[data-sim="dock-collapse"]');
        expect(t.hidden('.vela-sim-dock-body')).toBe(true);
        expect(t.hidden('.vela-sim-dock-tabs')).toBe(true);
        expect(t.figure('balance')).toBe('$10,000.00');
        t.click('[data-sim="dock-collapse"]');
        expect(t.hidden('.vela-sim-dock-body')).toBe(false);
    });

    it('goes with the panel when the simulator is removed', () => {
        const t = mount();
        t.view.destroy();
        expect(t.el('.vela-sim-dock')).toBeNull();
    });
});

describe('money in positions and history', () => {
    afterEach(() => document.body.replaceChildren());

    /** A +2R long from before trades had a size. */
    const old: SimTrade = { id: 't1', symbol: 'BTCUSDT', timeframe: '60', side: 'long', entry: 100, sl: 98, tp: 104, openTime: 1, pip: 0.01, mfe: 4, mae: 0, closeTime: 2, exit: 104, outcome: 'tp' };
    const size = { notional: 1000, leverage: 10, feeRate: 0.05 };
    const sized: SimTrade = { ...old, ...size, id: 'sized' };

    function history(...trades: SimTrade[]) {
        const t = mount();
        t.engine.importRecords({ trades, orders: [] });
        t.view.dock.showTab('history');
        const card = (id: string): string => t.el(`.vela-sim-dock [data-trade="${id}"]`)!.textContent!;
        return { ...t, card };
    }

    it("shows an old trade's estimate and the balance after it", () => {
        const t = history(old);
        expect(t.card('t1')).toContain('≈+$200.00');
        expect(t.card('t1')).toContain('≈ $10,200.00');
        expect(t.text('.vela-sim-history')).toContain('includes estimates');
        expect(t.figure('balance')).toBe('≈ $10,200.00');
    });

    it('keeps the footnote when only a balance is an estimate', () => {
        const t = history(old, { ...sized, symbol: 'ETHUSDT', closeTime: 3 });
        t.view.setHistoryFilter({ symbol: 'ETHUSDT' });
        expect(t.card('sized')).toContain('≈ $10,238.98');
        expect(t.text('.vela-sim-history')).toContain('includes estimates');
    });

    it('shows a recorded result without ≈', () => {
        const t = history(sized);
        expect(t.card('sized')).toContain('+$38.98');
        expect(t.card('sized')).toContain('10x');
        expect(t.card('sized')).toContain('$10,038.98');
        expect(t.card('sized')).not.toContain('≈');
        expect(t.text('.vela-sim-history')).not.toContain('includes estimates');
    });

    it('labels a liquidated trade', () => {
        const t = history({ ...sized, id: 'liq', leverage: 100, sl: 90, exit: 99.5, outcome: 'sl', liquidated: true });
        expect(t.card('liq')).toContain('Liquidated');
        expect(t.card('liq')).toContain('−$10.50');
    });

    it("follows each trade's own account, whatever the history is filtered to, and follows its settings", () => {
        const t = mount();
        const book = methodsOf(t.ctx);
        const r = book.add('Breakout', 1, 'm_bo');
        if (!r.ok) throw new Error('add');
        book.setAccount('m_bo', { startBalance: 500 });
        t.engine.importRecords({ trades: [sized, { ...sized, id: 'bo', methodId: 'm_bo', closeTime: 3 }], orders: [] });
        t.view.dock.showTab('history');
        const card = (id: string): string => t.el(`.vela-sim-dock [data-trade="${id}"]`)!.textContent!;
        t.view.setHistoryFilter({ method: 'm_bo' });
        expect(card('bo')).toContain('$538.98');
        t.view.setHistoryFilter({ method: 'all' });
        expect(card('sized')).toContain('$10,038.98');
        book.setAccount(null, { startBalance: 2000 });
        expect(card('sized')).toContain('$2,038.98');
    });

    it('shows what a position is worth, what it holds, and where it would be liquidated, as the replay steps', async () => {
        const t = mount();
        await t.place();
        const row = `${OPEN} [data-trade]`;
        expect(lines(t, row, 'size')[1]).toBe(t.figure('margin'));
        expect(lines(t, row, 'position')[0]).toContain('10x');
        expect(lines(t, row, 'liq')[0]).toMatch(/^\d/);
        const before = lines(t, row, 'result');
        t.emitChart('bar', nextBar(1, 101.5, 103, 102.9));
        expect(lines(t, row, 'result')).not.toEqual(before);
        expect(lines(t, row, 'result')[0]).toContain('+$');
        expect(lines(t, row, 'entry')[1]).toBe('102.90');
    });
});

describe('positions, pending and history as tables', () => {
    afterEach(() => document.body.replaceChildren());

    const headers = (t: ReturnType<typeof mount>, view: string): string[] => [...t.host.querySelectorAll(`.vela-sim-dock ${view} thead th`)].map((th) => th.textContent!);
    const closed: SimTrade = { id: 'sized', symbol: 'BTCUSDT', timeframe: '60', side: 'long', entry: 100, sl: 98, tp: 104, openTime: 1, pip: 0.01, mfe: 4, mae: 0, closeTime: 2, exit: 104, outcome: 'tp', notional: 1000, leverage: 10, feeRate: 0.05, tags: ['breakout'] };

    it('lines a position up under column headers: result, prices, size and what is held', async () => {
        const t = mount();
        await t.place();
        const trade = t.engine.openTrades[0]!;
        expect(headers(t, OPEN)).toEqual(['Position', 'P&L', 'Entry / Price', 'TP / SL', 'Size / Margin', 'Liq. price', '']);
        const row = `${OPEN} [data-trade]`;
        expect(lines(t, row, 'position')[0]).toBe('Long 10x BTCUSDT · 1h');
        expect(lines(t, row, 'result')[1]).toMatch(/R$/);
        expect(lines(t, row, 'entry')).toEqual(['101.90', '101.90']);
        expect(lines(t, row, 'levels')).toEqual([trade.tp.toFixed(2), trade.sl.toFixed(2)]);
        expect(lines(t, row, 'size')[0]).toMatch(/^\$/);
    });

    it('keeps the stop controls and labels folded away until asked, and open as the replay steps', async () => {
        const t = mount();
        await t.place();
        const details = (): HTMLElement => t.el(`${OPEN} [data-trade] .vela-sim-details`)!;
        const toggle = (): HTMLButtonElement => t.el<HTMLButtonElement>(`${OPEN} [data-sim="details"]`)!;
        expect(details().hidden).toBe(true);
        expect(toggle().getAttribute('aria-expanded')).toBe('false');
        toggle().click();
        expect(details().hidden).toBe(false);
        expect(details().querySelector('input[aria-label="Stop loss"]')).not.toBeNull();
        expect(details().querySelector('input[aria-label="Tags"]')).not.toBeNull();
        expect(details().textContent).toContain('R:R 1:');
        t.emitChart('bar', nextBar(1, 101.5, 103, 102.9));
        expect(details().hidden).toBe(false);
        expect(toggle().getAttribute('aria-expanded')).toBe('true');
        toggle().click();
        expect(details().hidden).toBe(true);
    });

    it('lines a waiting order up the same way', async () => {
        const t = mount();
        await t.place(true);
        expect(headers(t, PENDING)).toEqual(['Position', 'Limit price', 'TP / SL', 'R:R', 'Size / Margin', '']);
        const row = `${PENDING} [data-pending]`;
        expect(lines(t, row, 'position')[0]).toBe('Buy limit 10x BTCUSDT · 1h');
        expect(lines(t, row, 'entry')).toEqual(['100.50']);
        expect(lines(t, row, 'rr')[0]).toMatch(/^1:/);
        expect(lines(t, row, 'size')[0]).toMatch(/^\$/);
        expect(t.text(row)).toContain('Cancel order');
    });

    it('lines closed trades up with what each did to the balance', () => {
        const t = mount();
        t.engine.importRecords({ trades: [closed], orders: [] });
        t.view.dock.showTab('history');
        expect(headers(t, '.vela-sim-history')).toEqual(['Position', 'P&L', 'Entry / Exit', 'Outcome', 'TP / SL', 'Balance after', '']);
        const row = '.vela-sim-history [data-trade="sized"]';
        expect(lines(t, row, 'position')).toEqual(['Long 10x BTCUSDT · 1h', 'breakout']);
        expect(lines(t, row, 'result')).toEqual(['+$38.98', '2.00R']);
        expect(lines(t, row, 'entry')).toEqual(['100.00', '104.00']);
        expect(lines(t, row, 'closed')).toEqual(['TP']);
        expect(lines(t, row, 'levels')).toEqual(['104.00', '98.00']);
        expect(lines(t, row, 'balance')).toEqual(['$10,038.98']);
        expect(t.el(`${row} .vela-sim-details`)!.hidden).toBe(true);
    });

    it('names a liquidation as what closed the trade, and keeps unfilled orders under their own heading', () => {
        const t = mount();
        const record = { id: 'r1', symbol: 'BTCUSDT', timeframe: '60', side: 'long' as const, entry: 100, sl: 98, tp: 104, pip: 0.01, placedAt: 1, endedAt: 2, outcome: 'cancelled' as const, reason: 'user' as const };
        t.engine.importRecords({ trades: [{ ...closed, id: 'liq', leverage: 100, sl: 90, exit: 99.5, outcome: 'sl', liquidated: true }], orders: [record] });
        t.view.dock.showTab('history');
        expect(lines(t, '.vela-sim-history [data-trade="liq"]', 'closed')).toEqual(['Liquidated']);
        expect(t.text('.vela-sim-history .vela-sim-group-row')).toBe('Not filled');
        expect(lines(t, '.vela-sim-history [data-record="r1"]', 'closed')).toEqual(['Cancelled']);
    });
});
