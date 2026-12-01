// The placebo baseline (spec §5, ruling R16): for every real trade, random zones of the same height and
// direction near it, traded with the same rules. A rule has an edge when its expectancy beats the 95th
// percentile of the placebo set expectancies.
import type { StyleConfig } from './config';
import { percentile, mulberry32 } from './rng';
import { entryAndStop, type Setup } from './setups';
import { buildPlan, simulateTrade } from './simulate';
import type { Bar, Split, Style } from './types';
import type { SymbolInput, TradeRow, Variant } from './variants';

/** Born-bar offset range, in bars. */
const BORN_JITTER = 200;
/** Price offset range, in ATRs at the placebo's birth. */
const PRICE_JITTER_ATR = 3;

/** The engine's ATR: true range, a running mean for the first `len` bars, Wilder smoothing after. */
export function atrSeries(bars: readonly Bar[], len: number): number[] {
    const out: number[] = [];
    for (let i = 0; i < bars.length; i++) {
        const k = bars[i]!;
        const prev = bars[i - 1];
        const tr = prev ? Math.max(k.high - k.low, Math.abs(k.high - prev.close), Math.abs(k.low - prev.close)) : k.high - k.low;
        out.push(i === 0 ? tr : i < len ? (out[i - 1]! * i + tr) / (i + 1) : (out[i - 1]! * (len - 1) + tr) / len);
    }
    return out;
}

/** Draws per placebo before giving up on a valid (non-marketable) order. */
const MAX_DRAWS = 100;

/**
 * A random zone of the real setup's height and direction, born within ±200 bars of it and within ±3 ATR of the
 * price at its own birth (§5). A draw
 * whose limit order would be marketable when placed (a bullish entry at or above the born bar's close) is
 * redrawn, as a real POI's never is; null when no valid draw is found.
 */
export function placeboSetup(real: Setup, bars: readonly Bar[], atr: readonly number[], rnd: () => number): Setup | null {
    const half = (real.poi.top - real.poi.bottom) / 2;
    for (let draw = 0; draw < MAX_DRAWS; draw++) {
        const offset = Math.floor(rnd() * (2 * BORN_JITTER + 1)) - BORN_JITTER;
        const bornIndex = Math.min(Math.max(real.bornIndex + offset, 0), bars.length - 1);
        // Anchored to the placebo's own born bar: anchoring to the real POI's price put the zones in the path of
        // the sweep before it and the pullback after it, which is no neutral control.
        const mid = bars[bornIndex]!.close + (rnd() * 2 - 1) * PRICE_JITTER_ATR * atr[bornIndex]!;
        const s: Setup = {
            ...real,
            poi: { ...real.poi, top: mid + half, bottom: mid - half, bornBar: bornIndex, target: undefined },
            tapped: undefined,
            bornIndex,
            atr: atr[bornIndex]!,
            bornClose: bars[bornIndex]!.close,
        };
        const { entry, stop } = entryAndStop(s);
        if (s.poi.dir === 1 ? entry >= s.bornClose : entry <= s.bornClose) continue;
        if (real.poi.rr !== undefined) s.poi.target = entry + s.poi.dir * real.poi.rr * Math.abs(entry - stop);
        return s;
    }
    return null;
}

export interface PlaceboResult {
    style: Style;
    split: Split;
    /** Expectancy (R) of placebo set k = the k-th placebo of every real trade. */
    setExpectancies: number[];
    p95: number;
    ruleExpectancy: number;
    beats: boolean;
}

/** Placebo sets for the filled trades in `rows` (one variant), per split. */
export function runPlacebo(
    rows: readonly TradeRow[],
    setupsByKey: ReadonlyMap<string, Setup>,
    inputs: ReadonlyMap<string, SymbolInput>,
    style: StyleConfig,
    v: Variant,
    n = 20,
    seed = 42,
): PlaceboResult[] {
    const rnd = mulberry32(seed);
    const atrLen = style.engine.atrLen ?? 14;
    const atrCache = new Map<string, number[]>();
    const out: PlaceboResult[] = [];
    for (const split of ['IS', 'OOS'] as const) {
        const real = rows.filter((r) => r.split === split && r.rNet !== undefined);
        if (real.length === 0) continue;
        const sets: number[][] = Array.from({ length: n }, () => []);
        for (const row of real) {
            const s = setupsByKey.get(row.setupKey);
            const input = inputs.get(row.symbol);
            if (!s || !input) continue;
            const { bars } = input.series;
            let atr = atrCache.get(row.symbol);
            if (!atr) atrCache.set(row.symbol, (atr = atrSeries(bars, atrLen)));
            for (let k = 0; k < n; k++) {
                const p = placeboSetup(s, bars, atr, rnd);
                if (!p) continue;
                const r = simulateTrade(bars, buildPlan(p, style, v.entry, v.exit), input.costs);
                if (r.kind === 'filled') sets[k]!.push(r.rNet);
            }
        }
        const setExpectancies = sets.map((xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0));
        const p95 = percentile(setExpectancies, 0.95);
        const ruleExpectancy = real.reduce((a, r) => a + r.rNet!, 0) / real.length;
        out.push({ style: style.style, split, setExpectancies, p95, ruleExpectancy, beats: ruleExpectancy > p95 });
    }
    return out;
}
