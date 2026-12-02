// Smart Money Concepts detection, function by function, on hand-made bars.
import { describe, it, expect } from 'vitest';
import type { OHLCV } from '../src/core/model/ohlcv';
import {
    currentRange, findBreaks, findEqualLevels, findFairValueGaps, findOrderBlocks, findPivots, pivotAt, swingLabels, zoneBounds,
    type Dir, type Pivot, type StructureBreak,
} from '../src/core/native-indicators/classics/smc-core';

const H = 3_600_000;
/** Bars from [high, low, close] rows (open = previous close, or close for the first). */
function bars(rows: Array<[number, number, number]>): OHLCV[] {
    return rows.map(([high, low, close], i) => ({ time: i * H, open: i ? rows[i - 1]![2] : close, high, low, close, volume: 1 }));
}
/** Bars from a list of lows (high = low + 1, close = mid). */
const fromLows = (lows: number[]): OHLCV[] => bars(lows.map((l) => [l + 1, l, l + 0.5]));

describe('findPivots', () => {
    it('marks a trough, confirmed length bars later', () => {
        const p = findPivots(fromLows([10, 9, 8, 7, 8, 9, 10]), 2);
        expect(p).toEqual([{ kind: 'low', index: 3, time: 3 * H, price: 7, confirmedAt: 5 }]);
    });

    it('flat tops give one pivot (the first), not none or several', () => {
        const b = bars([1, 2, 5, 5, 5, 2, 1].map((h) => [h, h - 1, h - 0.5]));
        expect(findPivots(b, 2).filter((x) => x.kind === 'high').map((x) => x.index)).toEqual([2]);
    });

    it('finds nothing with fewer bars than 2·length+1', () => {
        expect(findPivots(fromLows([10, 9, 8, 9]), 2)).toEqual([]);
        expect(findPivots([], 5)).toEqual([]);
    });
});

describe('pivotAt', () => {
    it('agrees with findPivots at every bar', () => {
        const b = Array.from({ length: 300 }, (_, i) => ({ high: 100 + Math.sin(i / 3) * 5 + (i % 7), low: 95 + Math.sin(i / 3) * 5 - (i % 5), close: 98 }));
        const full = bars(b.map((x) => [x.high, x.low, x.close]));
        const found = findPivots(full, 4);
        for (let i = 0; i < full.length; i++) {
            const at = pivotAt(full, i, 4);
            expect(at.high, `high @${i}`).toBe(found.some((p) => p.kind === 'high' && p.index === i));
            expect(at.low, `low @${i}`).toBe(found.some((p) => p.kind === 'low' && p.index === i));
        }
    });

    it('a flat top is a pivot only at its first bar, and a bar without length bars on a side is none', () => {
        const b = bars([1, 2, 5, 5, 5, 2, 1].map((h) => [h, h - 1, h - 0.5]));
        expect([2, 3, 4].map((i) => pivotAt(b, i, 2).high)).toEqual([true, false, false]);
        expect(pivotAt(b, 1, 2)).toEqual({ high: false, low: false });
        expect(pivotAt(b, 6, 2)).toEqual({ high: false, low: false });
    });
});

/**
 * A high pivot at 1 (13) and a low pivot at 2 (9), length 1. Bar 4 closes below the low (a BOS down from no trend),
 * bar 5 closes above the high (a CHoCH up), bar 6 closes above it again.
 */
const swing = bars([
    [12, 10, 11],
    [13, 11, 12],
    [12, 9, 10],
    [12, 10, 11],
    [11, 7, 8],
    [15, 8, 14],
    [17, 14, 16],
]);

describe('findBreaks', () => {
    it('a close beyond a pivot is a BOS with the trend (or with none yet) and a CHoCH against it', () => {
        const { breaks, trend } = findBreaks(swing, findPivots(swing, 1));
        expect(breaks.map((b) => [b.kind, b.dir, b.index, b.pivot.index])).toEqual([
            ['BOS', -1, 4, 2],
            ['CHoCH', 1, 5, 1],
        ]);
        expect(trend).toBe(1);
    });

    it('a pivot breaks only once', () => {
        const { breaks } = findBreaks(swing, findPivots(swing, 1));
        expect(breaks.filter((b) => b.pivot.index === 1)).toHaveLength(1); // bar 6 closes above it again: no second break
    });

    it('reports a break on the last bar', () => {
        const upToBreak = swing.slice(0, 6);
        const { breaks } = findBreaks(upToBreak, findPivots(upToBreak, 1));
        expect(breaks[breaks.length - 1]!.index).toBe(upToBreak.length - 1);
        expect(breaks[breaks.length - 1]!.time).toBe(5 * H);
    });

    it('no pivots, no breaks, no trend', () => {
        expect(findBreaks(swing, [])).toEqual({ breaks: [], trend: 0 });
    });
});

describe('findOrderBlocks', () => {
    const breakAt = (dir: Dir, pivotIndex: number, index: number, list: OHLCV[]): StructureBreak => ({
        kind: 'BOS', dir, index, time: list[index]!.time,
        pivot: { kind: dir === 1 ? 'high' : 'low', index: pivotIndex, time: list[pivotIndex]!.time, price: dir === 1 ? list[pivotIndex]!.high : list[pivotIndex]!.low, confirmedAt: pivotIndex + 1 },
    });

    it('takes the last opposite-close candle of the breaking leg as the block', () => {
        const { breaks } = findBreaks(swing, findPivots(swing, 1));
        const blocks = findOrderBlocks(swing, breaks, 'wick');
        // bearish BOS at 4 (leg 2..3): the last up-close is bar 3 → 12–10; bullish CHoCH at 5 (leg 1..4): bar 4 → 11–7
        expect(blocks.map((b) => [b.dir, b.index, b.top, b.bottom])).toEqual([
            [-1, 3, 12, 10],
            [1, 4, 11, 7],
        ]);
    });

    it('with no opposite candle uses the extreme bar of the leg', () => {
        const rising = bars([
            [11, 9, 10], [12, 10, 11], [13, 8.5, 12], [14, 12, 13], [16, 13, 15],
        ]); // every close is up: no down-close candle in the leg
        const [block] = findOrderBlocks(rising, [breakAt(1, 0, 4, rising)], 'wick');
        expect([block!.index, block!.bottom]).toEqual([2, 8.5]); // the lowest low of bars 0..3
    });

    it('wick mitigation ends a block when a low trades through it; close mitigation waits for a close through it', () => {
        const more = [...swing, ...bars([[16, 6.5, 9], [10, 5, 6]]).map((b, i) => ({ ...b, time: (7 + i) * H }))];
        const { breaks } = findBreaks(more, findPivots(more, 1));
        const bull = (mode: 'wick' | 'close') => findOrderBlocks(more, breaks, mode).find((b) => b.dir === 1 && b.index === 4)!;
        expect(bull('wick').mitigatedAt).toBe(7);
        expect(bull('close').mitigatedAt).toBe(8);
    });

    it('a block the break bar itself wicks through is mitigated on that bar (wick), not by close', () => {
        const swept = bars([[12, 10, 11], [13, 11, 12], [12, 9.5, 10], [15, 9, 14], [15, 13.5, 14.5]]);
        const brk = breakAt(1, 1, 3, swept);
        expect(findOrderBlocks(swept, [brk], 'wick')[0]).toMatchObject({ index: 2, top: 12, bottom: 9.5, mitigatedAt: 3 });
        expect(findOrderBlocks(swept, [brk], 'close')[0]!.mitigatedAt).toBeUndefined();
    });

    it('a block broken on the bar right after its break is mitigated there', () => {
        const quick = bars([[12, 10, 11], [13, 11, 12], [12, 9.5, 10], [15, 10, 14], [14, 9, 9.2]]);
        const [block] = findOrderBlocks(quick, [breakAt(1, 1, 3, quick)], 'wick');
        expect(block!.mitigatedAt).toBe(4);
    });
});

describe('findFairValueGaps', () => {
    const size = (n: number, v: number): number[] => Array.from({ length: n }, () => v);
    /** Bar 2's low (11) clears bar 0's high (10): a bullish gap 10–11 on bar 1. Bar 3 dips into it, bar 4 fills it. */
    const up = bars([[10, 9, 9.5], [12, 10, 11.5], [14, 11, 13], [13, 10.5, 11], [12, 9, 10]]);
    /** Bar 2's high (8) stays under bar 0's low (11): a bearish gap 8–11 on bar 1. Bar 4 fills it. */
    const down = bars([[12, 11, 11.5], [11, 9, 9.5], [8, 7, 7.5], [9.5, 7.5, 9], [11.5, 7.8, 11]]);

    it('finds a bullish and a bearish gap with their zones', () => {
        expect(findFairValueGaps(up, size(5, 0))).toEqual([{ dir: 1, index: 1, time: 1 * H, top: 11, bottom: 10, filledAt: 4 }]);
        expect(findFairValueGaps(down, size(5, 0))).toEqual([{ dir: -1, index: 1, time: 1 * H, top: 11, bottom: 8, filledAt: 4 }]);
    });

    it('skips a gap smaller than the minimum size, keeps one exactly at it', () => {
        expect(findFairValueGaps(up, size(5, 1.5))).toEqual([]);
        expect(findFairValueGaps(up, size(5, 1))).toHaveLength(1);
    });

    it('stays open while price only enters it; fills when price reaches the far edge', () => {
        const [gap] = findFairValueGaps(up.slice(0, 4), size(4, 0)); // bar 3 trades to 10.5, inside 10–11
        expect(gap!.filledAt).toBeUndefined();
    });

    it('a NaN minimum (ATR warm-up) gives no gap', () => {
        expect(findFairValueGaps(up, size(5, Number.NaN))).toEqual([]);
    });
});

const pivot = (kind: 'high' | 'low', index: number, price: number): Pivot => ({ kind, index, time: index * H, price, confirmedAt: index + 1 });

describe('findEqualLevels', () => {
    const tol = (v: number): number[] => Array.from({ length: 10 }, () => v);
    const pivots = [pivot('high', 2, 100), pivot('low', 4, 90), pivot('high', 6, 100.05)];

    it('two highs within the tolerance are equal highs, even with a low between them', () => {
        const eq = findEqualLevels(pivots, tol(0.1));
        expect(eq.map((e) => [e.kind, e.first.index, e.second.index])).toEqual([['high', 2, 6]]);
    });

    it('two highs farther apart than the tolerance are not', () => {
        expect(findEqualLevels(pivots, tol(0.01))).toEqual([]);
    });
});

describe('swingLabels', () => {
    it('labels each pivot against the previous one of its kind', () => {
        const zigzag = [pivot('high', 1, 10), pivot('low', 2, 5), pivot('high', 3, 12), pivot('low', 4, 6), pivot('high', 5, 11), pivot('low', 6, 4)];
        expect(swingLabels(zigzag).map((l) => [l.pivot.index, l.text])).toEqual([[3, 'HH'], [4, 'HL'], [5, 'LH'], [6, 'LL']]);
    });
});

describe('currentRange and zoneBounds', () => {
    const b = bars([[10, 8, 9], [12, 9, 11], [11, 7, 8], [10, 8, 9], [11, 9, 10], [14, 10, 13], [12, 9, 10]]);

    it('spans the last high and low pivots, extended by a later new high', () => {
        expect(currentRange(b, [pivot('high', 1, 12), pivot('low', 2, 7)])).toEqual({ top: 14, topTime: 5 * H, bottom: 7, bottomTime: 2 * H, fromTime: 1 * H });
    });

    it('is null without both a high and a low pivot', () => {
        expect(currentRange(b, [pivot('high', 1, 12)])).toBeNull();
        expect(currentRange(b, [])).toBeNull();
    });

    it('premium is the top quarter, discount the bottom quarter, equilibrium 48–52%', () => {
        expect(zoneBounds({ top: 200, topTime: 0, bottom: 100, bottomTime: 0, fromTime: 0 })).toEqual({
            premium: [175, 200], equilibrium: [148, 152], discount: [100, 125],
        });
    });
});
