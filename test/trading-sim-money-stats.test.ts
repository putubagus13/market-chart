// The Statistics view's money figures and the plain-language lessons they support.
import { describe, it, expect } from 'vitest';
import { closedNet, resolveAccount } from '../src/widget/trading-sim/account';
import { computeMoneyStats, lessonsOf, type MoneyStats, type StatsSource } from '../src/widget/trading-sim/money-stats';
import { computeStats } from '../src/widget/trading-sim/sim-stats';
import type { SimTrade } from '../src/widget/trading-sim/sim-engine';

const money = { notional: 1000, leverage: 10, feeRate: 0.05 };
const trade = (extra: Partial<SimTrade> = {}): SimTrade => ({ id: 'a', symbol: 'X', timeframe: '60', side: 'long', entry: 100, sl: 90, tp: 120, openTime: 0, pip: 1, mfe: 0, mae: 0, ...extra });
/** A long that left at 104: +40 before fees, +38.98 after. */
const won = (extra: Partial<SimTrade> = {}): SimTrade => trade({ ...money, id: 'won', closeTime: 10, exit: 104, outcome: 'manual', ...extra });
/** A trade from before money: -1R, no size. */
const oldLoss = (extra: Partial<SimTrade> = {}): SimTrade => trade({ id: 'old', closeTime: 20, exit: 90, outcome: 'sl', ...extra });
/** Liquidated: the margin (100) and the fee of getting in (0.5) are gone. */
const liquidated = (extra: Partial<SimTrade> = {}): SimTrade => trade({ ...money, id: 'liq', closeTime: 30, exit: 90.5, outcome: 'sl', liquidated: true, ...extra });
/** A short at 20x that left at 95: +50 before fees, +49.025 after. */
const shortWon = (extra: Partial<SimTrade> = {}): SimTrade => trade({ ...money, leverage: 20, id: 'short', side: 'short', sl: 110, tp: 80, closeTime: 40, exit: 95, outcome: 'manual', ...extra });

const account = resolveAccount({ startBalance: 1000 }); // assumed risk: 10
const sourceFrom = (trades: SimTrade[]): StatsSource => ({ trades, account, netOf: (t) => closedNet(t, account.estimateRisk) });

/** Trades whose money results are `values`, in close order. */
function sourceOf(values: number[], startBalance: number): StatsSource {
    const trades = values.map((v, i) => trade({ id: String(i), closeTime: i + 1, exit: v > 0 ? 110 : v < 0 ? 90 : 100 }));
    return { trades, account: resolveAccount({ startBalance }), netOf: (t) => ({ value: values[Number(t.id)]!, estimated: false }) };
}

const ys = (s: MoneyStats): number[] => s.curve.map((p) => p.y);
const close = (v: number) => expect.closeTo(v, 6) as number;

describe('money statistics', () => {
    const source = sourceFrom([oldLoss(), won()]); // given in reverse order

    it('sums money, marks estimates, and orders by close time', () => {
        const s = computeMoneyStats(source, 'usd');
        expect(ys(s)).toEqual([1000, close(1038.98), close(1028.98)]);
        expect(s.curve.map((p) => p.x)).toEqual([0, 1, 2]);
        expect([s.count, s.estimated, s.netPercent]).toEqual([2, 1, close(2.898)]);
        expect([s.net, s.start, s.current]).toEqual([close(28.98), 1000, close(1028.98)]);
        expect(s.perTrade).toEqual([
            { n: 1, value: close(38.98), estimated: false },
            { n: 2, value: -10, estimated: true },
        ]);
    });

    it('measures the largest fall from a peak', () => {
        const s = computeMoneyStats(sourceOf([100, -200, 50], 1000), 'usd');
        expect(s.drawdown).toBeCloseTo(200, 6);
        expect(s.drawdownPercent).toBeCloseTo(20, 6);
    });

    it('hides balance and percent when the trades are not one account', () => {
        const s = computeMoneyStats({ ...source, account: null }, 'percent');
        expect([s.start, s.current, s.netPercent, s.drawdownPercent]).toEqual([null, null, null, null]);
        expect(ys(s)).toEqual([0, close(38.98), close(28.98)]); // read as USD, from 0
        expect(s.net).toBeCloseTo(28.98, 6);
    });

    it('keeps the R figures of old trades', () => {
        const s = computeMoneyStats(source, 'r');
        const r = computeStats(source.trades);
        expect(s.net).toBe(r.netR);
        expect(ys(s)).toEqual([0, ...r.equityR]);
        expect(s.drawdown).toBe(r.maxDrawdownR);
        expect([s.start, s.current, s.netPercent]).toEqual([1000, close(1028.98), close(2.898)]); // money stays money
    });

    it('reads percent of the start balance', () => {
        const s = computeMoneyStats(sourceOf([100, -200, 50], 1000), 'percent');
        expect(s.net).toBeCloseTo(-5, 6);
        expect(ys(s)).toEqual([0, close(10), close(-10), close(-5)]);
        expect([s.drawdown, s.avgWin, s.avgLoss, s.largestLoss]).toEqual([close(20), close(7.5), close(-20), close(-20)]);
    });

    it('counts wins and losses by price, with their averages and the losing streak', () => {
        const s = computeMoneyStats(sourceOf([30, -10, -20, 0, -5, 10], 1000), 'usd');
        expect([s.wins, s.losses, s.breakeven, s.losingStreak]).toEqual([2, 3, 1, 2]);
        expect(s.winRate).toBeCloseTo(2 / 6, 6);
        expect([s.avgWin, s.avgLoss, s.largestLoss]).toEqual([close(20), close(-35 / 3), -20]);
        const none = computeMoneyStats(sourceFrom([]), 'usd');
        expect([none.count, none.winRate, none.avgWin, none.avgLoss, none.drawdown, none.largestLoss, none.avgLeverage]).toEqual([0, 0, null, null, 0, 0, null]);
        expect(ys(none)).toEqual([1000]);
    });

    it('counts fees, gross profit, leverage, sides and liquidations from the trades', () => {
        const s = computeMoneyStats(sourceFrom([won(), oldLoss(), liquidated(), shortWon()]), 'usd');
        expect(s.fees).toBeCloseTo(1.02 + 0.5 + 0.975, 6); // the old trade has no known fee
        expect(s.grossProfit).toBeCloseTo(90, 6);
        expect(s.liquidations).toBe(1);
        expect(s.avgLeverage).toBeCloseTo(40 / 3, 6);
        expect(s.largestLoss).toBeCloseTo(-100.5, 6);
        expect(s.sides).toEqual({ long: { count: 3, net: close(38.98 - 10 - 100.5) }, short: { count: 1, net: close(49.025) } });
    });

    it('charts the newest 50 trades, numbered as in the whole history', () => {
        const s = computeMoneyStats(sourceOf(Array.from({ length: 60 }, () => 1), 1000), 'usd');
        expect(s.perTrade).toHaveLength(50);
        expect([s.perTrade[0]!.n, s.perTrade[49]!.n]).toEqual([11, 60]);
        expect(s.curve).toHaveLength(61);
    });
});

describe('lessons', () => {
    /** A MoneyStats with nothing to say. */
    const stats = (o: Partial<MoneyStats> = {}): MoneyStats => ({ ...computeMoneyStats(sourceFrom([]), 'usd'), count: 20, ...o });
    const kinds = (o: Partial<MoneyStats>) => lessonsOf(stats(o)).map((l) => l.kind);

    it('applies each lesson rule at its threshold', () => {
        expect(kinds({})).toEqual([]);
        expect(kinds({ count: 19 })).toContain('few-trades');
        expect(kinds({ count: 20 })).not.toContain('few-trades');
        expect(kinds({ fees: 10, grossProfit: 100 })).toContain('fees');
        expect(kinds({ fees: 9.99, grossProfit: 100 })).not.toContain('fees');
        expect(kinds({ fees: 10, grossProfit: 0 })).not.toContain('fees');
        expect(kinds({ sides: { long: { count: 4, net: 9 }, short: { count: 9, net: 1 } } })).not.toContain('side');
        expect(kinds({ sides: { long: { count: 5, net: 9 }, short: { count: 5, net: 1 } } })).toContain('side');
        expect(kinds({ sides: { long: { count: 5, net: 9 }, short: { count: 5, net: 9 } } })).not.toContain('side');
        expect(kinds({ liquidations: 1 })).toContain('liquidations');
    });

    it('reads profit or loss against the win rate, a half counting as high', () => {
        expect(kinds({ net: 5, winRate: 0.49 })).toEqual(['profit-low-winrate']);
        expect(kinds({ net: 5, winRate: 0.5 })).toEqual(['profit-high-winrate']);
        expect(kinds({ net: -5, winRate: 0.49 })).toEqual(['loss-low-winrate']);
        expect(kinds({ net: -5, winRate: 0.5 })).toEqual(['loss-high-winrate']);
        expect(kinds({ net: 0, winRate: 0.5 })).toEqual([]);
    });

    it('carries the numbers its sentences need, in the order of the view', () => {
        const all = stats({ count: 12, net: -1, winRate: 0.6, fees: 30, grossProfit: 100, liquidations: 2, estimated: 3, sides: { long: { count: 6, net: -9 }, short: { count: 6, net: 8 } } });
        expect(lessonsOf(all)).toEqual([
            { kind: 'loss-high-winrate' },
            { kind: 'fees', share: close(0.3) },
            { kind: 'side', better: 'short' },
            { kind: 'liquidations', count: 2 },
            { kind: 'few-trades', count: 12 },
            { kind: 'estimated', count: 3 },
        ]);
    });
});
