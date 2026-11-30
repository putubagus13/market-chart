// The Smart Money Concepts catalog entry: what it draws from the core detections, and what each input changes.
import { describe, it, expect } from 'vitest';
import type { OHLCV } from '../src/core/model/ohlcv';
import type { InputValue } from '../src/core/model/inputs';
import { classicSpecs, type ClassicOutput } from '../src/core/native-indicators/classics';
import { currentRange, findBreaks, findFairValueGaps, findOrderBlocks, findPivots, zoneBounds } from '../src/core/native-indicators/classics/smc-core';
import { atr } from '../src/core/native-indicators/classics/math';
import { createTranslator, type MessageLike } from '../src/plugin';

const english = createTranslator({ locale: 'en' });
const en = (m: MessageLike | undefined): string | undefined => (m === undefined ? undefined : english.t(m));

const spec = () => {
    const s = classicSpecs.find((x) => x.type === 'smc');
    if (!s) throw new Error('smc is not in the catalog');
    return s;
};
const defaults = (): Record<string, InputValue> => Object.fromEntries(spec().inputs.map((i) => [i.key, i.defval as InputValue]));
const run = (bars: readonly OHLCV[], overrides: Record<string, InputValue> = {}): ClassicOutput => spec().compute(bars, { ...defaults(), ...overrides });

/** A seeded random walk: open = previous close, small wicks, steps large enough to leave gaps now and then. */
function walk(n: number, seed = 7): OHLCV[] {
    let s = seed >>> 0;
    const rand = () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const out: OHLCV[] = [];
    let close = 1000;
    for (let i = 0; i < n; i++) {
        const open = close;
        close = open + (rand() - 0.5) * 20;
        const high = Math.max(open, close) + rand() * 3;
        const low = Math.min(open, close) - rand() * 3;
        out.push({ time: i * 3_600_000, open, high, low, close, volume: 1 });
    }
    return out;
}

const ALL_ON = { showFVG: true, showZones: true, showSwingOB: true, showSwingLabels: true };
type Keyed = { key: string };
const keysOf = (out: ClassicOutput): string[] => [...(out.lines ?? []), ...(out.boxes ?? []), ...(out.labels ?? [])].map((d: Keyed) => d.key);
const withPrefix = <T extends Keyed>(list: readonly T[] | undefined, prefix: string): T[] => (list ?? []).filter((d) => d.key.startsWith(prefix));

describe('Smart Money Concepts indicator', () => {
    const bars = walk(3000);

    it('is registered as an overlay named Smart Money Concepts / SMC', () => {
        expect(spec().overlay).toBe(true);
        expect(en(spec().title)).toBe('Smart Money Concepts');
        expect(en(spec().shortTitle)).toBe('SMC');
    });

    it('defaults draw structure lines with BOS/CHoCH labels, internal dashed and swing solid', () => {
        const out = run(bars);
        const internal = withPrefix(out.lines, 'smc-int-');
        const swing = withPrefix(out.lines, 'smc-swing-');
        expect(internal.length).toBeGreaterThan(0);
        expect(swing.length).toBeGreaterThan(0);
        expect(new Set(internal.map((l) => l.style))).toEqual(new Set(['dashed']));
        expect(new Set(swing.map((l) => l.style))).toEqual(new Set(['solid']));
        for (const line of [...internal, ...swing]) {
            expect(line.y1).toBe(line.y2); // flat at the broken level
            expect(line.x2).toBeGreaterThan(line.x1);
            const label = out.labels!.find((l) => l.key === line.key);
            expect(label?.text, line.key).toMatch(/^(BOS|CHoCH)$/);
            expect(label!.textColor).toBe(line.color);
            expect(label!.noFill).toBe(true);
        }
    });

    it('the filter shows only BOS or only CHoCH', () => {
        for (const only of ['BOS', 'CHoCH']) {
            const out = run(bars, { internalFilter: only, swingFilter: only });
            const texts = [...withPrefix(out.labels, 'smc-int-'), ...withPrefix(out.labels, 'smc-swing-')].map((l) => l.text);
            expect(texts.length, only).toBeGreaterThan(0);
            expect(new Set(texts)).toEqual(new Set([only]));
        }
    });

    it('order blocks: only unmitigated ones, at most the set count per kind', () => {
        const { breaks } = findBreaks(bars, findPivots(bars, 5));
        const active = findOrderBlocks(bars, breaks, 'wick').filter((b) => b.mitigatedAt === undefined);
        expect(active.length).toBeGreaterThan(2);
        for (const count of [2, 5]) {
            const boxes = withPrefix(run(bars, { internalOBCount: count }).boxes, 'smc-ob-int-');
            expect(boxes.map((b) => [b.left, b.top, b.bottom])).toEqual(active.slice(-count).map((b) => [b.time, b.top, b.bottom]));
            for (const box of boxes) expect(box.extend).toBe('right');
        }
    });

    it('fair value gaps: only unfilled ones, the latest 5 per direction', () => {
        const open = findFairValueGaps(bars, atr(bars, 14).map((a) => a * 0.1)).filter((g) => g.filledAt === undefined);
        const expected = [...open.filter((g) => g.dir === 1).slice(-5), ...open.filter((g) => g.dir === -1).slice(-5)];
        expect(open.length).toBeGreaterThan(expected.length); // the walk leaves more open than are shown
        const boxes = withPrefix(run(bars, { showFVG: true }).boxes, 'smc-fvg-');
        const key = (x: { time?: number; left?: number; top: number; bottom: number }) => `${x.time ?? x.left}:${x.top}:${x.bottom}`;
        expect(boxes.map(key).sort()).toEqual(expected.map(key).sort());
    });

    it('turning a feature off removes its drawings', () => {
        const prefixes: Record<string, string> = {
            showInternal: 'smc-int-',
            showSwing: 'smc-swing-',
            showInternalOB: 'smc-ob-int-',
            showSwingOB: 'smc-ob-swing-',
            showFVG: 'smc-fvg-',
            showEqual: 'smc-eq-',
            showStrongWeak: 'smc-sw-',
            showZones: 'smc-zone-',
            showSwingLabels: 'smc-hl-',
        };
        const on = keysOf(run(bars, ALL_ON));
        for (const [input, prefix] of Object.entries(prefixes)) {
            expect(on.some((k) => k.startsWith(prefix)), `${prefix} with everything on`).toBe(true);
            const off = keysOf(run(bars, { ...ALL_ON, [input]: false }));
            expect(off.some((k) => k.startsWith(prefix)), `${prefix} with ${input} off`).toBe(false);
        }
    });

    it('zones are three boxes at 75–100, 48–52 and 0–25% of the swing range', () => {
        const out = run(bars, { showZones: true });
        const range = currentRange(bars, findPivots(bars, 50))!;
        const z = zoneBounds(range);
        const box = (name: string) => out.boxes!.find((b) => b.key === `smc-zone-${name}`)!;
        expect([box('premium').bottom, box('premium').top]).toEqual(z.premium);
        expect([box('equilibrium').bottom, box('equilibrium').top]).toEqual(z.equilibrium);
        expect([box('discount').bottom, box('discount').top]).toEqual(z.discount);
        for (const name of ['premium', 'equilibrium', 'discount']) {
            expect(box(name).left).toBe(range.fromTime);
            expect(box(name).right).toBe(bars[bars.length - 1]!.time);
        }
        expect(withPrefix(out.labels, 'smc-zone-').map((l) => l.text).sort()).toEqual(['Discount', 'Equilibrium', 'Premium']);
        // Labels at the last bar read leftward, inside the chart, not into the price scale.
        for (const l of [...withPrefix(out.labels, 'smc-zone-'), ...withPrefix(out.labels, 'smc-sw-')]) expect(l.style, l.key).toBe('label_right');
    });

    it('too few bars: no drawings, no throw, no NaN anywhere in the output', () => {
        for (let n = 0; n <= 6; n++) expect(keysOf(run(walk(n))), `${n} bars`).toEqual([]);
        for (let n = 0; n <= 120; n += 3) {
            const out = run(walk(n), ALL_ON);
            for (const d of [...(out.lines ?? []), ...(out.boxes ?? []), ...(out.labels ?? [])]) {
                for (const [field, v] of Object.entries(d)) if (typeof v === 'number') expect(Number.isFinite(v), `${n} bars, ${d.key}.${field}`).toBe(true);
            }
        }
    });

    it('a break on the forming bar shows, and is gone when the next compute no longer has it', () => {
        const { breaks } = findBreaks(bars, findPivots(bars, 5));
        const last = breaks[breaks.length - 1]!;
        const upTo = bars.slice(0, last.index + 1);
        const t = upTo[upTo.length - 1]!.time;
        expect(withPrefix(run(upTo).lines, 'smc-int-').filter((l) => l.x2 === t)).toHaveLength(1);
        const prev = upTo[upTo.length - 2]!.close;
        const quiet = [...upTo.slice(0, -1), { time: t, open: prev, high: prev, low: prev, close: prev, volume: 1 }];
        const out = run(quiet);
        expect(withPrefix(out.lines, 'smc-int-').filter((l) => l.x2 === t)).toHaveLength(0);
        expect(withPrefix(out.labels, 'smc-int-')).toHaveLength(withPrefix(out.lines, 'smc-int-').length);
    });

    it('5,000 bars with everything on computes in under 100 ms and draws at most 100 breaks per kind', () => {
        const big = walk(5000, 11);
        run(big, ALL_ON); // warm the JIT
        const start = performance.now();
        const out = run(big, ALL_ON);
        expect(performance.now() - start).toBeLessThan(100);
        expect(withPrefix(out.lines, 'smc-int-').length).toBeLessThanOrEqual(100);
        expect(withPrefix(out.lines, 'smc-swing-').length).toBeLessThanOrEqual(100);
        expect(withPrefix(out.lines, 'smc-int-').length).toBe(100); // the walk has more than that: the cap is what holds it
    });
});
