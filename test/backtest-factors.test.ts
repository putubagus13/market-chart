// Factor analysis of the main rule set's trades (spec §8, ruling R20).
import { describe, it, expect } from 'vitest';
import { factorSplits, factorsMarkdown, logisticRegression, scoreBuckets } from '../backtest/factors';
import { mulberry32 } from '../backtest/rng';
import { MAIN, type TradeRow } from '../backtest/variants';

const bd = (over: Partial<TradeRow['breakdown']> = {}): TradeRow['breakdown'] => ({
    sweep: 20, displacement: 10, structure: 11.25, fvg: 10, premiumDiscount: 7, htf: 10, freshness: 5, inducement: 0, room: 5, session: 0, ...over,
});
const row = (score: number, rNet: number, over: Partial<TradeRow['breakdown']> = {}, i = 0): TradeRow => ({
    symbol: 'A', tf: '60', variant: MAIN.id, setupKey: `A#${i}`, dir: 1, poiId: i, score, breakdown: bd(over), bornTime: i, entry: 100, stop: 99, tp1: 102,
    exitReason: rNet > 0 ? 'tp2' : 'sl', exitTime: i + 1, rGross: rNet, feesR: 0, rNet, barsHeld: 3, tp1Hit: rNet > 0, split: 'IS',
});

describe('factors', () => {
    it('buckets trades by score', () => {
        const rows = [row(62, 1), row(69, -1), row(75, 2), row(85, -1), row(91, 3), row(95, 1)];
        const b = scoreBuckets(rows);
        expect(b.map((x) => x.bucket)).toEqual(['60-69', '70-79', '80-89', '90+']);
        expect(b.map((x) => x.summary.trades)).toEqual([2, 1, 1, 2]);
        expect(b[3]!.summary.expectancyR).toBe(2);
    });

    it('splits each factor at its maximum', () => {
        const rows = [row(70, 2, { sweep: 20 }), row(70, -1, { sweep: 10 }), row(70, -1, { sweep: 15 })];
        const sweep = factorSplits(rows).find((f) => f.factor === 'sweep')!;
        expect(sweep.atMax.trades).toBe(1);
        expect(sweep.below.trades).toBe(2);
        expect(factorSplits(rows).some((f) => f.factor === 'freshness')).toBe(false);
    });

    it('logisticRegression recovers known coefficients', () => {
        const rnd = mulberry32(42);
        const X: number[][] = [];
        const y: number[] = [];
        for (let i = 0; i < 2000; i++) {
            const x1 = rnd() * 4 - 2;
            const x2 = rnd();
            X.push([x1, x2]);
            y.push(rnd() < 1 / (1 + Math.exp(-(-0.5 + 1.2 * x1))) ? 1 : 0);
        }
        const fit = logisticRegression(X, y, ['x1', 'x2']);
        expect(fit.names).toEqual(['(intercept)', 'x1', 'x2']);
        expect(Math.abs(fit.coef[1]! - 1.2)).toBeLessThan(0.2);
        expect(Math.abs(fit.coef[0]! + 0.5)).toBeLessThan(0.3);
        expect(fit.p[1]).toBeLessThan(0.001);
        expect(fit.p[2]).toBeGreaterThan(0.01);
        expect(fit.dropped).toEqual([]);
    });

    it('drops a constant feature', () => {
        const rnd = mulberry32(1);
        const X = Array.from({ length: 300 }, () => [rnd(), 5]);
        const y = X.map(([x]) => (rnd() < x! ? 1 : 0));
        const fit = logisticRegression(X, y, ['x', 'flat']);
        expect(fit.dropped).toEqual(['flat']);
        expect(fit.names).toEqual(['(intercept)', 'x']);
        expect(fit.coef.every(Number.isFinite)).toBe(true);
        expect(fit.p.every(Number.isFinite)).toBe(true);
    });

    it('factorsMarkdown omits freshness and names every other factor', () => {
        const rnd = mulberry32(3);
        const rows = Array.from({ length: 200 }, (_, i) =>
            row(60 + Math.floor(rnd() * 40), rnd() < 0.45 ? 2 : -1, { sweep: rnd() < 0.5 ? 20 : 10, fvg: rnd() < 0.5 ? 10 : 0, inducement: rnd() < 0.3 ? 5 : 0, session: rnd() < 0.5 ? 5 : 0, displacement: 5 + rnd() * 10, premiumDiscount: rnd() < 0.5 ? 10 : 7 }, i),
        );
        const md = factorsMarkdown('swing', rows);
        expect(md).toContain('swing');
        for (const f of ['sweep', 'displacement', 'structure', 'fvg', 'premiumDiscount', 'htf', 'inducement', 'room', 'session']) expect(md).toContain(f);
        expect(md).not.toContain('freshness');
        expect(md).toMatch(/recommendation only/i);
    });
});
