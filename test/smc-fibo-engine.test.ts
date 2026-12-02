// SMC Fibo OTE engine: structure, order blocks and the range (Task 1), then the setup machine (Task 2).
import { describe, it, expect } from 'vitest';
import type { OHLCV } from '../src/core/model/ohlcv';
import { SmcFiboEngine, advanceSetup, extremeSince, hasConfluence } from '../src/core/native-indicators/smc-fibo/engine';
import { DEFAULT_CONFIG, type BarFlags, type Block, type Setup, type SmcFiboConfig } from '../src/core/native-indicators/smc-fibo/types';
import { H, LONG_ROWS, SCENARIO_CONFIG, T0, candles, mirror } from './smc-fibo-fixtures';

function run(bars: OHLCV[], cfg: Partial<SmcFiboConfig> = {}) {
    const engine = new SmcFiboEngine({ ...SCENARIO_CONFIG, ...cfg });
    const events = bars.flatMap((b) => engine.update(b));
    return { engine, events, snap: engine.snapshot() };
}

describe('extremeSince', () => {
    const b = candles([[10, 5, 7], [11, 4, 8], [12, 4, 9], [13, 6, 10], [12.5, 5.5, 9]]);

    it('finds the lowest low and the highest high since a bar, ties to the most recent bar', () => {
        expect(extremeSince(b, 0, true)).toEqual({ price: 4, other: 12, bar: 2 });
        expect(extremeSince(b, 0, false)).toEqual({ price: 13, other: 6, bar: 3 });
        expect(extremeSince(b, 4, false)).toEqual({ price: 12.5, other: 5.5, bar: 4 });
    });

    it('looks back at most 2000 bars', () => {
        const long = candles(Array.from({ length: 3000 }, (_, i): [number, number, number] => [60, i === 100 ? 1 : 50, 55]));
        expect(extremeSince(long, 0, true)).toEqual({ price: 50, other: 60, bar: 2999 });
    });
});

describe('SmcFiboEngine: ATR', () => {
    it("is Wilder's, seeded with the mean of the first atrLen true ranges", () => {
        const e = new SmcFiboEngine({ ...SCENARIO_CONFIG, atrLen: 2 });
        const rows = candles([[12, 10, 11], [14, 10, 12], [18, 12, 15]]);
        e.update(rows[0]!);
        expect(e.snapshot().atr).toBeUndefined();
        e.update(rows[1]!);
        expect(e.snapshot().atr).toBeCloseTo(3, 10);
        e.update(rows[2]!);
        expect(e.snapshot().atr).toBeCloseTo(4.5, 10);
    });
});

describe('SmcFiboEngine: structure', () => {
    it('a swing break creates the range, with its order blocks', () => {
        const { snap } = run(candles(LONG_ROWS.slice(0, 10)));
        expect(snap.setup).toMatchObject({ dir: 1, state: 'waiting', anchor: 9, anchorBar: 6, extreme: 11.8, extremeBar: 9, breaks: 0 });
        expect(snap.swingBreaks).toEqual([{ kind: 'BOS', dir: 1, pivotBar: 2, pivotPrice: 11, bar: 9 }]);
        const bull = snap.blocks.filter((x) => x.dir === 1);
        expect(bull).toHaveLength(2); // the swing break and the internal break each add one
        for (const x of bull) expect(x).toMatchObject({ bar: 6, top: 10, bottom: 9 });
    });

    it('the same bars mirrored make a bearish range', () => {
        const { snap } = run(mirror(candles(LONG_ROWS.slice(0, 10))));
        expect(snap.setup).toMatchObject({ dir: -1, state: 'waiting', anchor: 11, extreme: 8.2 });
    });

    it("a close below a bullish block's bottom mitigates it", () => {
        const bars = candles([...LONG_ROWS.slice(0, 10), [9.5, 8.5, 8.9]]);
        expect(run(bars).snap.blocks.filter((x) => x.dir === 1)).toEqual([]);
    });
});

describe('SmcFiboEngine: degenerate input', () => {
    it('fewer bars than the swing length: no throw, no range, no events', () => {
        const { events, snap } = run(candles(LONG_ROWS.slice(0, 3)), { swingLen: 50 });
        expect(events).toEqual([]);
        expect(snap.setup).toBeNull();
    });

    it('an engine that saw nothing snapshots empty', () => {
        const snap = new SmcFiboEngine().snapshot();
        expect(snap.setup).toBeNull();
        expect(snap.atr).toBeUndefined();
        expect([snap.signals, snap.skips, snap.swingBreaks, snap.blocks]).toEqual([[], [], [], []]);
    });

    it('a flat series (zero range, ATR 0) makes no range and no events', () => {
        const { events, snap } = run(candles(Array.from({ length: 200 }, (): [number, number, number] => [10, 10, 10])));
        expect(events).toEqual([]);
        expect(snap.setup).toBeNull();
        expect(snap.atr).toBe(0);
    });
});

// ── the setup machine, one bar at a time, on a range of 2.8 (level 1 = 10.0696, 2 = 9.826, 3 = 9.5992) ──

const unit: SmcFiboConfig = { ...DEFAULT_CONFIG, toleranceAtr: 0, slBufferAtr: 0 };
const longSetup = (over: Partial<Setup> = {}): Setup => ({ dir: 1, state: 'waiting', anchor: 9, anchorBar: 6, extreme: 11.8, extremeBar: 9, breaks: 0, ...over });
const shortSetup = (over: Partial<Setup> = {}): Setup => ({ dir: -1, state: 'waiting', anchor: 11, anchorBar: 6, extreme: 8.2, extremeBar: 9, breaks: 0, ...over });
const barAt = (index: number, high: number, low: number, close: number) => ({ index, time: T0 + index * H, high, low, close });
const NONE: BarFlags = { inBullBreak: false, inBearBreak: false, inBullChoch: false, inBearChoch: false };
const ctx = (over: Partial<{ atr: number; cfg: SmcFiboConfig; confluence: (a: number, b: number) => boolean }> = {}) => ({ atr: 1, cfg: unit, confluence: () => true, ...over });

describe('advanceSetup', () => {
    it('a close beyond the strong low (or high) cancels the setup', () => {
        const l = longSetup();
        expect(advanceSetup(l, barAt(12, 10, 8.5, 8.9), NONE, ctx())).toEqual([]);
        expect(l.state).toBe('cancelled');
        const sh = shortSetup();
        advanceSetup(sh, barAt(12, 11.5, 10, 11.2), NONE, ctx());
        expect(sh.state).toBe('cancelled');
    });

    it('a new weak high redraws the range, resets the break count and revives a cancelled setup', () => {
        const l = longSetup({ state: 'cancelled', breaks: 1 });
        advanceSetup(l, barAt(12, 12, 10.5, 11.5), NONE, ctx());
        expect(l).toMatchObject({ state: 'waiting', extreme: 12, extremeBar: 12, breaks: 0 });
        const sh = shortSetup({ state: 'cancelled', breaks: 1 });
        advanceSetup(sh, barAt(12, 9.5, 8, 8.5), NONE, ctx());
        expect(sh).toMatchObject({ state: 'waiting', extreme: 8, extremeBar: 12, breaks: 0 });
    });

    it('only internal breaks against the pullback count', () => {
        const l = longSetup();
        advanceSetup(l, barAt(12, 11, 10.5, 10.8), { ...NONE, inBullBreak: true }, ctx());
        expect(l.breaks).toBe(0);
        advanceSetup(l, barAt(13, 11, 10.5, 10.8), { ...NONE, inBearBreak: true }, ctx());
        expect(l.breaks).toBe(1);
        const sh = shortSetup();
        advanceSetup(sh, barAt(12, 9.5, 9, 9.2), { ...NONE, inBullBreak: true }, ctx());
        expect(sh.breaks).toBe(1);
    });

    it('a wick into the entry level is a touch; in close mode only a close is', () => {
        const wick = longSetup({ breaks: 1 });
        advanceSetup(wick, barAt(14, 10.6, 10.0, 10.5), NONE, ctx({ cfg: { ...unit, minBreaks: 1 } }));
        expect(wick.state).toBe('inZone');
        const close = longSetup({ breaks: 1 });
        advanceSetup(close, barAt(14, 10.6, 10.0, 10.5), NONE, ctx({ cfg: { ...unit, minBreaks: 1, touch: 'close' } }));
        expect(close.state).toBe('waiting');
    });

    it('the entry level picks which level has to be reached', () => {
        const touched = (entryLevel: 1 | 2 | 3, low: number): string => {
            const s = longSetup({ breaks: 1 });
            advanceSetup(s, barAt(14, 10.6, low, 10.5), NONE, ctx({ cfg: { ...unit, minBreaks: 1, entryLevel } }));
            return s.state;
        };
        expect(touched(2, 10.0)).toBe('waiting'); // 9.826 not reached
        expect(touched(2, 9.8)).toBe('inZone');
        expect(touched(3, 9.8)).toBe('waiting'); // 9.5992 not reached
        expect(touched(3, 9.5)).toBe('inZone');
    });

    it('a touch with enough breaks and confluence goes in zone and remembers the sweep', () => {
        const l = longSetup({ breaks: 1 });
        expect(advanceSetup(l, barAt(14, 10.4, 9.95, 10.0), NONE, ctx({ cfg: { ...unit, minBreaks: 1 } }))).toEqual([]);
        expect(l).toMatchObject({ state: 'inZone', touchBar: 14, sweep: 9.95 });
        const sh = shortSetup({ breaks: 1 });
        advanceSetup(sh, barAt(14, 10.05, 9.6, 10.0), NONE, ctx({ cfg: { ...unit, minBreaks: 1 } }));
        expect(sh).toMatchObject({ state: 'inZone', touchBar: 14, sweep: 10.05 });
    });

    it('a failed touch cancels and says what was missing', () => {
        const touch = (minBreaks: number, confluence: boolean) => {
            const s = longSetup({ breaks: 1 });
            const events = advanceSetup(s, barAt(14, 10.4, 9.95, 10.0), NONE, ctx({ cfg: { ...unit, minBreaks }, confluence: () => confluence }));
            return { state: s.state, events };
        };
        const skip = (missing: Array<'structure' | 'confluence'>) => [{ type: 'skip', skip: { bar: 14, time: T0 + 14 * H, dir: 1, price: 9.95, missing, breaks: 1 } }];
        expect(touch(2, false)).toEqual({ state: 'cancelled', events: skip(['structure', 'confluence']) });
        expect(touch(1, false)).toEqual({ state: 'cancelled', events: skip(['confluence']) });
        expect(touch(2, true)).toEqual({ state: 'cancelled', events: skip(['structure']) });
    });

    it('an in-zone setup signals on an internal CHoCH inside the window', () => {
        const l = longSetup({ state: 'inZone', touchBar: 14, sweep: 9.9, breaks: 1 });
        const events = advanceSetup(l, barAt(17, 10.9, 10.1, 10.8), { ...NONE, inBullChoch: true }, ctx());
        expect(l.state).toBe('signalled');
        expect(events).toHaveLength(1);
        const e = events[0]!;
        if (e.type !== 'signal') throw new Error('expected a signal');
        expect(e.signal).toMatchObject({ bar: 17, time: T0 + 17 * H, dir: 1, sl: 9.9, tp1: 11.8 });
        expect(e.signal.tp2).toBeCloseTo(12.556, 6);
    });

    it('the stop sits beyond the sweep by the ATR buffer, and a short mirrors a long', () => {
        const l = longSetup({ state: 'inZone', touchBar: 14, sweep: 9.9 });
        const [le] = advanceSetup(l, barAt(17, 10.9, 10.1, 10.8), { ...NONE, inBullChoch: true }, ctx({ atr: 0.9, cfg: { ...unit, slBufferAtr: 0.1 } }));
        if (le?.type !== 'signal') throw new Error('expected a signal');
        expect(le.signal.sl).toBeCloseTo(9.81, 10);
        const sh = shortSetup({ state: 'inZone', touchBar: 14, sweep: 10.1 });
        const [se] = advanceSetup(sh, barAt(17, 9.9, 9.1, 9.2), { ...NONE, inBearChoch: true }, ctx());
        if (se?.type !== 'signal') throw new Error('expected a signal');
        expect(se.signal).toMatchObject({ dir: -1, sl: 10.1, tp1: 8.2 });
        expect(se.signal.tp2).toBeCloseTo(7.444, 6);
    });

    it('the sweep widens with lower lows while in zone', () => {
        const l = longSetup({ state: 'inZone', touchBar: 14, sweep: 9.9 });
        advanceSetup(l, barAt(15, 10.5, 9.7, 10.2), NONE, ctx());
        expect(l).toMatchObject({ state: 'inZone', sweep: 9.7 });
    });

    it('no CHoCH within maxBars cancels it, and a CHoCH too late does not signal', () => {
        const cfg = { ...unit, maxBars: 2 };
        const waiting = longSetup({ state: 'inZone', touchBar: 14, sweep: 9.9 });
        advanceSetup(waiting, barAt(16, 10.5, 10.0, 10.2), NONE, ctx({ cfg }));
        expect(waiting.state).toBe('inZone'); // 2 bars after the touch: still inside
        const late = longSetup({ state: 'inZone', touchBar: 14, sweep: 9.9 });
        expect(advanceSetup(late, barAt(17, 10.9, 10.1, 10.8), { ...NONE, inBullChoch: true }, ctx({ cfg }))).toEqual([]);
        expect(late.state).toBe('cancelled');
    });

    it('a signalled or cancelled setup does nothing until a new extreme', () => {
        for (const state of ['signalled', 'cancelled'] as const) {
            const s = longSetup({ state, breaks: 1, touchBar: 14, sweep: 9.9 });
            const events = advanceSetup(s, barAt(18, 10.4, 9.95, 10.0), { ...NONE, inBullChoch: true, inBearBreak: true }, ctx());
            expect(events).toEqual([]);
            expect(s).toMatchObject({ state, breaks: 1 });
        }
    });
});

describe('hasConfluence', () => {
    const blocks: Block[] = [{ dir: 1, bar: 6, top: 10, bottom: 9 }];
    const zone = [9.5992, 10.0696] as const;
    const modes = (dir: 1 | -1, z: readonly [number, number], tol: number, sr: number[], list = blocks) =>
        (['either', 'both', 'ob', 'sr', 'none'] as const).map((m) => hasConfluence(m, dir, z, tol, list, sr));

    it('an order block of the setup direction that overlaps the zone counts, per mode', () => {
        expect(modes(1, zone, 0, [11, 9])).toEqual([true, false, true, false, true]); // either, both, ob, sr, none
        expect(modes(1, zone, 0, [9.8])).toEqual([true, true, true, true, true]);
    });

    it('a block of the other direction does not count', () => {
        expect(modes(1, zone, 0, [], [{ dir: -1, bar: 6, top: 10, bottom: 9 }])).toEqual([false, false, false, false, true]);
    });

    it('the zone may be given in either order', () => {
        expect(modes(1, [zone[1], zone[0]], 0, [9.8])).toEqual(modes(1, zone, 0, [9.8]));
    });

    it('the tolerance widens the zone', () => {
        expect(hasConfluence('sr', 1, zone, 0, [], [10.5])).toBe(false);
        expect(hasConfluence('sr', 1, zone, 0.5, [], [10.5])).toBe(true);
    });
});

describe('SmcFiboEngine: a long setup, bar by bar', () => {
    it('walks a long setup to a BUY on bar 17', () => {
        const engine = new SmcFiboEngine({ ...SCENARIO_CONFIG });
        const events = candles(LONG_ROWS).map((b) => engine.update(b));
        events.forEach((e, i) => expect(e.length, `bar ${i}`).toBe(i === 17 ? 1 : 0));
        const snap = engine.snapshot();
        expect(snap.signals).toHaveLength(1);
        expect(snap.signals[0]).toMatchObject({ bar: 17, dir: 1, sl: 9.9, tp1: 11.8 });
        expect(snap.signals[0]!.tp2).toBeCloseTo(12.556, 6);
        expect(snap.setup).toMatchObject({ state: 'signalled', breaks: 1 });
    });

    it('the mirror walks a short setup to a SELL', () => {
        const { snap } = run(mirror(candles(LONG_ROWS)));
        expect(snap.signals[0]).toMatchObject({ bar: 17, dir: -1, tp1: 8.2 });
        expect(snap.signals[0]!.sl).toBeCloseTo(10.1, 10);
        expect(snap.signals[0]!.tp2).toBeCloseTo(7.444, 6);
    });

    it('too few internal breaks cancel at the touch', () => {
        const { snap } = run(candles(LONG_ROWS), { minBreaks: 2 });
        expect(snap.signals).toEqual([]);
        expect(snap.skips).toEqual([{ bar: 14, time: T0 + 14 * H, dir: 1, price: 9.95, missing: ['structure'], breaks: 1 }]);
    });

    it('no confluence cancels at the touch', () => {
        const { snap } = run(candles(LONG_ROWS), { confluence: 'sr' }); // no S/R level lies in the zone
        expect(snap.signals).toEqual([]);
        expect(snap.skips[0]).toMatchObject({ bar: 14, missing: ['confluence'] });
    });

    it('a wick into the zone is not a touch in close mode', () => {
        const rows = LONG_ROWS.map((r, i): readonly [number, number, number] => (i === 14 || i === 16 ? [r[0], r[1], 10.2] : r));
        const { snap } = run(candles(rows), { touch: 'close' });
        expect(snap.signals).toEqual([]);
        expect(snap.setup).toMatchObject({ state: 'waiting', breaks: 1 });
    });

    it('entry level 3 is never reached here', () => {
        const { snap } = run(candles(LONG_ROWS), { entryLevel: 3 });
        expect(snap.signals).toEqual([]);
        expect(snap.setup?.state).toBe('waiting');
    });

    it('levels entered out of order still make the zone', () => {
        const { snap } = run(candles(LONG_ROWS), { levels: [0.786, 0.705, 0.618], entryLevel: 3 });
        expect(snap.signals[0]).toMatchObject({ bar: 17, dir: 1 });
    });

    it('the CHoCH window can expire', () => {
        const { snap } = run(candles(LONG_ROWS), { maxBars: 2 });
        expect(snap.signals).toEqual([]);
        expect(snap.skips).toEqual([]);
        expect(snap.setup?.state).toBe('cancelled');
    });

    it('a new weak high after the signal redraws the range', () => {
        const { snap } = run(candles([...LONG_ROWS, [12.0, 10.9, 11.5]]));
        expect(snap.setup).toMatchObject({ state: 'waiting', extreme: 12, extremeBar: 18, breaks: 0, anchor: 9 });
    });

    it('a new swing break replaces the setup', () => {
        const { snap } = run(candles([...LONG_ROWS, [12.5, 11.6, 12.4]]));
        expect(snap.setup).toMatchObject({ state: 'waiting', anchor: 9.9, anchorBar: 16, extreme: 12.5, extremeBar: 18, breaks: 0 });
        expect(snap.swingBreaks).toHaveLength(2);
    });

    it('does not advance while the ATR is not defined: the break on bar 13 is not counted', () => {
        const { snap } = run(candles(LONG_ROWS), { atrLen: 16 }); // defined from bar 15
        expect(snap.signals).toEqual([]);
        expect(snap.skips).toEqual([{ bar: 15, time: T0 + 15 * H, dir: 1, price: 10.0, missing: ['structure'], breaks: 0 }]);
    });
});
