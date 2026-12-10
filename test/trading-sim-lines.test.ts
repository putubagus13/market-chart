import { describe, expect, it } from 'vitest';
import type { PendingOrder, SimTrade } from '../src/widget/trading-sim/sim-engine';
import { parseLineId, simOrderLines, type SimLinesInput } from '../src/widget/trading-sim/sim-lines';

const text = { buy: 'Buy', sell: 'Sell', long: 'Long', short: 'Short', buyLimit: 'Buy limit', buyStop: 'Buy stop', sellLimit: 'Sell limit', sellStop: 'Sell stop', takeProfit: 'TP', stopLoss: 'SL', liquidation: 'Liquidation', closeAgain: 'Click again to close', times: (leverage: number) => `${leverage}x` };

const base: SimLinesInput = {
    symbol: 'BTCUSDT',
    sameMarket: (a, b) => a === b,
    draft: { symbol: 'BTCUSDT', side: 'long', type: 'market', entry: 100, sl: 98, tp: 104, time: 1000 },
    draftLeverage: 10,
    pending: [],
    open: [],
    closing: [],
    armed: null,
    priceOf: () => 102,
    text,
    money: (v, sign) => `${sign && v > 0 ? '+' : ''}${v.toFixed(2)}`,
    ratio: (r) => `${r > 0 ? '+' : ''}${r.toFixed(1)}R`,
};

const money = { notional: 1000, leverage: 10, feeRate: 0.05 };
const btcTrade: SimTrade = { id: 'a', symbol: 'BTCUSDT', timeframe: '60', side: 'long', entry: 100, sl: 98, tp: 104, openTime: 1000, pip: 0.01, mfe: 0, mae: 0, ...money };
const waiting: PendingOrder = { id: 'p', symbol: 'BTCUSDT', timeframe: '60', side: 'long', entry: 99, sl: 97, tp: 103, openTime: 1000, pip: 0.01, kind: 'limit', ...money };

const all: SimLinesInput = { ...base, draft: null, open: [btcTrade] };
const byId = (id: string, input: SimLinesInput = all) => simOrderLines(input).lines.find((l) => l.id === id)!;

describe('the lines of the simulator', () => {
    it('draws a draft with draggable target and stop, and no liquidation line at 1x', () => {
        const at1x = simOrderLines({ ...base, draftLeverage: 1 });
        expect(at1x.lines.map((l) => l.id)).toEqual(['draft:entry', 'draft:tp', 'draft:sl']);
        expect(at1x.lines.map((l) => l.draggable ?? false)).toEqual([false, true, true]);
        const limit10x = simOrderLines({ ...base, draft: { ...base.draft!, type: 'limit' }, draftLeverage: 10 }).lines;
        expect(limit10x[0]!.draggable).toBe(true);
        expect(limit10x.find((l) => l.id === 'draft:liq')).toMatchObject({ price: 90.5, tone: 'danger' });
        expect(byId('draft:liq', base).draggable).toBeUndefined();
    });

    it('names the draft entry by what placing it would do, with its leverage', () => {
        expect(byId('draft:entry', base).label).toBe('Buy 10x');
        expect(byId('draft:entry', { ...base, draftLeverage: 1 }).label).toBe('Buy');
        expect(byId('draft:entry', { ...base, draft: { ...base.draft!, type: 'limit', entry: 100 } }).label).toBe('Buy limit 10x');
        expect(byId('draft:entry', { ...base, draft: { ...base.draft!, type: 'limit', entry: 103 } }).label).toBe('Buy stop 10x');
    });

    it('writes the leverage the way the language does', () => {
        expect(byId('draft:entry', { ...base, text: { ...text, times: (leverage) => `×${leverage}` } }).label).toBe('Buy ×10');
    });

    it('writes on the target and the stop what reaching them nets, in money and R', () => {
        const draft = { ...base, draftMoney: money };
        expect(byId('draft:tp', draft).value).toBe('+38.98 · +2.0R');
        expect(byId('draft:sl', draft).value).toBe('-20.99 · -1.0R');
        expect(byId('draft:entry', draft).value).toBe('1000.00');
        // A stop beyond the liquidation price loses the margin and the fee of getting in.
        expect(byId('draft:sl', { ...draft, draftLeverage: 100, draftMoney: { ...money, leverage: 100 } }).value).toBe('-10.50 · -0.5R');
        // A stop moved off its first place is measured against the risk taken at the start.
        expect(byId('open:a:sl', { ...all, open: [{ ...btcTrade, sl: 102, initialSl: 98 }] }).value).toBe('+18.99 · +1.0R');
        expect(byId('draft:tp', base).value).toBeUndefined(); // no size, no money
    });

    it('lets only the stop of an open position move, and closes from the entry', () => {
        expect(byId('open:a:entry')).toMatchObject({ closable: true });
        expect([byId('open:a:entry').draggable, byId('open:a:tp').draggable, byId('open:a:sl').draggable]).toEqual([undefined, undefined, true]);
        expect(byId('open:a:tp').closable).toBeUndefined();
        expect(byId('open:a:liq')).toMatchObject({ price: 90.5 });
    });

    it('shows the open result on the entry, and asks again before closing', () => {
        expect(byId('open:a:entry')).toMatchObject({ label: 'Long 10x', value: '+18.99', tone: 'positive' });
        expect(byId('open:a:entry', { ...all, priceOf: () => 98 })).toMatchObject({ value: '-20.99', tone: 'negative' });
        expect(byId('open:a:entry', { ...all, armed: 'a' })).toMatchObject({ label: 'Click again to close', tone: 'danger' });
    });

    it('keeps a waiting order fixed, with a cancel on its entry', () => {
        const input = { ...base, draft: null, pending: [waiting] };
        expect(byId('pending:p:entry', input)).toMatchObject({ label: 'Buy limit 10x', closable: true });
        expect(simOrderLines(input).lines.some((l) => l.draggable)).toBe(false);
    });

    it("keeps a closed trade's lines inert", () => {
        const done = { ...btcTrade, exit: 104, closeTime: 2000, outcome: 'tp' as const };
        const lines = simOrderLines({ ...base, draft: null, closing: [done] }).lines;
        expect(lines.map((l) => l.id)).toEqual(['closing:a:entry', 'closing:a:tp', 'closing:a:sl', 'closing:a:liq']);
        expect(lines.some((l) => l.draggable || l.closable)).toBe(false);
        expect(lines[0]!.value).toBe('+38.98');
    });

    it('shades from the entry to the target and to the stop', () => {
        expect(simOrderLines(all).zones).toEqual([
            { id: 'open:a:tp', from: 100, to: 104, startTime: 1000, tone: 'positive' },
            { id: 'open:a:sl', from: 100, to: 98, startTime: 1000, tone: 'negative' },
        ]);
    });

    it("shows only the orders of the chart's symbol", () => {
        const other = simOrderLines({ ...base, symbol: 'ETHUSDT', open: [btcTrade], pending: [waiting], closing: [btcTrade] });
        expect([other.lines, other.zones]).toEqual([[], []]);
    });

    it('reads a line id back', () => {
        expect(parseLineId('draft:sl')).toEqual({ owner: 'draft', orderId: null, part: 'sl' });
        expect(parseLineId('pending:t1:entry')).toEqual({ owner: 'pending', orderId: 't1', part: 'entry' });
        expect(parseLineId('open:a:b:liq')).toEqual({ owner: 'open', orderId: 'a:b', part: 'liq' });
        for (const bad of ['', 'draft', 'draft:x', 'open:sl', 'other:a:sl', 'draft:a:sl']) expect(parseLineId(bad)).toBeNull();
    });
});
