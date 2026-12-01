// The placebo baseline (spec §5, ruling R16): random zones of the same height and direction near each real
// trade, traded with the same rules.
import { describe, it, expect } from 'vitest';
import { LiquidityPOIEngine } from '../src/core/native-indicators/liquidity-poi/engine';
import { atrSeries, placeboSetup, runPlacebo } from '../backtest/placebo';
import { collectSetups, entryAndStop, type Setup } from '../backtest/setups';
import { MAIN, runVariant, type SymbolInput, type Variant } from '../backtest/variants';
import { mulberry32, percentile } from '../backtest/rng';
import { STYLES, type StyleConfig } from '../backtest/config';
import type { Bar, Series } from '../backtest/types';

const H = 3_600_000;
const T0 = Date.UTC(2026, 0, 5);

function randomWalk(n: number, seed = 42): Bar[] {
    let s = seed;
    const rnd = () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;
    const out: Bar[] = [];
    let px = 30000;
    for (let i = 0; i < n; i++) {
        const open = px;
        const close = open * (1 + (rnd() - 0.5) * 0.02);
        out.push({ time: T0 + i * H, open, high: Math.max(open, close) * (1 + rnd() * 0.006), low: Math.min(open, close) * (1 - rnd() * 0.006), close, volume: 1 });
        px = close;
    }
    return out;
}

const bars = randomWalk(4000);
const series: Series = { meta: { symbol: 'TEST', tf: '60', source: 'futures', dropped: 0, gaps: 0, first: T0, last: bars.at(-1)!.time }, bars };
const style: StyleConfig = {
    ...STYLES.intraday,
    tf: '60',
    engine: { ...STYLES.intraday.engine, swingLen: 10, internalLen: 3, killzonesUtc: [] },
    filters: { score: 0, sweep: 0 },
    oosFrom: bars[2000]!.time,
};
const loose: Variant = { ...MAIN, id: 'loose', filter: 'noHtf', ablate: 'pd' };
const setups = collectSetups(series, [], style);
const input: SymbolInput = { series, setups, costs: { maker: 0.0002, taker: 0.0005, slippage: 0.0002, funding: 'none' } };
const rows = runVariant([input], style, loose);
const byKey = new Map(setups.map((s) => [`${s.symbol}#${s.poi.id}`, s] as [string, Setup]));
const inputs = new Map([['TEST', input]]);

describe('placebo', () => {
    it('atrSeries matches the engine', () => {
        const atr = atrSeries(bars.slice(0, 500), 14);
        for (const i of [0, 5, 13, 14, 499]) {
            const eng = new LiquidityPOIEngine({ atrLen: 14 });
            eng.run(bars.slice(0, i + 1));
            expect(atr[i]).toBeCloseTo(eng.snapshot().atr, 9);
        }
    });

    it('placebo zones keep height, direction and rr', () => {
        const atr = atrSeries(bars, 14);
        const rnd = mulberry32(42);
        const real = setups.find((s) => s.poi.rr !== undefined && s.bornIndex > 300 && s.bornIndex < bars.length - 300)!;
        expect(real).toBeDefined();
        for (let k = 0; k < 50; k++) {
            const p = placeboSetup(real, bars, atr, rnd)!;
            expect(p).not.toBeNull();
            expect(p.poi.top - p.poi.bottom).toBeCloseTo(real.poi.top - real.poi.bottom, 9);
            expect(p.poi.dir).toBe(real.poi.dir);
            expect(Math.abs(p.bornIndex - real.bornIndex)).toBeLessThanOrEqual(200);
            expect(p.poi.bornBar).toBe(p.bornIndex);
            // anchored to its own born bar, not to the real POI's (spec §5, final-review ruling)
            expect(Math.abs((p.poi.top + p.poi.bottom) / 2 - p.bornClose)).toBeLessThanOrEqual(3 * p.atr + 1e-9);
            expect(p.atr).toBe(atr[p.bornIndex]);
            const { entry, stop } = entryAndStop(p);
            expect(Math.abs(p.poi.target! - entry) / Math.abs(entry - stop)).toBeCloseTo(real.poi.rr!, 9);
        }
    });

    it('never places a marketable placebo order', () => {
        // A real POI's limit sits on the far side of price at birth (a bullish zone below the close); a placebo
        // order that would fill at once — often already beyond its stop — is redrawn.
        const atr = atrSeries(bars, 14);
        const rnd = mulberry32(9);
        let n = 0;
        for (const real of setups.filter((_, i) => i % 3 === 0)) {
            for (let k = 0; k < 10; k++) {
                const p = placeboSetup(real, bars, atr, rnd);
                if (!p) continue;
                n++;
                const { entry } = entryAndStop(p);
                const close = bars[p.bornIndex]!.close;
                expect(p.poi.dir === 1 ? entry < close : entry > close).toBe(true);
            }
        }
        expect(n).toBeGreaterThan(100);
    });

    it('averages about zero on a random walk without costs', () => {
        // A neutral control: random zones on a driftless walk should neither win nor lose before costs.
        const walk = randomWalk(30000, 11);
        const ser: Series = { meta: { ...series.meta, symbol: 'RW', last: walk.at(-1)!.time }, bars: walk };
        const st = { ...style, oosFrom: walk[15000]!.time };
        const su = collectSetups(ser, [], st);
        const inp: SymbolInput = { series: ser, setups: su, costs: { maker: 0, taker: 0, slippage: 0, funding: 'none' } };
        const rw = runVariant([inp], st, loose);
        const res = runPlacebo(rw, new Map(su.map((s) => [`${s.symbol}#${s.poi.id}`, s] as [string, Setup])), new Map([['RW', inp]]), st, loose);
        const all = res.flatMap((r) => r.setExpectancies);
        const mean = all.reduce((a, b) => a + b, 0) / all.length;
        expect(Math.abs(mean)).toBeLessThan(0.1);
    });

    it('produces 20 set expectancies per split and a p95 by linear interpolation', () => {
        expect(percentile(Array.from({ length: 20 }, (_, i) => i + 1), 0.95)).toBeCloseTo(19.05);
        expect(rows.filter((r) => r.rNet !== undefined).length).toBeGreaterThan(10);
        const res = runPlacebo(rows, byKey, inputs, style, loose);
        expect(res.map((r) => r.split).sort()).toEqual(['IS', 'OOS']);
        for (const r of res) {
            expect(r.style).toBe('intraday');
            expect(r.setExpectancies).toHaveLength(20);
            expect(r.p95).toBeCloseTo(percentile(r.setExpectancies, 0.95), 12);
            expect(r.beats).toBe(r.ruleExpectancy > r.p95);
            const own = rows.filter((x) => x.split === r.split && x.rNet !== undefined);
            expect(r.ruleExpectancy).toBeCloseTo(own.reduce((a, x) => a + x.rNet!, 0) / own.length, 12);
        }
    });

    it('is deterministic for a fixed seed', () => {
        expect(runPlacebo(rows, byKey, inputs, style, loose)).toEqual(runPlacebo(rows, byKey, inputs, style, loose));
        expect(runPlacebo(rows, byKey, inputs, style, loose, 20, 7)).not.toEqual(runPlacebo(rows, byKey, inputs, style, loose));
    });
});
