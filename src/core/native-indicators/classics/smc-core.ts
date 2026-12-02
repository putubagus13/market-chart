import type { OHLCV } from '../../model/ohlcv';

/**
 * Smart Money Concepts detection: swing pivots, market-structure breaks (BOS / CHoCH), order blocks, fair value
 * gaps, equal highs and lows, and the current swing range. Pure functions over bars that return plain records; the
 * catalog entry (smc.ts) turns them into drawings. Written from the concepts' public definitions.
 */

/** Direction: 1 bullish, -1 bearish. */
export type Dir = 1 | -1;

/** A swing high or low: no bar within `length` bars on either side goes beyond it. */
export interface Pivot {
    kind: 'high' | 'low';
    index: number;
    time: number;
    price: number;
    /** The bar on which the pivot is known: `length` bars after it. */
    confirmedAt: number;
}

/**
 * Whether bar `i` is a pivot of `length`: a high beats every high of the `length` bars before it and is not beaten
 * by the `length` bars after it (so a flat top counts once, at its first bar); a low mirrors it. A bar without
 * `length` bars on both sides is neither.
 */
export function pivotAt(bars: ReadonlyArray<{ high: number; low: number }>, i: number, length: number): { high: boolean; low: boolean } {
    const n = Math.max(1, Math.floor(length));
    if (i < n || i + n >= bars.length) return { high: false, low: false };
    const b = bars[i]!;
    let high = true;
    let low = true;
    for (let k = 1; k <= n && (high || low); k++) {
        const before = bars[i - k]!;
        const after = bars[i + k]!;
        if (!(b.high > before.high && b.high >= after.high)) high = false;
        if (!(b.low < before.low && b.low <= after.low)) low = false;
    }
    return { high, low };
}

/** Pivots of `length` (see {@link pivotAt}), sorted by bar. */
export function findPivots(bars: readonly OHLCV[], length: number): Pivot[] {
    const out: Pivot[] = [];
    const n = Math.max(1, Math.floor(length));
    for (let i = n; i + n < bars.length; i++) {
        const b = bars[i]!;
        const at = pivotAt(bars, i, n);
        if (at.high) out.push({ kind: 'high', index: i, time: b.time, price: b.high, confirmedAt: i + n });
        if (at.low) out.push({ kind: 'low', index: i, time: b.time, price: b.low, confirmedAt: i + n });
    }
    return out;
}

/** A close beyond a swing pivot: a BOS when it continues the trend, a CHoCH when it reverses it. */
export interface StructureBreak {
    kind: 'BOS' | 'CHoCH';
    dir: Dir;
    pivot: Pivot;
    /** The bar whose close broke the pivot. */
    index: number;
    time: number;
}

/**
 * Walk the bars: the latest confirmed high and low pivots are the levels in play, each breaks once, a close above
 * the high is a bullish break and a close below the low a bearish one. With no trend yet a break counts as a BOS.
 * Returns the breaks in order and the trend after the last one (0 when there was none).
 */
export function findBreaks(bars: readonly OHLCV[], pivots: readonly Pivot[]): { breaks: StructureBreak[]; trend: Dir | 0 } {
    const byConfirmation = [...pivots].sort((a, b) => a.confirmedAt - b.confirmedAt || a.index - b.index);
    const breaks: StructureBreak[] = [];
    let next = 0;
    let high: Pivot | null = null;
    let low: Pivot | null = null;
    let trend: Dir | 0 = 0;
    for (let i = 0; i < bars.length; i++) {
        while (next < byConfirmation.length && byConfirmation[next]!.confirmedAt <= i) {
            const p = byConfirmation[next++]!;
            if (p.kind === 'high') high = p;
            else low = p;
        }
        const close = bars[i]!.close;
        if (high && close > high.price) {
            breaks.push({ kind: trend === -1 ? 'CHoCH' : 'BOS', dir: 1, pivot: high, index: i, time: bars[i]!.time });
            trend = 1;
            high = null; // a pivot breaks once
        }
        if (low && close < low.price) {
            breaks.push({ kind: trend === 1 ? 'CHoCH' : 'BOS', dir: -1, pivot: low, index: i, time: bars[i]!.time });
            trend = -1;
            low = null;
        }
    }
    return { breaks, trend };
}

/** The zone left by the last opposing candle before a break; `mitigatedAt` is the bar that traded through it. */
export interface OrderBlock {
    dir: Dir;
    /** The block's candle. */
    index: number;
    time: number;
    top: number;
    bottom: number;
    mitigatedAt?: number;
}

/**
 * One block per break: the last candle of the leg (pivot … the bar before the break) that closed against the break
 * (a down-close for a bullish break), or, with none, the leg's extreme bar (its lowest low for a bullish break).
 * A bullish block is mitigated on the first bar, the break bar included, whose low (`wick`) or close (`close`) goes below
 * its bottom; a bearish one mirrors that above its top.
 */
export function findOrderBlocks(bars: readonly OHLCV[], breaks: readonly StructureBreak[], mitigation: 'close' | 'wick'): OrderBlock[] {
    const out: OrderBlock[] = [];
    for (const brk of breaks) {
        const from = Math.max(0, brk.pivot.index);
        const to = Math.min(brk.index - 1, bars.length - 1);
        if (to < from) continue;
        let pick = -1;
        for (let i = to; i >= from && pick < 0; i--) {
            const b = bars[i]!;
            if (brk.dir === 1 ? b.close < b.open : b.close > b.open) pick = i;
        }
        if (pick < 0) {
            pick = from;
            for (let i = from + 1; i <= to; i++) {
                if (brk.dir === 1 ? bars[i]!.low < bars[pick]!.low : bars[i]!.high > bars[pick]!.high) pick = i;
            }
        }
        const b = bars[pick]!;
        const block: OrderBlock = { dir: brk.dir, index: pick, time: b.time, top: b.high, bottom: b.low };
        // From the break bar itself: a break bar that wicks through its block has already traded it.
        for (let i = brk.index; i < bars.length; i++) {
            const x = bars[i]!;
            const through = brk.dir === 1
                ? (mitigation === 'wick' ? x.low : x.close) < block.bottom
                : (mitigation === 'wick' ? x.high : x.close) > block.top;
            if (through) { block.mitigatedAt = i; break; }
        }
        out.push(block);
    }
    return out;
}

/** A three-candle imbalance: the middle candle's range that the candles either side of it never overlapped. */
export interface FairValueGap {
    dir: Dir;
    /** The middle candle. */
    index: number;
    time: number;
    top: number;
    bottom: number;
    /** The first bar that traded to the far edge. */
    filledAt?: number;
}

/**
 * Bullish at bar `i` when its low is above the high two bars back (zone: that high up to this low), bearish when
 * its high is below the low two bars back, each only when at least `minSize[i]` wide (a NaN minimum gives none).
 * A gap is filled by the first later bar that reaches its far edge: a low at or below a bullish gap's bottom, a
 * high at or above a bearish gap's top.
 */
export function findFairValueGaps(bars: readonly OHLCV[], minSize: readonly number[]): FairValueGap[] {
    const out: FairValueGap[] = [];
    for (let i = 2; i < bars.length; i++) {
        const min = minSize[i];
        if (min === undefined || !Number.isFinite(min)) continue;
        const a = bars[i - 2]!;
        const c = bars[i]!;
        let gap: FairValueGap | null = null;
        if (c.low > a.high && c.low - a.high >= min) gap = { dir: 1, index: i - 1, time: bars[i - 1]!.time, top: c.low, bottom: a.high };
        else if (c.high < a.low && a.low - c.high >= min) gap = { dir: -1, index: i - 1, time: bars[i - 1]!.time, top: a.low, bottom: c.high };
        if (!gap) continue;
        for (let k = i + 1; k < bars.length; k++) {
            if (gap.dir === 1 ? bars[k]!.low <= gap.bottom : bars[k]!.high >= gap.top) { gap.filledAt = k; break; }
        }
        out.push(gap);
    }
    return out;
}

/** Two consecutive pivots of one kind at nearly the same price: equal highs (EQH) or equal lows (EQL). */
export interface EqualLevel {
    kind: 'high' | 'low';
    first: Pivot;
    second: Pivot;
}

/** Each pivot against the previous one of its kind; equal when closer than `tolerance` at the second's confirmation. */
export function findEqualLevels(pivots: readonly Pivot[], tolerance: readonly number[]): EqualLevel[] {
    const out: EqualLevel[] = [];
    const last: { high?: Pivot; low?: Pivot } = {};
    for (const p of [...pivots].sort((a, b) => a.index - b.index)) {
        const prev = last[p.kind];
        const tol = tolerance[p.confirmedAt];
        if (prev && tol !== undefined && Math.abs(p.price - prev.price) < tol) out.push({ kind: p.kind, first: prev, second: p });
        last[p.kind] = p;
    }
    return out;
}

/** HH / LH for each high against the previous high, HL / LL for each low against the previous low. */
export function swingLabels(pivots: readonly Pivot[]): Array<{ pivot: Pivot; text: 'HH' | 'LH' | 'HL' | 'LL' }> {
    const out: Array<{ pivot: Pivot; text: 'HH' | 'LH' | 'HL' | 'LL' }> = [];
    const last: { high?: Pivot; low?: Pivot } = {};
    for (const p of [...pivots].sort((a, b) => a.index - b.index)) {
        const prev = last[p.kind];
        if (prev) {
            const text = p.kind === 'high' ? (p.price > prev.price ? 'HH' : 'LH') : (p.price > prev.price ? 'HL' : 'LL');
            out.push({ pivot: p, text });
        }
        last[p.kind] = p;
    }
    return out;
}

/** The swing range in play: from the last high and low pivots, widened by any bar that went beyond them since. */
export interface SwingRange {
    top: number;
    topTime: number;
    bottom: number;
    bottomTime: number;
    /** The earlier of the two pivots: where the range's drawings start. */
    fromTime: number;
}

export function currentRange(bars: readonly OHLCV[], pivots: readonly Pivot[]): SwingRange | null {
    let high: Pivot | undefined;
    let low: Pivot | undefined;
    for (const p of pivots) {
        if (p.kind === 'high' && (!high || p.index > high.index)) high = p;
        if (p.kind === 'low' && (!low || p.index > low.index)) low = p;
    }
    if (!high || !low) return null;
    let top = high.price;
    let topTime = high.time;
    for (let i = high.index + 1; i < bars.length; i++) {
        if (bars[i]!.high > top) { top = bars[i]!.high; topTime = bars[i]!.time; }
    }
    let bottom = low.price;
    let bottomTime = low.time;
    for (let i = low.index + 1; i < bars.length; i++) {
        if (bars[i]!.low < bottom) { bottom = bars[i]!.low; bottomTime = bars[i]!.time; }
    }
    return { top, topTime, bottom, bottomTime, fromTime: Math.min(high.time, low.time) };
}

/** Premium = the top quarter of the range, discount = the bottom quarter, equilibrium = 48–52%. `[bottom, top]` each. */
export function zoneBounds(r: SwingRange): { premium: [number, number]; equilibrium: [number, number]; discount: [number, number] } {
    const at = (pct: number) => r.bottom + ((r.top - r.bottom) * pct) / 100;
    return { premium: [at(75), r.top], equilibrium: [at(48), at(52)], discount: [r.bottom, at(25)] };
}
