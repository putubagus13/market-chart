// @vitest-environment jsdom
// The session holds the simulator's state and actions, so any view of it can come and go: the
// order ticket, the account dock and the chart all act on the same one.
import { describe, it, expect, afterEach } from 'vitest';
import { setupSession, makeFakeChart, flush, nextBar, LAST_CLOSE, SHOT, type SetupOptions } from './support/sim-harness';
import { evidenceOf, methodsOf } from '../src/widget/trading-sim/sim-panel';
import { MethodBook } from '../src/widget/trading-sim/methods';
import { PipSizes } from '../src/widget/trading-sim/pip-sizes';
import { SimulationEngine } from '../src/widget/trading-sim/sim-engine';
import { extrasOf, restoreSim, serializeSim, type SimExtras } from '../src/widget/trading-sim/sim-storage';

function withMethods() {
    const t = setupSession();
    return { ...t, methods: methodsOf(t.ctx) };
}

/** A session with one running market long. */
async function running(opts: SetupOptions = {}) {
    const t = setupSession(opts);
    await t.session.openDraft('long');
    t.session.placeDraft({ tags: '', note: '' });
    const { id, sl, entry, tp } = t.engine.openTrades[0]!;
    return { ...t, id, sl, entry, tp };
}

describe('the simulator session', () => {
    afterEach(() => document.body.replaceChildren());

    it('places and closes a market trade with no view mounted', async () => {
        const { session, engine } = setupSession();
        await session.openDraft('long');
        expect(session.placeDraft({ tags: '', note: '' })).toBe(true);
        expect(engine.openTrades[0]!.entry).toBe(LAST_CLOSE);
        session.closeTrade(engine.openTrades[0]!.id);
        expect(engine.history[0]!.outcome).toBe('manual');
    });

    it('asks for the order page when a draft opens and for the positions page when it is placed', async () => {
        const { session } = setupSession();
        const asked: string[] = [];
        session.onShow((page) => asked.push(page));
        await session.openDraft('long');
        session.placeDraft({ tags: '', note: '' });
        expect(asked).toEqual(['order', 'positions']);
    });

    it('tells its subscribers when a replay bar changes what a trade is worth, until they leave', async () => {
        const { session, emitChart } = setupSession();
        await session.openDraft('long');
        session.placeDraft({ tags: '', note: '' });
        let changes = 0;
        const off = session.subscribe(() => (changes += 1));
        emitChart('bar', nextBar(1, 101.5, 102.5, 102));
        expect(changes).toBeGreaterThan(0);
        expect(session.lastBar!.close).toBe(102);
        off();
        const seen = changes;
        emitChart('bar', nextBar(2, 101.5, 102.5, 102.2));
        expect(changes).toBe(seen);
    });

    it("names the trade whose screenshots changed, so a view drops what it cached", async () => {
        const { session, engine } = setupSession();
        const ids: string[] = [];
        session.onShotsChanged((id) => ids.push(id));
        await session.openDraft('long');
        session.placeDraft({ tags: '', note: '' });
        const id = engine.openTrades[0]!.id;
        session.closeTrade(id);
        await flush();
        await flush();
        expect(ids).toContain(id);
    });

    it('stops listening to the chart once destroyed', async () => {
        const { session, engine, emitChart } = setupSession();
        await session.openDraft('long');
        session.placeDraft({ tags: '', note: '' });
        session.destroy();
        emitChart('bar', nextBar(1, 50, 150, 100));
        expect(engine.openTrades).toHaveLength(1);
    });
});

describe('orders on the chart', () => {
    afterEach(() => document.body.replaceChildren());

    it('places a sized order and adds no drawing', async () => {
        const { engine, drawings, lineIds, id } = await running();
        expect(drawings).toHaveLength(0);
        expect(engine.openTrades[0]).toMatchObject({ leverage: 10, feeRate: 0.05 });
        expect(engine.openTrades[0]!.notional).toBeGreaterThan(0);
        expect(lineIds()).toEqual([`open:${id}:entry`, `open:${id}:tp`, `open:${id}:sl`, `open:${id}:liq`]);
    });

    it('draws a draft before it is placed, and follows a dragged stop into it', async () => {
        const { session, drawings, emitChart, lineIds, lineOf } = setupSession();
        await session.openDraft('long');
        expect(drawings).toHaveLength(0);
        expect(lineIds()).toEqual(['draft:entry', 'draft:tp', 'draft:sl', 'draft:liq']);
        emitChart('orderLine:drag', { id: 'draft:sl', price: 99 });
        expect(session.draft!.sl).toBe(99);
        expect(lineOf('draft:sl')!.price).toBe(99);
        emitChart('orderLine:drop', { id: 'draft:tp', price: 110 });
        expect(session.draft!.tp).toBe(110);
    });

    it('keeps a market draft at the close of each bar, and a limit draft where it was put', async () => {
        const { session, emitChart } = setupSession();
        await session.openDraft('long');
        const { sl, tp } = session.draft!;
        emitChart('bar', nextBar(1, 101, 103, 102.4));
        expect(session.draft).toMatchObject({ entry: 102.4, sl, tp, time: nextBar(1, 0, 0, 0).time });
        session.setDraft({ type: 'limit', entry: 101 });
        emitChart('bar', nextBar(2, 101, 103, 102));
        expect(session.draft!.entry).toBe(101);
        session.setDraft({ type: 'market' });
        expect(session.draft!.entry).toBe(102);
    });

    it('mirrors the stop and target when the side changes', async () => {
        const { session } = setupSession();
        await session.openDraft('long');
        const { entry, sl, tp } = session.draft!;
        session.setDraft({ side: 'short' });
        expect(session.draft!.sl).toBeCloseTo(2 * entry - sl, 9);
        expect(session.draft!.tp).toBeCloseTo(2 * entry - tp, 9);
        session.setDraft({ sl: Number.NaN, tp: -1 });
        expect(session.draft!.sl).toBeCloseTo(2 * entry - sl, 9);
    });

    it('refuses an order the account cannot cover, and says why', async () => {
        const { session, engine } = setupSession();
        await session.openDraft('long');
        session.setPrefs({ mode: 'margin', amount: 20_000, leverage: 10 });
        expect(session.quote()!.canPlace).toBe(false);
        expect(session.placeDraft({ tags: '', note: '' })).toBe(false);
        expect(session.warning).not.toBeNull();
        expect(engine.openTrades).toHaveLength(0);
    });

    it("sizes an order from the active method's account", async () => {
        const { session, methods } = withMethods();
        const added = methods.add('Small', 1);
        if (!added.ok) throw new Error('add');
        methods.setAccount(added.method.id, { startBalance: 500, feeRate: 0 });
        session.chooseMethod(added.method.id);
        await session.openDraft('long');
        expect(session.prefs).toEqual({ mode: 'riskUsd', amount: 5, leverage: 10 });
        expect(session.accountState()).toMatchObject({ balance: 500, available: 500 });
        expect(session.quote()!.stopNet).toBeCloseTo(-5, 6);
    });

    it('tightens an open stop on drop and refuses a looser one', async () => {
        const { engine, emitChart, lineOf, id, sl } = await running();
        emitChart('bar', nextBar(1, 101, 104, 103));
        emitChart('orderLine:drop', { id: `open:${id}:sl`, price: sl + 0.5 });
        emitChart('orderLine:drop', { id: `open:${id}:sl`, price: sl });
        expect(engine.openTrades[0]!.sl).toBe(sl + 0.5);
        expect(lineOf(`open:${id}:sl`)!.price).toBe(sl + 0.5);
    });

    it('closes at market only on the second ×', async () => {
        const { engine, emitChart, lineOf, id } = await running();
        emitChart('orderLine:close', { id: `open:${id}:entry` });
        expect(engine.openTrades).toHaveLength(1);
        expect(lineOf(`open:${id}:entry`)!.label).toBe('Click again to close');
        emitChart('orderLine:close', { id: `open:${id}:entry` });
        expect(engine.history[0]!.outcome).toBe('manual');
    });

    it('cancels a waiting order and discards a draft from their ×', async () => {
        const { session, engine, emitChart, lineIds } = setupSession();
        await session.openDraft('long');
        emitChart('orderLine:close', { id: 'draft:entry' });
        expect([session.draft, lineIds()]).toEqual([null, []]);
        session.setOrderType('limit');
        await session.openDraft('long');
        session.placeDraft({ tags: '', note: '' });
        emitChart('orderLine:close', { id: `pending:${engine.pendingOrders[0]!.id}:entry` });
        expect(engine.pendingOrders).toHaveLength(0);
        expect(lineIds()).toEqual([]);
    });

    it('discards the draft when the chart moves to another symbol, and keeps it across timeframes', async () => {
        const { session, engine, chart, emitChart, lineIds } = setupSession();
        await session.openDraft('long');
        const market = chart.market as { symbol: string; timeframe: string };
        market.timeframe = '15';
        emitChart('market:changed', {});
        expect(session.draft).not.toBeNull();
        market.symbol = 'ETHUSDT';
        emitChart('market:changed', {});
        expect(session.draft).toBeNull();
        expect(session.placeDraft({ tags: '', note: '' })).toBe(false);
        expect(engine.openTrades).toHaveLength(0);
        expect(lineIds()).toEqual([]);
    });

    it('gives a newly bound chart the lines and clears the old one', async () => {
        const { session, lineIds, id } = await running();
        const other = makeFakeChart();
        session.bindChart(other.chart);
        expect(lineIds()).toEqual([]);
        expect(other.lineIds()).toContain(`open:${id}:entry`);
        session.destroy();
        expect(other.lineIds()).toEqual([]);
    });

    it("keeps a closed trade's lines until its screenshot is taken", async () => {
        const seen: string[][] = [];
        let read = (): string[] => [];
        const { session, lineIds, id } = await running({ capture: () => (seen.push(read()), SHOT) });
        read = lineIds;
        await flush();
        session.closeTrade(id);
        await flush();
        expect(seen[seen.length - 1]).toContain(`closing:${id}:entry`);
        await flush();
        expect(lineIds()).toEqual([]);
    });

    it('says a liquidation is one', async () => {
        const { session, engine, emitChart, toasts } = setupSession();
        await session.openDraft('long');
        session.setPrefs({ leverage: 100 });
        session.placeDraft({ tags: '', note: '' });
        emitChart('bar', nextBar(1, 100, 102, 101));
        expect(engine.history[0]).toMatchObject({ liquidated: true });
        expect(toasts.some(([m]) => m.includes('Liquidated'))).toBe(true);
    });

    it("leaves the host's order lines alone while it has none of its own", async () => {
        const { session, chart, lineIds, emitChart } = setupSession();
        const mine = (): void => void chart.orderLines.set({ lines: [{ id: 'mine', price: 100, tone: 'neutral', label: 'Mine' }] });
        mine();
        emitChart('market:changed');
        emitChart('locale:changed');
        session.setPrefs({ leverage: 25 });
        expect(lineIds()).toEqual(['mine']);
        // Leaving for another chart, or going away, takes only what the simulator drew.
        session.bindChart(makeFakeChart().chart);
        expect(lineIds()).toEqual(['mine']);
        session.bindChart(chart);
        session.destroy();
        expect(lineIds()).toEqual(['mine']);
    });

    it('takes its lines off the chart once its orders are gone', async () => {
        const { session, lineIds } = setupSession();
        await session.openDraft('long');
        expect(lineIds()).toContain('draft:sl');
        session.cancelDraft();
        expect(lineIds()).toEqual([]);
        await session.openDraft('short');
        session.destroy();
        expect(lineIds()).toEqual([]);
    });

    it('places an order on a renderer without order lines', async () => {
        const { session, chart } = setupSession();
        (chart.orderLines as unknown as { supported: boolean }).supported = false;
        await session.openDraft('long');
        expect(session.placeDraft({ tags: '', note: '' })).toBe(true);
    });

    it('remembers size and leverage across a reload', () => {
        const { session, ctx, engine, pips, evidence } = setupSession();
        session.setPrefs({ mode: 'margin', amount: 250, leverage: 25 });
        session.setPrefs({ leverage: 500 }); // refused: nothing changes
        const saved = serializeSim(engine, pips, evidence, methodsOf(ctx), extrasOf(ctx))!;
        const next: SimExtras = {};
        restoreSim(saved, new SimulationEngine(), new PipSizes(), evidenceOf(ctx), new MethodBook(), next);
        expect(next.ticket).toEqual({ mode: 'margin', amount: 250, leverage: 25 });
    });
});
