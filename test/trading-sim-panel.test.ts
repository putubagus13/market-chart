// @vitest-environment jsdom
// The simulator panel places trades with the symbol's tick size; a user pip size only changes
// how results are read, so clearing it brings every trade back to the tick size.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { evidenceOf, methodsOf, serializeSim, restoreSim } from '../src/widget/trading-sim/sim-panel';
import { MethodBook, NO_METHOD } from '../src/widget/trading-sim/methods';
import { MemoryEvidenceStore, type EvidenceStore } from '../src/widget/trading-sim/evidence-store';
import { TradeEvidence } from '../src/widget/trading-sim/trade-evidence';
import { computeStats } from '../src/widget/trading-sim/sim-stats';
import { buildBackup, buildDataset, parseBackup } from '../src/widget/trading-sim/trade-archive';
import { SimulationEngine } from '../src/widget/trading-sim/sim-engine';
import { PipSizes } from '../src/widget/trading-sim/pip-sizes';
import { HOUR, bars, makeFakeChart, SHOT, flush, setup, LAST_CLOSE, nextBar, type Download } from './support/sim-harness';

describe('the simulator panel', () => {
    afterEach(() => document.body.replaceChildren());

    it('stores the tick size in a new trade even with a pip size set', async () => {
        const { view, engine, pips } = setup();
        pips.set('BTCUSDT', 10);
        await view.openDraft('long');
        view.placeDraft();
        expect(engine.openTrades).toHaveLength(1);
        expect(engine.openTrades[0]!.pip).toBe(0.01);
        pips.set('BTCUSDT', null);
        expect(pips.pipOf(engine.openTrades[0]!)).toBe(0.01);
    });

    it('a limit buy waits as a pending order at the typed price', async () => {
        const { view, engine, lineOf } = setup();
        await view.openDraft('long');
        view.setOrderType('limit');
        view.setLimitPrice(100.5);
        view.placeDraft();
        expect(engine.pendingOrders).toHaveLength(1);
        expect(engine.pendingOrders[0]).toEqual(expect.objectContaining({ side: 'long', entry: 100.5 }));
        expect(engine.openTrades).toHaveLength(0);
        const id = engine.pendingOrders[0]!.id;
        expect(lineOf(`pending:${id}:entry`)).toMatchObject({ price: 100.5, label: 'Buy limit 10x' });
        expect(lineOf(`pending:${id}:sl`)!.draggable).toBeUndefined();
    });

    it('a fresh draft in Limit mode starts on the favorable side of the price', async () => {
        const buy = setup();
        buy.view.setOrderType('limit');
        await buy.view.openDraft('long');
        expect(buy.lineOf('draft:entry')!.price).toBeLessThan(LAST_CLOSE);
        buy.view.placeDraft(); // no price typed: the starting price is already a valid limit
        expect(buy.engine.pendingOrders).toHaveLength(1);
        expect(buy.engine.pendingOrders[0]!.entry).toBeLessThan(LAST_CLOSE);
        const sell = setup();
        sell.view.setOrderType('limit');
        await sell.view.openDraft('short');
        expect(sell.lineOf('draft:entry')!.price).toBeGreaterThan(LAST_CLOSE);
        sell.view.placeDraft();
        expect(sell.engine.pendingOrders).toHaveLength(1);
    });

    it('a limit price equal to the last close is refused', async () => {
        const { view, engine, host } = setup();
        await view.openDraft('long');
        view.setOrderType('limit');
        view.placeDraft();
        expect(engine.pendingOrders).toHaveLength(0);
        expect(host.textContent).toContain('A limit price must differ from the current price');
    });

    it('market orders still fill at the close, with trailing when asked', async () => {
        const { view, engine } = setup();
        await view.openDraft('long');
        view.setTrail(true, 2);
        view.placeDraft();
        expect(engine.openTrades).toHaveLength(1);
        const t = engine.openTrades[0]!;
        expect(t.entry).toBeCloseTo(LAST_CLOSE);
        expect(t.trailPct).toBe(2);
        expect(t.initialSl).toBe(t.sl);
    });

    it('cancelling a pending order removes it and its lines', async () => {
        const { view, engine, lineIds } = setup();
        await view.openDraft('long');
        view.setOrderType('limit');
        view.setLimitPrice(100.5);
        view.placeDraft();
        view.cancelPendingOrder(engine.pendingOrders[0]!.id);
        expect(engine.pendingOrders).toHaveLength(0);
        expect(lineIds()).toEqual([]);
    });

    it('a replay that moves cancels pending orders and running trades', async () => {
        const { view, engine, lineIds, emitReplay } = setup();
        await view.openDraft('long');
        view.placeDraft();
        await view.openDraft('long');
        view.setOrderType('limit');
        view.setLimitPrice(100.5);
        view.placeDraft();
        expect(engine.openTrades).toHaveLength(1);
        expect(engine.pendingOrders).toHaveLength(1);
        emitReplay('replay:start');
        expect(engine.openTrades).toHaveLength(0);
        expect(engine.pendingOrders).toHaveLength(0);
        expect(lineIds()).toEqual([]);
    });

    it('a used-up balance leads from the ticket to the account on the Methods tab', async () => {
        const { view, host, engine, ctx } = setup();
        // one old trade that risked more than the whole account and was stopped out
        methodsOf(ctx).setAccount(null, { startBalance: 100, estimateRisk: 200 });
        engine.importRecords({ trades: [{ id: 'old', symbol: 'BTCUSDT', timeframe: '60', side: 'long', entry: 100, sl: 98, tp: 104, openTime: 1, closeTime: 2, exit: 98, outcome: 'sl', pip: 0.01, mfe: 0, mae: 2 }], orders: [] });
        await view.openDraft('long');
        // A browser gives no focus to a field on a page that is still hidden.
        const hiddenAtFocus: boolean[] = [];
        const focus = HTMLElement.prototype.focus;
        const spy = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement) {
            if (this.dataset.account) hiddenAtFocus.push(this.closest('[hidden]') !== null);
            focus.call(this);
        });
        host.querySelector<HTMLButtonElement>('[data-warning="no-balance"] [data-fix]')!.click();
        await flush(); // the tabs repaint a moment later
        expect(host.querySelector('[role="tab"][aria-selected="true"]')!.textContent).toContain('Methods');
        const account = host.querySelector('.vela-sim-method-card[data-method="none"]')!;
        expect(account.querySelector('details')!.open).toBe(true);
        expect(document.activeElement).toBe(account.querySelector('[data-account="startBalance"]'));
        expect(hiddenAtFocus).toEqual([false]);
        spy.mockRestore();
    });

    it('a pending order that fills notifies once', async () => {
        const { view, engine, toasts, emitChart } = setup();
        await view.openDraft('long');
        view.setOrderType('limit');
        view.setLimitPrice(100.5);
        view.placeDraft();
        emitChart('bar', nextBar(1, 100, 102, 101));
        expect(engine.openTrades).toHaveLength(1);
        expect(toasts.filter(([, kind]) => kind === 'info')).toHaveLength(1);
    });

});

/** A running market long: entry 101.9 (the last close); the stop and target come from the fake bars' average range. */
async function running(opts: { tp?: number } = {}) {
    const ctx = setup();
    await ctx.view.openDraft('long');
    if (opts.tp !== undefined) ctx.emitChart('orderLine:drag', { id: 'draft:tp', price: opts.tp });
    ctx.view.placeDraft();
    const trade = ctx.engine.openTrades[0]!;
    // one bar inside the stop and the target moves the last close to 103
    ctx.emitChart('bar', nextBar(1, 101, 104, 103));
    /** The price of one of the trade's lines. */
    const price = (part: 'entry' | 'tp' | 'sl'): number => ctx.lineOf(`open:${trade.id}:${part}`)!.price;
    return { ...ctx, id: trade.id, price, trade: () => ctx.engine.openTrades[0]! };
}

describe('a running trade', () => {
    afterEach(() => document.body.replaceChildren());

    it('lets only the stop move, and fixes a pending order until it fills', async () => {
        const { lineOf, view, engine, emitChart, id } = await running();
        expect(lineOf(`open:${id}:sl`)!.draggable).toBe(true);
        await view.openDraft('long');
        view.setOrderType('limit');
        view.setLimitPrice(100.5);
        view.placeDraft();
        const waiting = engine.pendingOrders[0]!.id;
        expect(lineOf(`pending:${waiting}:sl`)!.draggable).toBeUndefined();
        emitChart('bar', nextBar(2, 100, 102, 101));
        expect(engine.openTrades).toHaveLength(2);
        expect(lineOf(`open:${waiting}:sl`)!.draggable).toBe(true);
    });

    it('typing a tighter stop moves the trade and its line', async () => {
        const { view, id, trade, price } = await running();
        expect(view.moveStop(id, 100.5)).toBe('moved');
        expect(trade().sl).toBe(100.5);
        expect(price('sl')).toBe(100.5);
    });

    it('a looser stop or one at the price is refused with a message', async () => {
        const { view, id, trade, price, toasts } = await running();
        const sl0 = trade().sl;
        const before = toasts.length;
        expect(view.moveStop(id, 99)).toBe('loosens');
        expect(view.moveStop(id, 103)).toBe('past-price');
        expect(trade().sl).toBe(sl0);
        expect(toasts.slice(before).map(([, kind]) => kind)).toEqual(['error', 'error']);
        expect(price('sl')).toBe(sl0);
    });

    it('break-even moves the stop to the entry', async () => {
        const { view, id, trade } = await running();
        expect(view.stopToBreakeven(id)).toBe('moved');
        expect(trade().sl).toBeCloseTo(trade().entry);
    });

    it('dragging the stop on the chart goes through the same rule, when it is let go', async () => {
        const { id, trade, price, toasts, emitChart } = await running();
        const sl0 = trade().sl;
        emitChart('orderLine:drag', { id: `open:${id}:sl`, price: 100.5 });
        expect(trade().sl).toBe(sl0);
        emitChart('orderLine:drop', { id: `open:${id}:sl`, price: 100.5 });
        expect(trade().sl).toBe(100.5);
        const before = toasts.length;
        emitChart('orderLine:drop', { id: `open:${id}:sl`, price: 99.5 });
        expect(trade().sl).toBe(100.5);
        expect(price('sl')).toBe(100.5);
        expect(toasts.slice(before).some(([, kind]) => kind === 'error')).toBe(true);
    });

    it('the entry and the target cannot be moved', async () => {
        const { id, trade, price, lineOf, emitChart } = await running();
        const { entry, tp } = trade();
        expect([lineOf(`open:${id}:entry`)!.draggable, lineOf(`open:${id}:tp`)!.draggable]).toEqual([undefined, undefined]);
        emitChart('orderLine:drop', { id: `open:${id}:entry`, price: 102.4 });
        emitChart('orderLine:drop', { id: `open:${id}:tp`, price: 120 });
        expect([price('entry'), price('tp')]).toEqual([entry, tp]);
        expect([trade().entry, trade().tp]).toEqual([entry, tp]);
    });

    it('a trailing stop keeps its line in step', async () => {
        const { view, id, trade, price, emitChart } = await running({ tp: 150 });
        const sl0 = trade().sl;
        expect(view.setTradeTrail(id, 1)).toBe(true);
        emitChart('bar', nextBar(2, 104, 120, 118)); // candidate 118.8 is not below the close 118
        expect(trade().sl).toBe(sl0);
        emitChart('bar', nextBar(3, 119, 121, 120)); // peak 121 less 1%
        expect(trade().sl).toBeCloseTo(119.79);
        expect(price('sl')).toBeCloseTo(119.79);
    });

    it('a stop hit closes the trade and takes its lines away, with the positive R in the message', async () => {
        const { view, id, engine, lineIds, toasts, emitChart, trade } = await running();
        const r = ((102.4 - 101.9) / (101.9 - trade().sl)).toFixed(2); // measured on the original risk
        expect(view.moveStop(id, 102.4)).toBe('moved');
        emitChart('bar', nextBar(2, 102, 104, 103));
        expect(engine.openTrades).toHaveLength(0);
        expect(engine.history[0]).toEqual(expect.objectContaining({ exit: 102.4, outcome: 'sl' }));
        await flush(); // the lines stay until the closing screenshot has been taken
        await flush();
        expect(lineIds()).toEqual([]);
        expect(toasts.some(([m]) => m.includes(`${r}R`))).toBe(true);
    });

    it('an invalid trailing distance is refused', async () => {
        const { view, id, trade, toasts } = await running();
        const before = toasts.length;
        expect(view.setTradeTrail(id, 0)).toBe(false);
        expect(trade().trailPct).toBeUndefined();
        expect(toasts.slice(before).map(([, kind]) => kind)).toEqual(['error']);
    });
});

describe('after review: the lines of a running trade', () => {
    afterEach(() => document.body.replaceChildren());

    it('clicking the trailing switch updates the card at once, even though the switch has focus', async () => {
        const { view, id, host } = await running();
        const toggle = host.querySelector<HTMLInputElement>('[data-trade] label input')!;
        toggle.focus();
        view.setTradeTrail(id, 1);
        expect(host.querySelector('[data-trade]')!.textContent).toContain('Trailing 1%');
    });

    it('a trade that closes while a card field has focus loses its card', async () => {
        const { host, engine, emitChart } = await running();
        host.querySelector<HTMLInputElement>('[data-trade] input[aria-label="Stop loss"]')!.focus();
        emitChart('bar', nextBar(2, 103, 120, 119)); // reaches the take profit
        expect(engine.openTrades).toHaveLength(0);
        expect(host.querySelectorAll('.vela-sim-controls')).toHaveLength(0);
    });

    it("a chart showing another market gets none of the trade's lines, and the old chart is left clear", async () => {
        const a = await running();
        const b = makeFakeChart();
        (b.chart.market as { symbol: string }).symbol = 'ETHUSDT';
        a.view.bindChart(b.chart);
        expect([a.lineIds(), b.lineIds()]).toEqual([[], []]);
        const sl = a.trade().sl;
        a.emitChart('orderLine:drop', { id: `open:${a.id}:sl`, price: 100.5 }); // the old chart is no longer listened to
        expect(a.trade().sl).toBe(sl);
        a.view.bindChart(a.chart);
        expect(a.lineIds()).toContain(`open:${a.id}:sl`);
    });
});

const failingStore = (): EvidenceStore => {
    const boom = (): Promise<never> => Promise.reject(new Error('quota'));
    return { putWindow: boom, getWindow: boom, putShot: boom, getShot: boom, removeShot: boom, remove: boom, clear: boom };
};
const hitTarget = () => nextBar(1, 100, 110, 108);

describe('the trade journal in the panel', () => {
    afterEach(() => document.body.replaceChildren());

    async function placeMarket(t: ReturnType<typeof setup>): Promise<string> {
        await t.view.openDraft('long');
        t.view.placeDraft();
        return t.engine.openTrades[0]!.id;
    }

    it('saves a context that ends at the placement bar, whatever the provider has loaded', async () => {
        const later = Array.from({ length: 5 }, (_, i) => ({ time: bars[19]!.time + (i + 1) * HOUR, open: 1, high: 1, low: 1, close: 1, volume: 1 }));
        const t = setup({ providerBars: [...bars, ...later] });
        const id = await placeMarket(t);
        t.emitChart('bar', hitTarget());
        await flush();
        const w = (await t.store.getWindow(id))!;
        expect(w.map((c) => c[0])).toEqual([...bars.map((b) => b.time), hitTarget().time]);
        expect(w.every((c) => c[4] !== 1)).toBe(true);
    });

    it('adds each revealed bar, the closing bar included, and stops at the close', async () => {
        const t = setup();
        const id = await placeMarket(t);
        t.emitChart('bar', nextBar(1, 100, 102, 101));
        t.emitChart('bar', nextBar(2, 100, 110, 108));
        t.emitChart('bar', nextBar(3, 100, 101, 100));
        await flush();
        const w = (await t.store.getWindow(id))!;
        expect(w[w.length - 1]![0]).toBe(nextBar(2, 0, 0, 0).time);
    });

    it("takes an open shot and a close shot, and the trade's lines are on the chart for both", async () => {
        const seen: string[][] = [];
        let read = (): string[] => [];
        const t = setup({ capture: () => (seen.push(read()), SHOT) });
        read = t.lineIds;
        const id = await placeMarket(t);
        await flush();
        t.emitChart('bar', hitTarget());
        await flush();
        expect(await t.store.getShot(id, 'open')).toBe(SHOT);
        expect(await t.store.getShot(id, 'close')).toBe(SHOT);
        expect(seen).toHaveLength(2);
        expect(seen[0]).toContain(`open:${id}:entry`);
        expect(seen[1]).toContain(`closing:${id}:entry`);
        expect(t.lineIds()).toEqual([]);
    });

    it('a manual close takes the close shot too', async () => {
        const t = setup();
        const id = await placeMarket(t);
        t.emitChart('bar', nextBar(1, 100, 102, 101));
        t.view.closeTrade(id);
        await flush();
        expect(await t.store.getShot(id, 'close')).toBe(SHOT);
        expect(await t.store.getWindow(id)).toBeDefined();
    });

    it('a cancelled order is logged, keeps its candles, loses its open shot, and leaves the statistics alone', async () => {
        const t = setup();
        const before = computeStats(t.engine.history);
        t.view.setOrderType('limit');
        await t.view.openDraft('long');
        t.view.placeDraft();
        const id = t.engine.pendingOrders[0]!.id;
        await flush();
        expect(await t.store.getShot(id, 'open')).toBe(SHOT);
        t.view.cancelPendingOrder(id);
        await flush();
        expect(t.engine.orderLog).toEqual([expect.objectContaining({ id, outcome: 'cancelled', reason: 'user' })]);
        expect(t.engine.history).toHaveLength(0);
        expect(computeStats(t.engine.history)).toEqual(before);
        expect(await t.store.getShot(id, 'open')).toBeUndefined();
        expect((await t.store.getWindow(id))!.length).toBeGreaterThan(0);
    });

    it('ending the replay logs waiting orders as not filled and forgets running trades', async () => {
        const t = setup();
        const running = await placeMarket(t);
        t.view.setOrderType('limit');
        await t.view.openDraft('short');
        t.view.placeDraft();
        const waiting = t.engine.pendingOrders[0]!.id;
        await flush();
        t.emitReplay('replay:end');
        await flush();
        expect(t.engine.orderLog).toEqual([expect.objectContaining({ id: waiting, outcome: 'unfilled', reason: 'replay' })]);
        expect(t.engine.history).toHaveLength(0);
        expect(await t.store.getWindow(running)).toBeUndefined();
        expect(await t.store.getShot(running, 'open')).toBeUndefined();
        expect(await t.store.getShot(waiting, 'open')).toBeUndefined();
        expect(await t.store.getWindow(waiting)).toBeDefined();
    });

    it('removing a trade or clearing the history empties the store', async () => {
        const t = setup();
        const first = await placeMarket(t);
        t.emitChart('bar', hitTarget());
        await flush();
        t.engine.removeFromHistory(first);
        await flush();
        expect(await t.store.getWindow(first)).toBeUndefined();
        expect(await t.store.getShot(first, 'close')).toBeUndefined();
        const second = await placeMarket(t);
        t.emitChart('bar', nextBar(2, 100, 110, 108));
        await flush();
        expect(await t.store.getWindow(second)).toBeDefined();
        t.engine.clearHistory();
        await flush();
        expect(await t.store.getWindow(second)).toBeUndefined();
    });

    it('a store that fails never blocks placing, closing, cancelling, or removing, and one toast says so', async () => {
        const t = setup({ store: failingStore() });
        const id = await placeMarket(t);
        t.emitChart('bar', hitTarget());
        await flush();
        expect(t.engine.history.map((x) => x.id)).toEqual([id]);
        t.view.setOrderType('limit');
        await t.view.openDraft('long');
        t.view.placeDraft();
        t.view.cancelPendingOrder(t.engine.pendingOrders[0]!.id);
        t.engine.removeFromHistory(id);
        await flush();
        expect(t.engine.orderLog).toHaveLength(1);
        expect(t.toasts.filter(([m, kind]) => kind === 'error' && m.includes('candles or screenshots'))).toHaveLength(1);
    });

    it('with screenshots off, the candles are still saved', async () => {
        const t = setup();
        t.evidence.screenshots = false;
        const id = await placeMarket(t);
        t.emitChart('bar', hitTarget());
        await flush();
        expect(await t.store.getShot(id, 'open')).toBeUndefined();
        expect(await t.store.getShot(id, 'close')).toBeUndefined();
        expect(await t.store.getWindow(id)).toBeDefined();
    });

    it('labels typed before placing go onto the trade; tags stay for the next order, the note clears', async () => {
        const t = setup();
        await t.view.openDraft('long');
        const tags = t.host.querySelector<HTMLInputElement>('.vela-sim-form input[aria-label="Tags"]')!;
        const note = t.host.querySelector<HTMLInputElement>('.vela-sim-form input[aria-label="Note"]')!;
        tags.value = 'breakout, pullback';
        note.value = 'why';
        t.view.placeDraft();
        expect(t.engine.openTrades[0]).toEqual(expect.objectContaining({ tags: ['breakout', 'pullback'], note: 'why' }));
        expect(note.value).toBe('');
        expect(tags.value).toBe('breakout, pullback');
    });

    it('saves and restores the order log and the screenshot setting with the document', async () => {
        const t = setup();
        t.view.setOrderType('limit');
        await t.view.openDraft('long');
        t.view.placeDraft();
        t.view.cancelPendingOrder(t.engine.pendingOrders[0]!.id);
        t.evidence.screenshots = false;
        const saved = JSON.parse(JSON.stringify(serializeSim(t.engine, t.pips, t.evidence, new MethodBook())));
        expect(saved.orders).toHaveLength(1);
        expect(saved.settings).toEqual({ screenshots: false });
        const engine = new SimulationEngine();
        const evidence = new TradeEvidence(null, () => {});
        restoreSim(saved, engine, new PipSizes(), evidence, new MethodBook());
        expect(engine.orderLog).toEqual(t.engine.orderLog);
        expect(evidence.screenshots).toBe(false);
        const old = new SimulationEngine();
        restoreSim({ trades: [] }, old, new PipSizes(), new TradeEvidence(null, () => {}), new MethodBook());
        expect(old.history).toHaveLength(0);
        expect(serializeSim(new SimulationEngine(), new PipSizes(), new TradeEvidence(null, () => {}), new MethodBook())).toBeUndefined();
    });
});

describe('the journal pages', () => {
    afterEach(() => document.body.replaceChildren());

    /** A closed trade with tags, a cancelled limit order, and a pip size: a history worth exporting. */
    async function journal(t: ReturnType<typeof setup>): Promise<string> {
        await t.view.openDraft('long');
        t.view.placeDraft();
        const id = t.engine.openTrades[0]!.id;
        t.engine.setLabels(id, { tags: ['breakout'], note: 'plan' });
        t.emitChart('bar', hitTarget());
        await flush();
        t.view.setOrderType('limit');
        await t.view.openDraft('long');
        t.view.placeDraft();
        t.view.cancelPendingOrder(t.engine.pendingOrders[0]!.id);
        t.view.setOrderType('market');
        t.pips.set('BTCUSDT', 0.5);
        await flush();
        return id;
    }

    /** Open the History tab through its trigger, as a user does. */
    const showHistory = async (t: ReturnType<typeof setup>): Promise<void> => {
        [...t.host.querySelectorAll<HTMLButtonElement>('[role="tablist"] button')].find((b) => b.textContent!.trim().startsWith('History'))!.click();
        await flush();
    };

    const field = (host: HTMLElement, card: string, label: 'Tags' | 'Note'): HTMLInputElement => host.querySelector<HTMLInputElement>(`${card} input[aria-label="${label}"]`)!;
    const change = (input: HTMLInputElement, value: string): void => {
        input.value = value;
        input.dispatchEvent(new Event('change'));
    };

    it('tags and a note can be edited on a running trade, a waiting order, and a closed trade', async () => {
        const t = setup();
        await t.view.openDraft('long');
        t.view.placeDraft();
        const id = t.engine.openTrades[0]!.id;
        change(field(t.host, `[data-trade="${id}"]`, 'Tags'), 'a, b');
        change(field(t.host, `[data-trade="${id}"]`, 'Note'), 'note one');
        expect(t.engine.openTrades[0]).toEqual(expect.objectContaining({ tags: ['a', 'b'], note: 'note one' }));
        t.view.setOrderType('limit');
        await t.view.openDraft('short');
        t.view.placeDraft();
        const waiting = t.engine.pendingOrders[0]!.id;
        change(field(t.host, `[data-pending="${waiting}"]`, 'Tags'), 'limit');
        expect(t.engine.pendingOrders[0]!.tags).toEqual(['limit']);
        t.emitChart('bar', hitTarget());
        await flush();
        change(field(t.host, `[data-trade="${id}"]`, 'Tags'), 'closed');
        expect(t.engine.history.find((x) => x.id === id)!.tags).toEqual(['closed']);
        expect(t.engine.history.find((x) => x.id === id)!.note).toBe('note one');
    });

    it('lists orders that never filled apart from the trades, and removing one drops its candles', async () => {
        const t = setup();
        await journal(t);
        const record = t.engine.orderLog[0]!;
        const card = t.host.querySelector(`[data-record="${record.id}"]`)!;
        expect(card.textContent).toContain('Cancelled');
        expect(t.host.querySelectorAll('[data-trade]')).toHaveLength(1);
        card.querySelector<HTMLButtonElement>('button[aria-label="Remove order"]')!.click();
        await flush();
        expect(t.engine.orderLog).toHaveLength(0);
        expect(await t.store.getWindow(record.id)).toBeUndefined();
    });

    it('shows the two screenshots of a closed trade and opens them larger', async () => {
        const t = setup();
        const id = await journal(t);
        await showHistory(t);
        const thumbs = [...t.host.querySelectorAll<HTMLImageElement>(`[data-trade="${id}"] .vela-sim-shots img`)];
        expect(thumbs.map((img) => img.getAttribute('src'))).toEqual([SHOT, SHOT]);
        const before = t.host.querySelectorAll('img').length;
        t.host.querySelector<HTMLElement>(`[data-trade="${id}"] .vela-sim-shot`)!.click();
        await flush();
        expect(t.host.querySelectorAll('img').length).toBe(before + 2);
    });

    it('shows no screenshot strip for a trade saved without shots', async () => {
        const t = setup();
        t.engine.restoreHistory({ trades: [{ id: 'old', symbol: 'BTCUSDT', timeframe: '60', side: 'long', entry: 100, sl: 95, tp: 110, openTime: 1, pip: 1, mfe: 5, mae: 1, closeTime: 2, exit: 110, outcome: 'tp' }] });
        await flush();
        expect(t.host.querySelector('[data-trade="old"]')).not.toBeNull();
        expect(t.host.querySelector('[data-trade="old"] .vela-sim-shots')).toBeNull();
    });

    it('exports a backup that holds exactly what the engine, the store, and the pip sizes hold', async () => {
        const downloads: Download[] = [];
        const t = setup({ downloads });
        await journal(t);
        await t.view.exportBackup();
        expect(downloads).toHaveLength(1);
        expect(downloads[0]!.filename).toMatch(/^vela-trades-\d{4}-\d{2}-\d{2}\.json$/);
        const parsed = parseBackup(downloads[0]!.text);
        if (!parsed.ok) throw new Error('unreadable');
        const ids = [...t.engine.history, ...t.engine.orderLog].map((x) => x.id);
        const data = await t.evidence.read(ids);
        expect(parsed.backup.trades).toEqual(t.engine.history);
        expect(parsed.backup.orders).toEqual(t.engine.orderLog);
        expect(parsed.backup.windows).toEqual(data.windows);
        expect(parsed.backup.images).toEqual(data.images);
        expect(parsed.backup.pipSizes).toEqual({ BTCUSDT: 0.5 });
        expect(Object.keys(parsed.backup.images)).toHaveLength(1);
    });

    it('leaves the screenshots out of the backup when that switch is off', async () => {
        const downloads: Download[] = [];
        const t = setup({ downloads });
        await journal(t);
        t.host.querySelector<HTMLInputElement>('input[aria-label="Include screenshots in backup"]')!.click();
        await t.view.exportBackup();
        const parsed = parseBackup(downloads[0]!.text);
        expect(parsed.ok && parsed.backup.images).toEqual({});
        expect(parsed.ok && Object.keys(parsed.backup.windows).length).toBeGreaterThan(0);
    });

    it('exports the dataset: one line for the trade and one for the order', async () => {
        const downloads: Download[] = [];
        const t = setup({ downloads });
        const id = await journal(t);
        await t.view.exportDataset();
        expect(downloads[0]!.filename).toMatch(/^vela-dataset-\d{4}-\d{2}-\d{2}\.jsonl$/);
        const rows = downloads[0]!.text.trimEnd().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
        expect(rows.map((r) => r.id)).toEqual([id, t.engine.orderLog[0]!.id]);
        expect(rows[0]).toEqual(expect.objectContaining({ schema: 2, tags: ['breakout'], note: 'plan', outcome: 'tp' }));
        expect(rows[1]).toEqual(expect.objectContaining({ outcome: 'cancelled', result_r: null }));
    });

    it('an exported backup imports into a fresh simulator with every field the same', async () => {
        const downloads: Download[] = [];
        const a = setup({ downloads });
        await journal(a);
        await a.view.exportBackup();
        const b = setup();
        await b.view.importText(downloads[0]!.text);
        expect(b.engine.history).toEqual(a.engine.history);
        expect(b.engine.orderLog).toEqual(a.engine.orderLog);
        const ids = [...a.engine.history, ...a.engine.orderLog].map((x) => x.id);
        expect(await b.evidence.read(ids)).toEqual(await a.evidence.read(ids));
        expect(b.pips.toJSON()).toEqual(a.pips.toJSON());
        await showHistory(b);
        expect(b.host.querySelectorAll(`[data-trade="${a.engine.history[0]!.id}"] .vela-sim-shots img`)).toHaveLength(2);
    });

    it('importing the same file twice adds nothing the second time and says so', async () => {
        const downloads: Download[] = [];
        const a = setup({ downloads });
        await journal(a);
        await a.view.exportBackup();
        const b = setup();
        await b.view.importText(downloads[0]!.text);
        await b.view.importText(downloads[0]!.text);
        expect(b.engine.history).toHaveLength(1);
        expect(b.engine.orderLog).toHaveLength(1);
        expect(b.toasts[b.toasts.length - 2]![0]).toContain('2 added');
        expect(b.toasts[b.toasts.length - 1]![0]).toContain('2 already present');
    });

    it('never overwrites a trade it already has, and keeps a pip size already set', async () => {
        const downloads: Download[] = [];
        const a = setup({ downloads });
        const id = await journal(a);
        await a.view.exportBackup();
        const b = setup();
        b.engine.restoreHistory({ trades: [{ ...a.engine.history[0]!, entry: 99, id }] });
        b.pips.set('BTCUSDT', 2);
        await b.view.importText(downloads[0]!.text);
        expect(b.engine.history[0]!.entry).toBe(99);
        expect(b.pips.get('BTCUSDT')).toBe(2);
    });

    it('a file it cannot use changes nothing and says why', async () => {
        const t = setup();
        await journal(t);
        const before = JSON.stringify(t.engine.toJSON());
        const toasts = t.toasts.length;
        for (const text of ['not json', JSON.stringify({ format: 'x', version: 1 }), JSON.stringify({ format: 'vela.tradingSim', version: 99 })]) await t.view.importText(text);
        expect(JSON.stringify(t.engine.toJSON())).toBe(before);
        expect(t.toasts.slice(toasts).map(([, kind]) => kind)).toEqual(['error', 'error', 'error']);
        expect(t.toasts.slice(toasts).map(([m]) => m)).toEqual(['That file is not valid JSON.', 'That file is not a Vela trade backup.', 'That backup was made by a newer version.']);
    });

    it('a replay step does not rebuild the cards while a tag field is being typed in', async () => {
        const t = setup();
        await t.view.openDraft('long');
        t.view.placeDraft();
        const id = t.engine.openTrades[0]!.id;
        const input = field(t.host, `[data-trade="${id}"]`, 'Tags');
        input.focus();
        input.value = 'half typed';
        t.emitChart('bar', nextBar(1, 100, 102, 101));
        expect(field(t.host, `[data-trade="${id}"]`, 'Tags')).toBe(input);
        expect(input.value).toBe('half typed');
    });

    it('keeps the history cards while a tag field there is being typed in', async () => {
        const t = setup();
        const id = await journal(t);
        const input = field(t.host, `[data-trade="${id}"]`, 'Tags');
        input.focus();
        t.emitReplay('replay:step');
        expect(field(t.host, `[data-trade="${id}"]`, 'Tags')).toBe(input);
    });

    it('lets the screenshot setting be switched and saved', async () => {
        const t = setup();
        await journal(t);
        const state: string[] = [];
        (t.ctx as { stateChanged: () => void }).stateChanged = () => void state.push('changed');
        t.host.querySelector<HTMLInputElement>('input[aria-label="Save screenshots"]')!.click();
        expect(t.evidence.screenshots).toBe(false);
        expect(state.length).toBeGreaterThan(0);
    });
});

describe('after review', () => {
    afterEach(() => document.body.replaceChildren());
    const showHistory = async (t: ReturnType<typeof setup>): Promise<void> => {
        [...t.host.querySelectorAll<HTMLButtonElement>('[role="tablist"] button')].find((b) => b.textContent!.trim().startsWith('History'))!.click();
        await flush();
    };

    it('the placement candle is the bar the replay showed, not the provider\'s finished version of it', async () => {
        const finished = { ...bars[19]!, high: 150, low: 90, close: 120 };
        const t = setup({ providerBars: [...bars.slice(0, 19), finished] });
        const shown = { time: bars[19]!.time, open: 100, high: 101, low: 99.5, close: 100.4, volume: 1 };
        t.emitChart('bar', shown); // the bar still forming when the user pauses
        await t.view.openDraft('long');
        t.view.placeDraft();
        const id = t.engine.openTrades[0]!.id;
        expect(t.engine.openTrades[0]!.entry).toBe(shown.close);
        t.emitChart('bar', nextBar(1, 100, 110, 108));
        await flush();
        const w = (await t.store.getWindow(id))!;
        const placement = w.find((c) => c[0] === shown.time)!;
        expect([placement[2], placement[3], placement[4]]).toEqual([shown.high, shown.low, shown.close]);
    });

    it('does not read screenshots for a History tab nobody has opened, and shows them once it opens', async () => {
        const store = new MemoryEvidenceStore();
        const reads = { n: 0 };
        const getShot = store.getShot.bind(store);
        store.getShot = async (id, kind) => (reads.n++, getShot(id, kind));
        const t = setup({ store });
        await t.view.openDraft('long');
        t.view.placeDraft();
        const id = t.engine.openTrades[0]!.id;
        t.emitChart('bar', nextBar(1, 100, 110, 108));
        await flush();
        expect(reads.n).toBe(0);
        await showHistory(t);
        expect(reads.n).toBeGreaterThan(0);
        expect(t.host.querySelectorAll(`[data-trade="${id}"] .vela-sim-shots img`)).toHaveLength(2);
    });

    it('a replay step does not rebuild the History cards, a real change does', async () => {
        const t = setup();
        await t.view.openDraft('long');
        t.view.placeDraft();
        const id = t.engine.openTrades[0]!.id;
        t.emitChart('bar', nextBar(1, 100, 110, 108));
        await flush();
        await showHistory(t);
        const card = t.host.querySelector(`[data-trade="${id}"]`)!;
        t.emitReplay('replay:step');
        t.emitChart('bar', nextBar(2, 100, 102, 101));
        expect(t.host.querySelector(`[data-trade="${id}"]`)).toBe(card);
        t.engine.setLabels(id, { tags: ['x'] });
        expect(t.host.querySelector(`[data-trade="${id}"]`)).not.toBe(card);
    });
});

describe('backups and methods', () => {
    /** One closed trade under `methodId`, run through the real engine. */
    function closedTrade(methodId?: string) {
        const e = new SimulationEngine();
        e.place({ symbol: 'BTCUSDT', timeframe: '60', side: 'long', entry: 100, sl: 90, tp: 120, openTime: HOUR, pip: 0.01, ...(methodId ? { methodId } : {}) });
        e.onBar('BTCUSDT', '60', { time: 2 * HOUR, low: 85, high: 101, close: 88 });
        return e.history[0]!;
    }
    const method = { id: 'm_sr', name: 'S&R', createdAt: 5 };
    const build = (over: Partial<Parameters<typeof buildBackup>[0]> = {}) =>
        buildBackup({ trades: [], orders: [], pipSizes: {}, windows: {}, images: {}, includeImages: false, now: 9, methods: [], ...over });

    it('a backup carries the methods and each trade\'s method', () => {
        const trade = closedTrade(method.id);
        const parsed = parseBackup(JSON.stringify(build({ trades: [trade], methods: [method] })));
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(parsed.backup.methods).toEqual([method]);
        expect(parsed.backup.trades[0]!.methodId).toBe(method.id);
    });

    it('writes no methods key when there are none, and a backup from before methods still imports', () => {
        const backup = build({ trades: [closedTrade()] });
        expect('methods' in backup).toBe(false);
        const parsed = parseBackup(JSON.stringify(backup));
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(parsed.backup.methods).toEqual([]);
        expect(parsed.backup.trades).toHaveLength(1);
    });

    it('malformed methods in a backup are dropped, not fatal', () => {
        const raw = { ...build({ trades: [closedTrade()] }), methods: [{ id: 1 }, method, { id: 'x', name: '' }, 'junk'] };
        const parsed = parseBackup(JSON.stringify(raw));
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(parsed.backup.methods).toEqual([method]);
    });

    it('the dataset names each row\'s method, null for none', () => {
        const rows = buildDataset({ trades: [closedTrade(method.id), closedTrade()], orders: [], windows: {} }).trim().split('\n').map((l) => JSON.parse(l));
        expect(rows.map((r) => r.method_id)).toEqual([method.id, null]);
    });
});

describe('methods are saved with the simulator', () => {
    const quiet = () => new TradeEvidence(null, () => {});

    it('the saved payload round-trips the methods and the active one', () => {
        const book = new MethodBook();
        const r = book.add('S&R', 1);
        if (!r.ok) throw new Error('add');
        book.setActive(r.method.id);
        book.recordSession(r.method.id, { symbol: 'binance:BTCUSDT', timeframe: '60', cursorTime: 7 });
        const saved = JSON.parse(JSON.stringify(serializeSim(new SimulationEngine(), new PipSizes(), quiet(), book)));
        const copy = new MethodBook();
        restoreSim(saved, new SimulationEngine(), new PipSizes(), quiet(), copy);
        expect(copy.toJSON()).toEqual(book.toJSON());
    });

    it('a payload with methods but no trades is still saved', () => {
        const book = new MethodBook();
        book.add('S&R', 1);
        expect(serializeSim(new SimulationEngine(), new PipSizes(), quiet(), book)).toBeDefined();
    });

    it('importing a backup adds its methods without touching existing ones, renaming a clash', async () => {
        const t = setup();
        const book = methodsOf(t.ctx);
        book.add('S&R', 1, 'm_a');
        const trade = (() => {
            const e = new SimulationEngine();
            e.place({ symbol: 'BTCUSDT', timeframe: '60', side: 'long', entry: 100, sl: 90, tp: 120, openTime: HOUR, pip: 0.01, methodId: 'm_b' });
            e.onBar('BTCUSDT', '60', { time: 2 * HOUR, low: 85, high: 101, close: 88 });
            return e.history[0]!;
        })();
        const backup = buildBackup({ trades: [trade], orders: [], pipSizes: {}, windows: {}, images: {}, includeImages: false, now: 1, methods: [{ id: 'm_b', name: 'S&R', createdAt: 2 }, { id: 'm_c', name: 'Breakout', createdAt: 3 }, { id: 'm_a', name: 'Other', createdAt: 4 }] });
        await t.view.importText(JSON.stringify(backup));
        expect(book.methods.map((m) => [m.id, m.name])).toEqual([['m_a', 'S&R'], ['m_b', 'S&R (2)'], ['m_c', 'Breakout']]);
        expect(t.engine.history[0]!.methodId).toBe('m_b');
    });

    it('an exported backup carries the methods', async () => {
        const downloads: Download[] = [];
        const t = setup({ downloads });
        methodsOf(t.ctx).add('S&R', 1, 'm_x');
        await t.view.exportBackup();
        expect(JSON.parse(downloads[0]!.text).methods).toEqual([{ id: 'm_x', name: 'S&R', createdAt: 1 }]);
    });

    it('a change to the methods asks the shell to save', () => {
        const t = setup();
        const saved = vi.fn();
        (t.ctx as { stateChanged: () => void }).stateChanged = saved;
        methodsOf(t.ctx).add('S&R', 1);
        expect(saved).toHaveBeenCalled();
    });
});

describe('the Methods tab', () => {
    /** A closed BTCUSDT long under `methodId`: a win at its target (+2R) or a loss at its stop (−1R). */
    function closeOne(engine: SimulationEngine, outcome: 'tp' | 'sl', methodId?: string): void {
        const t = engine.place({ symbol: 'BTCUSDT', timeframe: '60', side: 'long', entry: 100, sl: 90, tp: 120, openTime: HOUR, pip: 0.01, ...(methodId ? { methodId } : {}) })!;
        const bar = outcome === 'tp' ? { time: 2 * HOUR, low: 99, high: 125, close: 121 } : { time: 2 * HOUR, low: 85, high: 101, close: 88 };
        engine.onBar('BTCUSDT', '60', bar);
        expect(engine.history.some((x) => x.id === t.id)).toBe(true);
    }
    const card = (host: HTMLElement, id: string): HTMLElement | null => host.querySelector<HTMLElement>(`.vela-sim-method-card[data-method="${id}"]`);
    const button = (root: HTMLElement, text: string): HTMLButtonElement => [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement;
    const addMethod = (host: HTMLElement, name: string): void => {
        const input = host.querySelector<HTMLInputElement>('.vela-sim-methods input[aria-label="Method name"]')!;
        input.value = name;
        button(host.querySelector('.vela-sim-methods')!, 'Add method').click();
    };

    it('shows one card per method with its trades, win rate and net R', () => {
        const t = setup();
        const book = methodsOf(t.ctx);
        addMethod(t.host, 'S&R');
        addMethod(t.host, 'Breakout');
        const [sr, bo] = book.methods;
        closeOne(t.engine, 'tp', sr!.id);
        closeOne(t.engine, 'sl', sr!.id);
        closeOne(t.engine, 'tp', bo!.id);
        const fmt = t.ctx.i18n.format;
        const srText = card(t.host, sr!.id)!.textContent!;
        expect(srText).toContain('S&R');
        expect(srText).toContain('2 trades');
        // the same figures, written the same way, as the Stats tab: an unsigned win rate, a signed result in R
        expect(srText).toContain(fmt.percent(50, { decimals: 1, signed: false }));
        expect(srText).not.toMatch(/\+[\d.]+%/);
        expect(srText).toContain('+1.00R');
        const boText = card(t.host, bo!.id)!.textContent!;
        expect(boText).toContain('1 trade');
        expect(boText).toContain(fmt.percent(100, { decimals: 1, signed: false }));
    });

    it('a trade without a method, or with a deleted one, shows on the No method card', () => {
        const t = setup();
        closeOne(t.engine, 'tp');
        closeOne(t.engine, 'sl', 'm_gone');
        const none = card(t.host, 'none')!;
        expect(none.textContent).toContain('No method');
        expect(none.textContent).toContain('2 trades');
        expect(none.textContent).toContain('+1.00R'); // +2R −1R
        expect(button(none, 'Rename')).toBeUndefined();
        expect(button(none, 'Delete method')).toBeUndefined();
    });

    it('always shows the No method card, so that its account can be set', () => {
        const t = setup();
        addMethod(t.host, 'S&R');
        closeOne(t.engine, 'tp', methodsOf(t.ctx).methods[0]!.id);
        expect(card(t.host, 'none')!.textContent).toContain('0 trades');
    });

    const newBalance = (host: HTMLElement): HTMLInputElement => host.querySelector<HTMLInputElement>('.vela-sim-methods [data-add="startBalance"]')!;
    const field = (host: HTMLElement, id: string, name: string): HTMLInputElement => card(host, id)!.querySelector<HTMLInputElement>(`[data-account="${name}"]`)!;
    const setField = (host: HTMLElement, id: string, name: string, text: string): void => {
        const input = field(host, id, name);
        input.value = text;
        input.dispatchEvent(new Event('change'));
    };
    const balanceOf = (host: HTMLElement, id: string): string => card(host, id)!.querySelector('[data-balance]')!.textContent!;
    const section = (host: HTMLElement, id: string): HTMLDetailsElement => card(host, id)!.querySelector('details')!;

    it('creates a method with its start balance, prefilled with 10000', () => {
        const t = setup();
        expect(newBalance(t.host).value).toBe('10000');
        newBalance(t.host).value = '5000';
        addMethod(t.host, 'Breakout');
        const id = methodsOf(t.ctx).methods[0]!.id;
        expect(methodsOf(t.ctx).accountOf(id)).toEqual({ startBalance: 5000 });
        expect(balanceOf(t.host, id)).toBe('Balance $5,000.00');
        expect(newBalance(t.host).value).toBe('10000');
    });

    it('adds no method with a start balance that cannot be used, and says why', () => {
        const t = setup();
        for (const text of ['0', 'abc', '', '2000000000']) {
            newBalance(t.host).value = text;
            addMethod(t.host, 'S&R');
            expect(methodsOf(t.ctx).methods).toHaveLength(0);
            expect(t.host.querySelector('.vela-sim-method-error')!.textContent).toBe('A start balance must be a positive number');
        }
    });

    it('saves the start balance of "No method" with no trades', () => {
        const t = setup();
        setField(t.host, 'none', 'startBalance', '2500');
        expect(serializeSim(t.engine, t.pips, t.evidence, methodsOf(t.ctx))!.settings).toMatchObject({ account: { startBalance: 2500 } });
        expect(balanceOf(t.host, 'none')).toBe('Balance $2,500.00');
    });

    it('refuses 0 or text and keeps the old balance', () => {
        const t = setup();
        for (const text of ['2500', '0', 'abc', '']) setField(t.host, 'none', 'startBalance', text);
        expect(methodsOf(t.ctx).accountOf(null).startBalance).toBe(2500);
        expect(field(t.host, 'none', 'startBalance').value).toBe('2500');
        expect(t.toasts[t.toasts.length - 1]![1]).toBe('error');
    });

    it('sets the fee and the risk assumed for older trades, and an empty field goes back to the default', () => {
        const t = setup();
        const book = methodsOf(t.ctx);
        expect(field(t.host, 'none', 'feeRate').value).toBe('0.05');
        expect(field(t.host, 'none', 'estimateRisk').value).toBe('');
        expect(field(t.host, 'none', 'estimateRisk').placeholder).toBe('100');
        setField(t.host, 'none', 'feeRate', '0');
        setField(t.host, 'none', 'estimateRisk', '250');
        expect(book.accountOf(null)).toEqual({ feeRate: 0, estimateRisk: 250 });
        setField(t.host, 'none', 'feeRate', '2'); // above 1 percent
        setField(t.host, 'none', 'estimateRisk', '-5');
        expect(book.accountOf(null)).toEqual({ feeRate: 0, estimateRisk: 250 });
        setField(t.host, 'none', 'feeRate', '');
        setField(t.host, 'none', 'estimateRisk', '');
        expect(book.accountOf(null)).toEqual({});
        expect(field(t.host, 'none', 'feeRate').value).toBe('0.05');
    });

    it('moves a result to the other account when a trade changes method, and marks an estimate', () => {
        const t = setup();
        addMethod(t.host, 'S&R');
        const id = methodsOf(t.ctx).methods[0]!.id;
        closeOne(t.engine, 'tp'); // +2R with no size: 200 at 1% of 10,000
        expect(balanceOf(t.host, 'none')).toBe('Balance \u2248 $10,200.00');
        expect(card(t.host, 'none')!.textContent).toContain('includes estimates');
        t.view.moveToMethod(t.engine.history[0]!.id, id);
        expect(balanceOf(t.host, id)).toBe('Balance \u2248 $10,200.00');
        expect(balanceOf(t.host, 'none')).toBe('Balance $10,000.00');
        expect(card(t.host, 'none')!.querySelector<HTMLElement>('.vela-sim-method-footnote')!.hidden).toBe(true);
    });

    it('keeps the account section open when the cards are redrawn', () => {
        const t = setup();
        expect(section(t.host, 'none').open).toBe(false);
        section(t.host, 'none').open = true;
        section(t.host, 'none').dispatchEvent(new Event('toggle'));
        closeOne(t.engine, 'tp');
        expect(section(t.host, 'none').open).toBe(true);
    });

    it('keeps an account field being typed in while the cards update, and the balance follows once committed', () => {
        const t = setup();
        const input = field(t.host, 'none', 'startBalance');
        input.focus();
        input.value = '500';
        closeOne(t.engine, 'tp');
        expect(field(t.host, 'none', 'startBalance')).toBe(input);
        expect(input.value).toBe('500');
        expect(balanceOf(t.host, 'none')).toBe('Balance \u2248 $10,200.00');
        input.dispatchEvent(new Event('change'));
        expect(balanceOf(t.host, 'none')).toBe('Balance \u2248 $510.00');
        expect(field(t.host, 'none', 'estimateRisk').placeholder).toBe('5');
    });

    it('adding rejects a duplicate name with a message and keeps the list', () => {
        const t = setup();
        addMethod(t.host, 'S&R');
        addMethod(t.host, 's&r');
        expect(methodsOf(t.ctx).methods).toHaveLength(1);
        expect(t.host.querySelector('.vela-sim-method-error')!.textContent).toBe('A method with that name already exists');
        addMethod(t.host, '  ');
        expect(t.host.querySelector('.vela-sim-method-error')!.textContent).toBe('Name the method first');
    });

    it('renames a method from its card', () => {
        const t = setup();
        addMethod(t.host, 'S&R');
        const id = methodsOf(t.ctx).methods[0]!.id;
        button(card(t.host, id)!, 'Rename').click();
        const input = card(t.host, id)!.querySelector<HTMLInputElement>('input')!;
        input.value = 'Support & resistance';
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        expect(methodsOf(t.ctx).nameOf(id)).toBe('Support & resistance');
        expect(card(t.host, id)!.textContent).toContain('Support & resistance');
    });

    it('deleting asks twice, then moves its trades to No method', () => {
        const t = setup();
        addMethod(t.host, 'S&R');
        const id = methodsOf(t.ctx).methods[0]!.id;
        closeOne(t.engine, 'tp', id);
        button(card(t.host, id)!, 'Delete method').click();
        expect(methodsOf(t.ctx).methods).toHaveLength(1); // the first click only asks
        button(card(t.host, id)!, 'Click again: its trades move to No method').click();
        expect(methodsOf(t.ctx).methods).toHaveLength(0);
        expect(t.engine.history[0]!.methodId).toBeUndefined();
        expect(card(t.host, 'none')!.textContent).toContain('1 trade');
    });

    it('an order placed while a method is active belongs to it, and the Order tab names it', async () => {
        const t = setup();
        addMethod(t.host, 'S&R');
        const id = methodsOf(t.ctx).methods[0]!.id;
        t.view.chooseMethod(id);
        expect(t.host.querySelector('.vela-sim-method-pick')!.textContent).toContain('S&R');
        await t.view.openDraft('long');
        t.view.placeDraft();
        expect(t.engine.openTrades[0]!.methodId).toBe(id);
        t.view.chooseMethod(null);
        await t.view.openDraft('long');
        t.view.placeDraft();
        expect(t.engine.openTrades[1]!.methodId).toBeUndefined();
    });

    it('moving a closed trade to another method updates both cards', () => {
        const t = setup();
        addMethod(t.host, 'S&R');
        addMethod(t.host, 'Breakout');
        const [sr, bo] = methodsOf(t.ctx).methods;
        closeOne(t.engine, 'tp', sr!.id);
        t.view.moveToMethod(t.engine.history[0]!.id, bo!.id);
        expect(card(t.host, sr!.id)!.textContent).toContain('0 trades');
        expect(card(t.host, sr!.id)!.textContent).toContain('0.00R');
        expect(card(t.host, bo!.id)!.textContent).toContain('1 trade');
    });

    it('Continue makes the method active and opens the Order tab', async () => {
        const t = setup();
        addMethod(t.host, 'S&R');
        const id = methodsOf(t.ctx).methods[0]!.id;
        button(card(t.host, id)!, 'Continue').click();
        await flush();
        expect(methodsOf(t.ctx).activeId).toBe(id);
        expect(card(t.host, id)!.getAttribute('aria-current')).toBe('true');
    });
});

describe('continuing a method where it left off', () => {
    /** The setup's fake replay and context gain what Continue drives: start/stop and the market setters. */
    function withContinue() {
        const t = setup();
        const replay = (t.ctx as unknown as { replay: { state: { active: boolean; cursorTime: number | null }; start?: unknown; stop?: unknown } }).replay;
        const calls: string[] = [];
        replay.start = vi.fn(async ({ from }: { from: number }) => {
            calls.push(`start:${from}`);
            replay.state.active = true;
            replay.state.cursorTime = from;
        });
        replay.stop = vi.fn(() => {
            calls.push('stop');
            replay.state.active = false;
            replay.state.cursorTime = null;
        });
        const market = t.chart.market as { symbol: string; timeframe: string };
        const ctx = t.ctx as unknown as { setSymbol: (s: string) => void; setTimeframe: (tf: string) => void };
        ctx.setSymbol = (s) => {
            calls.push(`symbol:${s}`);
            market.symbol = s;
            setTimeout(() => t.emitChart('load:end', { symbol: market.symbol, timeframe: market.timeframe, bars: 10 }), 0);
        };
        ctx.setTimeframe = (tf) => {
            calls.push(`tf:${tf}`);
            market.timeframe = tf;
            setTimeout(() => t.emitChart('load:end', { symbol: market.symbol, timeframe: market.timeframe, bars: 10 }), 0);
        };
        const book = methodsOf(t.ctx);
        const r = book.add('S&R', 1);
        if (!r.ok) throw new Error('add');
        return { ...t, replay, calls, book, id: r.method.id, market };
    }
    const settle = async (): Promise<void> => {
        for (let i = 0; i < 5; i += 1) await flush();
    };

    it('switches to the saved symbol and timeframe, then restarts the replay at the saved bar', async () => {
        const c = withContinue();
        c.book.recordSession(c.id, { symbol: 'binance:ETHUSDT', timeframe: '240', cursorTime: 5 * HOUR });
        await c.view.continueMethod(c.id);
        await settle();
        expect(c.calls).toEqual(['stop', 'symbol:binance:ETHUSDT', 'tf:240', `start:${5 * HOUR}`]);
        expect(c.book.activeId).toBe(c.id);
        expect(c.market).toEqual({ symbol: 'binance:ETHUSDT', timeframe: '240' });
    });

    it('a method with no session only becomes active', async () => {
        const c = withContinue();
        await c.view.continueMethod(c.id);
        await settle();
        expect(c.calls).toEqual([]);
        expect(c.book.activeId).toBe(c.id);
    });

    it('does not switch what the chart already shows', async () => {
        const c = withContinue();
        c.replay.state.active = false;
        c.book.recordSession(c.id, { symbol: 'BTCUSDT', timeframe: '60', cursorTime: 3 * HOUR });
        await c.view.continueMethod(c.id);
        await settle();
        expect(c.calls).toEqual([`start:${3 * HOUR}`]);
    });

    it('a symbol no source serves today: the method still becomes active, a toast explains, no replay starts', async () => {
        const c = withContinue();
        (c.chart.data as { resolve: (s: string) => unknown }).resolve = () => null;
        c.book.recordSession(c.id, { symbol: 'gone:XYZ', timeframe: '60', cursorTime: 3 * HOUR });
        await c.view.continueMethod(c.id);
        await settle();
        expect(c.book.activeId).toBe(c.id);
        expect(c.calls.filter((x) => x.startsWith('start') || x.startsWith('symbol'))).toEqual([]);
        expect(c.toasts.some(([m, kind]) => m === 'XYZ cannot be opened right now' && kind === 'error')).toBe(true);
    });

    it('a replay that refuses to start is reported, and the method stays active', async () => {
        const c = withContinue();
        c.replay.start = vi.fn(async () => {
            throw new Error('no bars');
        });
        c.replay.state.active = false;
        c.book.recordSession(c.id, { symbol: 'BTCUSDT', timeframe: '60', cursorTime: 3 * HOUR });
        await c.view.continueMethod(c.id);
        await settle();
        expect(c.book.activeId).toBe(c.id);
        expect(c.toasts.some(([m, kind]) => m.startsWith('Could not resume the replay at') && kind === 'error')).toBe(true);
    });

    it('replay steps record the active method\'s session; with no active method nothing is recorded', () => {
        const c = withContinue();
        c.emitReplay('replay:step', { cursorTime: bars[19]!.time, remaining: 3 });
        expect(c.book.methods[0]!.session).toBeUndefined();
        c.view.chooseMethod(c.id);
        c.emitReplay('replay:start', { cursorTime: bars[19]!.time, remaining: 3 }); // a replay records into the method it started for
        c.emitReplay('replay:step', { cursorTime: bars[19]!.time, remaining: 3 });
        expect(c.book.methods[0]!.session).toEqual({ symbol: 'BTCUSDT', timeframe: '60', cursorTime: bars[19]!.time });
    });

    it('placing an order records where the method stands', async () => {
        const c = withContinue();
        c.view.chooseMethod(c.id);
        await c.view.openDraft('long');
        c.view.placeDraft();
        expect(c.book.methods[0]!.session?.cursorTime).toBe(bars[19]!.time);
    });
});

describe('a losing method card', () => {
    it('writes a loss with a true minus sign, as the Stats tab does', () => {
        const t = setup();
        const r = methodsOf(t.ctx).add('S&R', 1);
        if (!r.ok) throw new Error('add');
        const e = t.engine;
        e.place({ symbol: 'BTCUSDT', timeframe: '60', side: 'long', entry: 100, sl: 90, tp: 120, openTime: HOUR, pip: 0.01, methodId: r.method.id });
        e.onBar('BTCUSDT', '60', { time: 2 * HOUR, low: 85, high: 101, close: 88 });
        expect(t.host.querySelector(`.vela-sim-method-card[data-method="${r.method.id}"]`)!.textContent).toContain('\u22121.00R');
    });
});

describe('the panel fits its tabs', () => {
    it('opens wide enough for all five tabs, and never narrower than they need without their counts', async () => {
        const { installTradingSimulator } = await import('../src/widget/trading-sim/sim-panel');
        const { sidePanels } = await import('../src/widget/contributions');
        installTradingSimulator();
        const panel = sidePanels().find((d) => d.id === 'vela.tradingSim')!;
        // Measured in Chrome: Methods, Order, Positions, History and Stats need about 330px with their counts.
        expect(panel.width).toBeGreaterThanOrEqual(380);
        expect(panel.minWidth).toBeGreaterThanOrEqual(340);
    });
});

describe('after review: continuing safely', () => {
    function withTwoMethods() {
        const t = setup();
        const replay = (t.ctx as unknown as { replay: { state: { active: boolean; cursorTime: number | null }; start?: unknown; stop?: unknown } }).replay;
        const calls: string[] = [];
        replay.start = vi.fn(async ({ from }: { from: number }) => {
            calls.push(`start:${from}`);
            replay.state.active = true;
            replay.state.cursorTime = from;
        });
        replay.stop = vi.fn(() => {
            calls.push('stop');
            replay.state.active = false;
            replay.state.cursorTime = null;
        });
        const ctx = t.ctx as unknown as { setSymbol: (s: string) => void; setTimeframe: (tf: string) => void };
        ctx.setSymbol = (sym) => void calls.push(`symbol:${sym}`); // the market never finishes loading unless a test says so
        ctx.setTimeframe = (tf) => void calls.push(`tf:${tf}`);
        const book = methodsOf(t.ctx);
        const a = book.add('S&R', 1);
        const b = book.add('Breakout', 1);
        if (!a.ok || !b.ok) throw new Error('add');
        return { ...t, replay, calls, book, A: a.method.id, B: b.method.id };
    }
    const sessionOf = (book: MethodBook, id: string) => book.methods.find((m) => m.id === id)!.session;
    afterEach(() => vi.useRealTimers());

    it('Continue on a symbol that cannot be opened leaves the running replay alone, and its steps do not overwrite that method\'s session', async () => {
        const c = withTwoMethods();
        c.view.chooseMethod(c.A);
        c.emitReplay('replay:start', { cursorTime: bars[19]!.time, remaining: 3 });
        const gone = { symbol: 'gone:XYZ', timeframe: '60', cursorTime: 5 * HOUR };
        c.book.recordSession(c.B, gone);
        (c.chart.data as { resolve: (s: string) => unknown }).resolve = (sym: string) => (sym.startsWith('gone:') ? null : { provider: 'p', ticker: sym });
        await c.view.continueMethod(c.B);
        expect(c.calls).toEqual([]); // no stop: the open trades of the running replay survive
        c.emitReplay('replay:step', { cursorTime: bars[19]!.time, remaining: 2 });
        expect(sessionOf(c.book, c.B)).toEqual(gone);
    });

    it('switching the active method mid-replay records nothing into it until it trades', async () => {
        const c = withTwoMethods();
        c.view.chooseMethod(c.A);
        c.emitReplay('replay:start', { cursorTime: bars[19]!.time, remaining: 3 });
        c.view.chooseMethod(c.B);
        c.emitReplay('replay:step', { cursorTime: bars[19]!.time, remaining: 2 });
        expect(sessionOf(c.book, c.B)).toBeUndefined();
        await c.view.openDraft('long');
        c.view.placeDraft();
        expect(sessionOf(c.book, c.B)?.cursorTime).toBe(bars[19]!.time);
    });

    it('a second Continue cancels a first that is still waiting for its market: no late error, no late replay', async () => {
        const c = withTwoMethods();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        c.book.recordSession(c.A, { symbol: 'binance:ETHUSDT', timeframe: '240', cursorTime: 5 * HOUR });
        const first = c.view.continueMethod(c.A);
        await c.view.continueMethod(c.B); // Breakout has no session: it only becomes active
        (c.chart.market as { symbol: string; timeframe: string }).symbol = 'binance:ETHUSDT';
        (c.chart.market as { symbol: string; timeframe: string }).timeframe = '240';
        c.emitChart('load:end', { symbol: 'binance:ETHUSDT', timeframe: '240', bars: 10 });
        await vi.advanceTimersByTimeAsync(16_000);
        await first;
        expect(c.calls.some((x) => x.startsWith('start'))).toBe(false);
        expect(c.toasts.filter(([, kind]) => kind === 'error')).toEqual([]);
        expect(c.book.activeId).toBe(c.B);
        expect(sessionOf(c.book, c.B)).toBeUndefined();
    });

    it('closing the panel while Continue waits leaves nothing behind', async () => {
        const c = withTwoMethods();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        c.book.recordSession(c.A, { symbol: 'binance:ETHUSDT', timeframe: '240', cursorTime: 5 * HOUR });
        const waiting = c.view.continueMethod(c.A);
        c.view.destroy();
        await vi.advanceTimersByTimeAsync(16_000);
        await waiting;
        expect(c.calls.some((x) => x.startsWith('start'))).toBe(false);
        expect(c.toasts.filter(([, kind]) => kind === 'error')).toEqual([]);
    });

    it('a replay that quietly declines to start is reported', async () => {
        const c = withTwoMethods();
        c.replay.start = vi.fn(async () => {}); // the real API resolves without starting when no bar fits
        c.replay.state.active = false;
        c.book.recordSession(c.A, { symbol: 'BTCUSDT', timeframe: '60', cursorTime: 3 * HOUR });
        await c.view.continueMethod(c.A);
        expect(c.toasts.some(([m, kind]) => m.startsWith('Could not resume the replay at') && kind === 'error')).toBe(true);
    });

    it('Continue on the method already replaying at its last bar keeps the replay and its open trades', async () => {
        const c = withTwoMethods();
        c.view.chooseMethod(c.A);
        c.emitReplay('replay:start', { cursorTime: bars[19]!.time, remaining: 3 });
        await c.view.openDraft('long');
        c.view.placeDraft();
        expect(c.engine.openTrades).toHaveLength(1);
        await c.view.continueMethod(c.A);
        expect(c.calls).toEqual([]);
        expect(c.engine.openTrades).toHaveLength(1);
    });

    it('typing a new name survives the replay redrawing the cards', () => {
        const c = withTwoMethods();
        const card = (): HTMLElement => c.host.querySelector<HTMLElement>(`.vela-sim-method-card[data-method="${c.A}"]`)!;
        [...card().querySelectorAll('button')].find((b) => b.textContent === 'Rename')!.click();
        const input = card().querySelector<HTMLInputElement>('input')!;
        input.focus();
        input.value = 'Support & res';
        c.view.chooseMethod(c.A);
        c.emitReplay('replay:start', { cursorTime: bars[19]!.time, remaining: 3 });
        c.emitReplay('replay:step', { cursorTime: bars[19]!.time + HOUR, remaining: 2 });
        const now = card().querySelector<HTMLInputElement>('input')!;
        expect(now).toBe(input);
        expect(now.value).toBe('Support & res');
    });
});

describe('filtering the history', () => {
    /** One closed trade of `symbol` under `methodId`, run through the real engine. */
    function closeOn(engine: SimulationEngine, symbol: string, methodId?: string): void {
        engine.place({ symbol, timeframe: '60', side: 'long', entry: 100, sl: 90, tp: 120, openTime: HOUR, pip: 0.01, ...(methodId ? { methodId } : {}) });
        engine.onBar(symbol, '60', { time: 2 * HOUR, low: 85, high: 101, close: 88 });
    }
    const shownTrades = (host: HTMLElement): number => host.querySelectorAll('.vela-sim-page .vela-sim-trade[data-trade]').length;
    const openHistory = (host: HTMLElement): void => {
        [...host.querySelectorAll<HTMLElement>('.vela-sim-tabs [role=tab]')].find((x) => x.textContent?.startsWith('History'))!.click();
    };

    function filled() {
        const t = setup();
        const book = methodsOf(t.ctx);
        const r = book.add('S&R', 1, 'm_sr');
        if (!r.ok) throw new Error('add');
        closeOn(t.engine, 'binance:BTCUSDT', 'm_sr');
        closeOn(t.engine, 'binance:ETHUSDT', 'm_sr');
        closeOn(t.engine, 'binance:BTCUSDT');
        openHistory(t.host);
        return t;
    }

    it('offers a symbol filter and, with methods, a method filter', () => {
        const t = filled();
        const row = t.host.querySelector('.vela-sim-history-filters')!;
        expect(row.querySelector('[aria-label="Symbol"]')).not.toBeNull();
        expect(row.querySelector('[aria-label="Method"]')).not.toBeNull();
        expect(shownTrades(t.host)).toBe(3);
    });

    it('shows only the trades of the picked symbol', () => {
        const t = filled();
        t.view.setHistoryFilter({ symbol: 'binance:ETHUSDT' });
        expect(shownTrades(t.host)).toBe(1);
    });

    it('shows only the trades of the picked method, and both filters combine', () => {
        const t = filled();
        t.view.setHistoryFilter({ method: 'm_sr' });
        expect(shownTrades(t.host)).toBe(2);
        t.view.setHistoryFilter({ symbol: 'binance:BTCUSDT', method: NO_METHOD });
        expect(shownTrades(t.host)).toBe(1);
    });

    it('says so when nothing matches', () => {
        const t = filled();
        t.view.setHistoryFilter({ symbol: 'binance:ETHUSDT', method: NO_METHOD });
        expect(shownTrades(t.host)).toBe(0);
        expect(t.host.querySelector('.vela-sim-page')!.ownerDocument.body.textContent).toContain('No trades match these filters.');
    });

    it('falls back to all symbols when the picked one has no trades left', () => {
        const t = filled();
        t.view.setHistoryFilter({ symbol: 'binance:ETHUSDT' });
        const eth = t.engine.history.find((x) => x.symbol === 'binance:ETHUSDT')!;
        t.engine.removeFromHistory(eth.id);
        expect(shownTrades(t.host)).toBe(2);
    });

    it('filters only what is shown: the backup still exports every trade', async () => {
        const downloads: Download[] = [];
        const t = setup({ downloads });
        closeOn(t.engine, 'binance:BTCUSDT');
        closeOn(t.engine, 'binance:ETHUSDT');
        openHistory(t.host);
        t.view.setHistoryFilter({ symbol: 'binance:ETHUSDT' });
        await t.view.exportBackup();
        expect(JSON.parse(downloads[0]!.text).trades).toHaveLength(2);
    });

    it('has no method filter without methods', () => {
        const t = setup();
        closeOn(t.engine, 'binance:BTCUSDT');
        openHistory(t.host);
        expect(t.host.querySelector('.vela-sim-history-filters [aria-label="Method"]')).toBeNull();
    });
});

describe('filtering the history: one market written two ways', () => {
    it('offers BTCUSDT once and shows every trade of it', () => {
        const t = setup();
        (t.chart.data as unknown as { canonicalSymbol: (s: string) => string }).canonicalSymbol = (s) => `BINANCE:${s.replace(/^[^:]*:/, '')}`;
        for (const symbol of ['binance:BTCUSDT', 'BTCUSDT', 'binance:ETHUSDT']) { // ETH proves the filter is really on
            t.engine.place({ symbol, timeframe: '60', side: 'long', entry: 100, sl: 90, tp: 120, openTime: HOUR, pip: 0.01 });
            t.engine.onBar(symbol, '60', { time: 2 * HOUR, low: 85, high: 101, close: 88 });
        }
        [...t.host.querySelectorAll<HTMLElement>('.vela-sim-tabs [role=tab]')].find((x) => x.textContent?.startsWith('History'))!.click();
        t.view.setHistoryFilter({ symbol: 'BINANCE:BTCUSDT' });
        expect(t.host.querySelectorAll('.vela-sim-page .vela-sim-trade[data-trade]').length).toBe(2);
    });
});

describe('a position after the chart moves to another market', () => {
    afterEach(() => document.body.replaceChildren());

    type Sim = Awaited<ReturnType<typeof running>>;
    /** The replay carries on while the chart shows ETHUSDT, around 2000. */
    function moveToEth(t: Sim): void {
        (t.chart.market as { symbol: string }).symbol = 'ETHUSDT';
        t.emitChart('market:changed');
        t.emitChart('bar', { time: bars[19]!.time + 2 * HOUR, open: 2000, high: 2001, low: 1999, close: 2000, volume: 1 });
    }

    it("closes a position at its own symbol's price after the chart moves to another", async () => {
        const t = setup();
        await t.view.openDraft('long');
        t.view.placeDraft();
        const id = t.engine.openTrades[0]!.id;
        (t.chart.market as { symbol: string }).symbol = 'ETHUSDT';
        t.emitChart('market:changed');
        t.emitChart('bar', { time: bars[19]!.time + HOUR, open: 2000, high: 2001, low: 1999, close: 2000, volume: 1 });
        t.view.closeTrade(id);
        expect(t.engine.history[0]!.exit).toBe(LAST_CLOSE);
    });

    it('keeps the open result at its own price', async () => {
        const t = await running();
        const card = (): string => t.host.querySelector('.vela-sim-positions[data-kind="open"] .vela-sim-trade')!.textContent!;
        const before = card();
        moveToEth(t);
        expect(card()).toBe(before);
    });

    it("checks a new stop against its own symbol's price", async () => {
        const t = await running();
        moveToEth(t);
        expect(t.view.moveStop(t.id, 103.5)).toBe('past-price'); // above BTC's 103
        expect(t.view.moveStop(t.id, 101)).toBe('moved'); // below it, though far under ETH's price
    });

    it('takes no closing screenshot of another market', async () => {
        const t = await running();
        await flush();
        moveToEth(t);
        t.view.closeTrade(t.id);
        await flush();
        expect(await t.store.getShot(t.id, 'close')).toBeFalsy();
        expect(await t.store.getShot(t.id, 'open')).toBe(SHOT);
        (t.chart.market as { symbol: string }).symbol = 'BTCUSDT';
        t.emitChart('market:changed');
        expect(t.lineIds()).toEqual([]); // its lines still go
    });
});
