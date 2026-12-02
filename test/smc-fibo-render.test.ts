// SMC Fibo OTE: the settings the engine reads, the status line, alerts, and what a snapshot draws.
import { describe, it, expect } from 'vitest';
import type { OHLCV } from '../src/core/model/ohlcv';
import type { InputValue } from '../src/core/model/inputs';
import { SmcFiboEngine } from '../src/core/native-indicators/smc-fibo/engine';
import { DEFAULT_CONFIG, type SmcFiboConfig } from '../src/core/native-indicators/smc-fibo/types';
import { alertsFor, drawSnapshot, engineConfig, statusText } from '../src/core/native-indicators/smc-fibo/render';
import { LONG_ROWS, SCENARIO_CONFIG, T0, H, candles, mirror, walk } from './smc-fibo-fixtures';

const inputs = (over: Record<string, InputValue> = {}): Record<string, InputValue> => ({
    lvl1: 0.618, lvl2: 0.705, lvl3: 0.786, entryLevel: 'Level 1', touchMode: 'Wick', confluence: 'OB or S/R',
    toleranceAtr: 0.25, minBreaks: 2, maxBars: 30, slBufferAtr: 0.1, tp2Extension: 0.27,
    showFib: true, showOB: true, showStruct: true, showRisk: true, showSkip: true,
    bullColor: '#089981', bearColor: '#F23645', fibColor: '#787B86', ...over,
});

/** The engine over the scenario's 18 closed bars, and the chart's bars: those plus one forming bar. */
function scene(cfg: Partial<SmcFiboConfig> = {}, flip = false) {
    const closed = candles(LONG_ROWS);
    const engine = new SmcFiboEngine({ ...SCENARIO_CONFIG, ...cfg });
    const events = (flip ? mirror(closed) : closed).flatMap((b) => engine.update(b));
    const forming = candles([...LONG_ROWS, [10.9, 10.1, 10.8]]);
    return { snap: engine.snapshot(), events, bars: flip ? mirror(forming) : forming };
}
const ids = (xs: Array<{ id: string }>): string[] => xs.map((x) => x.id);

describe('engineConfig', () => {
    it('maps the settings to the engine config', () => {
        expect(engineConfig(inputs({ entryLevel: 'Level 3', touchMode: 'Close', confluence: 'OB and S/R', lvl1: 0.5, lvl2: 0.6, lvl3: 0.7, minBreaks: 3 }))).toMatchObject({
            entryLevel: 3, touch: 'close', confluence: 'both', levels: [0.5, 0.6, 0.7], minBreaks: 3,
        });
        const modes = ['OB or S/R', 'OB and S/R', 'OB only', 'S/R only', 'None'].map((m) => engineConfig(inputs({ confluence: m })).confluence);
        expect(modes).toEqual(['either', 'both', 'ob', 'sr', 'none']);
    });

    it('missing settings fall back to the defaults', () => {
        const d = DEFAULT_CONFIG;
        expect(engineConfig({})).toMatchObject({
            swingLen: d.swingLen, internalLen: d.internalLen, levels: d.levels, entryLevel: 1, touch: 'wick', confluence: 'either',
            toleranceAtr: d.toleranceAtr, minBreaks: d.minBreaks, maxBars: d.maxBars, slBufferAtr: d.slBufferAtr, tp2Extension: d.tp2Extension,
        });
    });

    it('clamps what would break the engine', () => {
        expect(engineConfig({ swingLen: 0, internalLen: -3, maxBars: 0, toleranceAtr: -1, slBufferAtr: -1, tp2Extension: -1, minBreaks: -2 })).toMatchObject({
            swingLen: 2, internalLen: 1, maxBars: 1, toleranceAtr: 0, slBufferAtr: 0, tp2Extension: 0, minBreaks: 0,
        });
    });
});

describe('statusText', () => {
    const cfg = { minBreaks: 2, maxBars: 10 };
    const setup = { dir: 1 as const, anchor: 9, anchorBar: 6, extreme: 11.8, extremeBar: 9, breaks: 1 };
    it('says where the setup stands', () => {
        expect(statusText({ ...setup, state: 'waiting' }, 12, cfg)).toBe('Waiting for pullback | internal breaks 1/2');
        expect(statusText({ ...setup, state: 'inZone', touchBar: 14 }, 17, cfg)).toBe('In zone | waiting for CHoCH (7 bars left)');
        expect(statusText({ ...setup, state: 'signalled' }, 17, cfg)).toBe('Signal out | waiting for a new range');
        expect(statusText({ ...setup, state: 'cancelled' }, 17, cfg)).toBe('Setup cancelled | waiting for a new range');
    });
});

describe('alertsFor', () => {
    it('turns a signal into an alert and ignores skips', () => {
        const { events } = scene();
        expect(alertsFor(events)).toEqual([{ title: 'SMC Fibo OTE', time: T0 + 17 * H, message: 'BUY · SL 9.9 · TP1 11.8 · TP2 12.556' }]);
        expect(alertsFor(scene({}, true).events)[0]!.message).toBe('SELL · SL 10.1 · TP1 8.2 · TP2 7.444');
        const skipped = scene({ minBreaks: 2 }).events;
        expect(skipped).toHaveLength(1);
        expect(alertsFor(skipped)).toEqual([]);
    });
});

describe('drawSnapshot', () => {
    it('draws the range, the zone, the blocks, the structure, the signal and its risk levels', () => {
        const { snap, bars } = scene();
        const out = drawSnapshot(snap, bars, inputs());
        const last = bars[bars.length - 1]!.time;
        const fib = out.lines.filter((l) => l.id.startsWith('smcfibo:line:fib-'));
        expect(fib).toHaveLength(6);
        for (const l of fib) expect(l).toMatchObject({ x2: last, extend: 'right' });
        [11.8, 10.4, 10.0696, 9.826, 9.5992, 9.0].forEach((y, k) => expect(fib.map((l) => l.y1).sort((a, b) => b - a)[k]).toBeCloseTo(y, 10));
        const zone = out.boxes.find((b) => b.id === 'smcfibo:box:zone#0')!;
        expect(zone.top).toBeCloseTo(10.0696, 10);
        expect(zone.bottom).toBeCloseTo(9.5992, 10);
        const status = out.labels.find((l) => l.id === 'smcfibo:label:status#0')!;
        expect(status.text).toBe('LONG setup · Signal out | waiting for a new range'); // one line: a second one overflows the label

        // at the right edge, a quarter of the range in from level 0, so a range that started long ago still shows it
        expect(status).toMatchObject({ x: last, style: 'label_right' });
        expect(status.y).toBeCloseTo(11.1, 10);
        expect(out.boxes.filter((b) => b.id.startsWith('smcfibo:box:block-'))).toHaveLength(snap.blocks.length);
        const buy = out.labels.find((l) => l.id === 'smcfibo:label:sig-17#0')!;
        expect(buy).toMatchObject({ text: 'BUY', yloc: 'belowbar', style: 'label_up', color: '#089981' });
        expect(buy.tooltip).toContain('SL 9.9');
        const risk = out.lines.filter((l) => l.id.startsWith('smcfibo:line:risk-'));
        expect(risk).toHaveLength(3);
        for (const l of risk) expect(l).toMatchObject({ x1: T0 + 17 * H, x2: last });
        expect(out.labels.filter((l) => l.id.startsWith('smcfibo:label:risk-')).map((l) => l.text).sort()).toEqual(['SL 9.9', 'TP1 11.8', 'TP2 12.556']);
        expect(out.lines.find((l) => l.id === 'smcfibo:line:brk-9-1#0')).toMatchObject({ y1: 11, x1: T0 + 2 * H, x2: T0 + 9 * H });
        expect(out.labels.find((l) => l.id.startsWith('smcfibo:label:brk-9-1'))?.text).toBe('BOS');
    });

    it('a short setup draws a SELL above the bar in the bearish colour', () => {
        const { snap, bars } = scene({}, true);
        const out = drawSnapshot(snap, bars, inputs());
        expect(out.labels.find((l) => l.id === 'smcfibo:label:sig-17#0')).toMatchObject({ text: 'SELL', yloc: 'abovebar', style: 'label_down', color: '#F23645' });
        expect(out.labels.find((l) => l.id === 'smcfibo:label:status#0')!.text).toContain('SHORT setup');
    });

    it('each toggle removes its drawings', () => {
        const { snap, bars } = scene();
        const has = (out: ReturnType<typeof drawSnapshot>, part: string): boolean => [...out.lines, ...out.boxes, ...out.labels].some((x) => x.id.includes(part));
        const off = (key: string) => drawSnapshot(snap, bars, inputs({ [key]: false }));
        const noFib = off('showFib');
        expect([has(noFib, ':fib-'), has(noFib, ':zone'), has(noFib, ':status')]).toEqual([false, false, false]);
        expect(has(off('showOB'), ':block-')).toBe(false);
        expect(has(off('showStruct'), ':brk-')).toBe(false);
        const noRisk = off('showRisk');
        expect(has(noRisk, ':risk-')).toBe(false);
        expect(has(noRisk, ':sig-')).toBe(true);
    });

    it('a skipped setup draws a cross with a tooltip', () => {
        const { snap, bars } = scene({ minBreaks: 2 });
        const out = drawSnapshot(snap, bars, inputs());
        const skip = out.labels.find((l) => l.id === 'smcfibo:label:skip-14#0')!;
        expect(skip.text).toBe('✕');
        expect(skip.tooltip).toContain('missing structure');
        expect(skip.tooltip).toContain('1/2');
        expect(drawSnapshot(snap, bars, inputs({ showSkip: false })).labels.some((l) => l.id.includes(':skip-'))).toBe(false);
    });

    it('ids are unique, and the same snapshot draws the same ids twice', () => {
        const { snap, bars } = scene();
        const a = drawSnapshot(snap, bars, inputs());
        const all = [...ids(a.lines), ...ids(a.boxes), ...ids(a.labels)];
        expect(new Set(all).size).toBe(all.length);
        const b = drawSnapshot(snap, bars, inputs());
        expect([...ids(b.lines), ...ids(b.boxes), ...ids(b.labels)]).toEqual(all);
    });

    it('draws only the blocks near the last close; 0 draws them all', () => {
        const { snap, bars } = scene(); // last close 10.8, ATR 0.9: the bearish block 10.4–11.0 holds the close, the bullish ones are 0.5 and more below it
        const blocksOf = (over: Record<string, InputValue>) => drawSnapshot(snap, bars, inputs(over)).boxes.filter((b) => b.id.startsWith('smcfibo:box:block-'));
        expect(snap.blocks.length).toBeGreaterThan(1);
        expect(blocksOf({ maxDistanceAtr: 0.5 })).toHaveLength(1);
        expect(blocksOf({ maxDistanceAtr: 0 })).toHaveLength(snap.blocks.length);
        expect(blocksOf({ maxDistanceAtr: 10 })).toHaveLength(snap.blocks.length);
        expect(blocksOf({})).toHaveLength(snap.blocks.length); // the default is wide enough here
    });

    it('levels that coincide with 0, 0.5 or 1, or with each other, still draw unique ids', () => {
        const { snap, bars } = scene();
        const out = drawSnapshot(snap, bars, inputs({ lvl1: 0.5, lvl2: 0.5, lvl3: 1 }));
        const all = [...ids(out.lines), ...ids(out.boxes), ...ids(out.labels)];
        expect(new Set(all).size).toBe(all.length);
        expect(out.lines.filter((l) => l.id.startsWith('smcfibo:line:fib-'))).toHaveLength(6);
    });

    it('draws no range without a setup, and nothing without bars', () => {
        const engine = new SmcFiboEngine({ swingLen: 50 });
        const few: OHLCV[] = candles(LONG_ROWS.slice(0, 3));
        few.forEach((b) => engine.update(b));
        const out = drawSnapshot(engine.snapshot(), few, inputs());
        expect(out.lines.some((l) => l.id.includes(':fib-'))).toBe(false);
        expect(drawSnapshot(engine.snapshot(), [], inputs())).toEqual({ lines: [], boxes: [], labels: [] });
    });

    it('5,000 noisy bars: the engine stays fast and the drawing counts stay bounded', () => {
        const bars = walk(5000, 3);
        const engine = new SmcFiboEngine({ swingLen: 5, internalLen: 2, minBreaks: 0, confluence: 'none' });
        const t = performance.now();
        for (const b of bars) engine.update(b);
        expect(performance.now() - t).toBeLessThan(1000);
        const snap = engine.snapshot();
        expect(snap.signals.length).toBeGreaterThan(0);
        const out = drawSnapshot(snap, bars, inputs());
        expect(out.lines.length).toBeLessThanOrEqual(400);
        expect(out.boxes.length).toBeLessThanOrEqual(100);
        expect(out.labels.length).toBeLessThanOrEqual(400);
    });
});
