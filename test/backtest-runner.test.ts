// The backtest's variant runner and its statistics (spec §3.6, §4, §6, rulings R14, R18, R19, R21).
import { describe, it, expect } from 'vitest';
import { MAIN, ablations, grid, runVariant, type SymbolInput, type TradeRow } from '../backtest/variants';
import { bootstrapCI, equityCurve, summarize, withoutTopSymbol } from '../backtest/metrics';
import { mulberry32 } from '../backtest/rng';
import { STYLES } from '../backtest/config';
import type { POI } from '../src/core/native-indicators/liquidity-poi/engine';
import type { Setup } from '../backtest/setups';
import type { Bar } from '../backtest/types';

const H = 3_600_000;
const T = Date.UTC(2026, 0, 5);
const mk = (rows: Array<[number, number, number, number]>): Bar[] => rows.map(([open, high, low, close], i) => ({ time: T + i * H, open, high, low, close, volume: 1 }));

const poi = (id: number, bornBar: number): POI =>
    ({
        id, kind: 'OB', dir: 1, top: 100, bottom: 99, obBar: 0, bornBar, state: 'fresh', touches: 0, hasFvg: true, sweptRank: 3,
        breakType: 'BOS', breakLayer: 'swing', idmSwept: false, target: 105, rr: 4.5, score: 75, tier: 'B', visible: true,
        breakdown: { sweep: 15, displacement: 10, structure: 11.25, fvg: 10, premiumDiscount: 7, htf: 10, freshness: 5, inducement: 0, room: 5, session: 0 },
    }) as POI;

function input(symbol: string): SymbolInput {
    const bars = mk([
        [101, 102, 100.5, 101],
        [101, 101.5, 100.5, 101],
        [101, 101.5, 99.9, 100.4],
        [100.4, 100.5, 98, 98.5],
        [98.5, 99, 98, 98.5],
    ]);
    const setups: Setup[] = [0, 1].map((b) => ({ symbol, poi: poi(b + 1, b), bornIndex: b, atr: 1, bornClose: 101, split: 'IS' }));
    return { series: { meta: { symbol, tf: '60', source: 'futures', dropped: 0, gaps: 0, first: T, last: bars.at(-1)!.time }, bars }, setups, costs: { maker: 0, taker: 0, slippage: 0, funding: 'none' } };
}

const row = (symbol: string, rNet: number | undefined, exitTime: number, extra: Partial<TradeRow> = {}): TradeRow =>
    ({
        symbol, tf: '60', variant: MAIN.id, setupKey: `${symbol}#1`, dir: 1, poiId: 1, score: 70,
        breakdown: { sweep: 0, displacement: 0, structure: 0, fvg: 0, premiumDiscount: 0, htf: 0, freshness: 0, inducement: 0, room: 0, session: 0 },
        bornTime: exitTime - 10, entry: 100, stop: 99, tp1: 102, split: 'IS',
        ...(rNet === undefined ? { exitReason: 'missed' } : { exitReason: rNet > 0 ? 'tp2' : 'sl', exitTime, rGross: rNet, feesR: 0, rNet, barsHeld: 4, tp1Hit: rNet > 0 }),
        ...extra,
    }) as TradeRow;

describe('variants', () => {
    it('grid has 24 variants and the main one first; ablations has 6', () => {
        const g = grid();
        expect(g).toHaveLength(24);
        expect(g[0]).toEqual(MAIN);
        expect(new Set(g.map((v) => v.id)).size).toBe(24);
        expect(ablations().map((v) => v.id)).toEqual(['ablate:sweep', 'ablate:htf', 'ablate:pd', 'ablate:rr', 'ablate:structure', 'ablate:session']);
    });

    it('one position per symbol', () => {
        const one = runVariant([input('AAA')], STYLES.intraday, MAIN);
        expect(one).toHaveLength(1);
        expect(one[0]!.poiId).toBe(1);
        expect(one[0]!.exitReason).toBe('sl');
        expect(one[0]!.setupKey).toBe('AAA#1');
        const two = runVariant([input('BBB'), input('AAA')], STYLES.intraday, MAIN);
        expect(two.map((r) => r.symbol)).toEqual(['AAA', 'BBB']);
    });

    it('filters by split', () => {
        expect(runVariant([input('AAA')], STYLES.intraday, MAIN, 'OOS')).toHaveLength(0);
    });
});

describe('metrics', () => {
    const rows = [row('A', 2, 1), row('A', -1, 2), row('B', -1, 3), row('B', 0.5, 4), row('B', undefined, 5)];

    it('summarize', () => {
        const s = summarize(rows);
        expect(s.trades).toBe(4);
        expect(s.winRate).toBe(0.5);
        expect(s.expectancyR).toBeCloseTo(0.125);
        expect(s.avgWinR).toBeCloseTo(1.25);
        expect(s.avgLossR).toBeCloseTo(-1);
        expect(s.profitFactor).toBeCloseTo(1.25);
        expect(s.maxDdR).toBeCloseTo(2);
        expect(s.missedPct).toBeCloseTo(0.2);
        expect(s.tp1Rate).toBeCloseTo(0.5);
        expect(s.avgBarsHeld).toBe(4);
    });

    it('bootstrapCI is deterministic and brackets the mean', () => {
        const a = bootstrapCI(rows)!;
        expect(bootstrapCI(rows)).toEqual(a);
        expect(a.expectancy[0]).toBeLessThanOrEqual(0.125);
        expect(a.expectancy[1]).toBeGreaterThanOrEqual(0.125);
        expect(a.winRate[0]).toBeLessThanOrEqual(0.5);
        expect(bootstrapCI([row('A', undefined, 1)])).toBeUndefined();
    });

    it('withoutTopSymbol drops the symbol with the largest summed rNet', () => {
        expect(withoutTopSymbol(rows)).toEqual({ symbol: 'A', expectancyR: -0.25 });
    });

    it('equityCurve compounds 1 % risk in exit order', () => {
        const c = equityCurve([row('A', -1, 2), row('A', 1, 1)]);
        expect(c[0]).toBeCloseTo(1.01);
        expect(c[1]).toBeCloseTo(0.9999);
    });

    it('mulberry32 is deterministic in [0, 1)', () => {
        const a = mulberry32(42);
        const b = mulberry32(42);
        const xs = Array.from({ length: 100 }, () => a());
        expect(xs).toEqual(Array.from({ length: 100 }, () => b()));
        expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
    });
});
