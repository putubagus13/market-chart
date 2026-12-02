// The SMC Fibo OTE native indicator: how it feeds the engine (closed bars only, one at a time), what it draws,
// how settings and alerts reach it.
import { describe, it, expect } from 'vitest';
import type { OHLCV } from '../src/core/model/ohlcv';
import type { InputValue } from '../src/core/model/inputs';
import { nativeIndicatorTypes, type NativeIndicatorContext, type NativeIndicatorOutput } from '../src/core/native-indicators/NativeIndicator';
import { smcFiboDescriptor, registerSmcFibo } from '../src/core/native-indicators/smc-fibo';
import { createTranslator, type MessageLike } from '../src/plugin';
import { LONG_ROWS, candles, walk } from './smc-fibo-fixtures';

const english = createTranslator({ locale: 'en' });
const en = (m: MessageLike | undefined): string | undefined => (m === undefined ? undefined : english.t(m));

const defaults = (): Record<string, InputValue> => smcFiboDescriptor.defaultInputs();
/** Small lengths and no conditions, so a random walk forms setups and signals. */
const BUSY = { swingLen: 5, internalLen: 2, minBreaks: 0, confluence: 'None' } as const;
/** The hand-built scenario's settings (the ATR length is fixed at 14: the machine starts on bar 13 and it plays out the same). */
const SCENARIO = { swingLen: 2, internalLen: 1, toleranceAtr: 0, minBreaks: 1, maxBars: 10, slBufferAtr: 0 } as const;

interface Harness {
    bars: OHLCV[];
    outputs: NativeIndicatorOutput[];
    alerts: Array<{ message: string; title?: string; time: number }>;
    statuses: string[];
    last(): NativeIndicatorOutput;
    instance: ReturnType<typeof smcFiboDescriptor.create>;
    ctx: NativeIndicatorContext;
}

function harness(bars: OHLCV[], opts: { live?: boolean } = {}): Harness {
    const h = {
        bars,
        outputs: [] as NativeIndicatorOutput[],
        alerts: [] as Harness['alerts'],
        statuses: [] as string[],
        last: () => h.outputs[h.outputs.length - 1]!,
        instance: smcFiboDescriptor.create(),
    } as Harness;
    h.ctx = {
        id: 'smcfibo-test',
        symbol: 'BTCUSDT',
        timeframe: '60',
        live: opts.live ?? false,
        bars: () => h.bars,
        data: undefined as never,
        emit: (out) => h.outputs.push(out),
        pushData: () => {},
        setStatus: (s) => h.statuses.push(s),
        alert: (a) => h.alerts.push(a),
    };
    return h;
}
const start = (h: Harness, inputs: Record<string, InputValue> = {}): void => h.instance.start(h.ctx, { ...defaults(), ...inputs });
/** Every drawing of one output without anything run-specific, for comparing two outputs. */
const drawn = (out: NativeIndicatorOutput) => ({ lines: out.lines ?? [], boxes: out.boxes ?? [], labels: out.labels ?? [] });
const signalLabels = (out: NativeIndicatorOutput) => (out.labels ?? []).filter((l) => l.text === 'BUY' || l.text === 'SELL');

describe('SMC Fibo OTE: registration', () => {
    it('is an overlay named SMC Fibo OTE / SMC Fibo, flagged beta, computed over the whole history', () => {
        expect(smcFiboDescriptor.type).toBe('smcfibo');
        expect(en(smcFiboDescriptor.title)).toBe('SMC Fibo OTE');
        expect(en(smcFiboDescriptor.shortTitle)).toBe('SMC Fibo');
        expect(smcFiboDescriptor).toMatchObject({ overlay: true, paneHint: 'price', beta: true, waitsForHistory: true });
    });

    it('defaults mirror the spec', () => {
        expect(defaults()).toMatchObject({
            swingLen: 50, internalLen: 5, lvl1: 0.618, lvl2: 0.705, lvl3: 0.786, entryLevel: 'Level 1', touchMode: 'Wick', confluence: 'OB or S/R',
            toleranceAtr: 0.25, minBreaks: 2, maxBars: 30, slBufferAtr: 0.1, tp2Extension: 0.27,
            showFib: true, showOB: true, showStruct: true, showRisk: true, showSkip: true, alerts: true, maxDistanceAtr: 10,
            bullColor: '#089981', bearColor: '#F23645', fibColor: '#787B86',
        });
    });

    it('every input has a title, and the schema keys match the defaults', () => {
        const schema = smcFiboDescriptor.inputsSchema();
        expect(schema.map((i) => i.key).sort()).toEqual(Object.keys(defaults()).sort());
        for (const i of schema) expect(i.title, i.key).toBeTruthy();
    });

    it('is in the catalog once registered', () => {
        registerSmcFibo();
        expect(nativeIndicatorTypes()).toContain('smcfibo');
    });
});

describe('SMC Fibo OTE: bars in', () => {
    it('a tick on the forming bar changes nothing; a new bar feeds the one that just closed', () => {
        const h = harness(walk(600));
        start(h, BUSY);
        const emits = h.outputs.length;
        const f = h.bars[h.bars.length - 1]!;
        h.bars = [...h.bars.slice(0, -1), { ...f, high: f.high * 1.2, low: f.low * 0.8 }]; // the forming bar moves wildly
        h.instance.onBars();
        expect(h.outputs.length).toBe(emits);
        h.bars = [...h.bars, { ...f, time: f.time + 3_600_000 }]; // a new bar opens: the previous one is closed
        h.instance.onBars();
        expect(h.outputs.length).toBe(emits + 1);
        const fresh = harness(h.bars);
        start(fresh, BUSY);
        expect(drawn(h.last())).toEqual(drawn(fresh.last()));
    });

    it('bar by bar ends where one run over the same bars does', () => {
        const all = walk(900, 11);
        const stepped = harness(all.slice(0, 300));
        start(stepped, BUSY);
        for (let n = 301; n <= all.length; n++) {
            stepped.bars = all.slice(0, n);
            stepped.instance.onBars();
        }
        const once = harness(all);
        start(once, BUSY);
        expect(drawn(stepped.last())).toEqual(drawn(once.last()));
        expect(signalLabels(once.last()).length).toBeGreaterThan(0);
    });

    it('history landing in front, or the bars being re-derived, starts the engine over', () => {
        const all = walk(800, 5);
        const h = harness(all.slice(200));
        start(h, BUSY);
        h.bars = all; // older history lands
        h.instance.onBars();
        const fresh = harness(all);
        start(fresh, BUSY);
        expect(drawn(h.last())).toEqual(drawn(fresh.last()));
        const derived = all.map((b) => ({ ...b, close: b.close * 1.01, high: b.high * 1.01 })); // a price style re-derives every bar
        h.bars = derived;
        h.instance.onBars();
        const fresh2 = harness(derived);
        start(fresh2, BUSY);
        expect(drawn(h.last())).toEqual(drawn(fresh2.last()));
    });

    it('a stop and a start over another market leaves nothing of the old one', () => {
        const h = harness(walk(700, 1));
        start(h, BUSY);
        h.instance.stop();
        const h2 = harness(walk(500, 2));
        h2.instance = h.instance; // the same instance, restarted
        start(h2, BUSY);
        const fresh = harness(h2.bars);
        start(fresh, BUSY);
        expect(drawn(h2.last())).toEqual(drawn(fresh.last()));
    });

    it('fewer bars than the swing length, or none, emits an empty overlay without throwing', () => {
        for (const n of [0, 1, 3]) {
            const h = harness(walk(n));
            start(h);
            expect(drawn(h.last())).toEqual({ lines: [], boxes: [], labels: [] });
        }
    });
});

describe('SMC Fibo OTE: settings', () => {
    it('a logic setting starts the engine over; a display setting only restyles', () => {
        const bars = walk(900, 11);
        const h = harness(bars);
        start(h, BUSY);
        const before = drawn(h.last());
        const emits = h.outputs.length;
        h.instance.setInputs({ ...defaults(), ...BUSY, minBreaks: 3 });
        expect(h.outputs.length).toBe(emits + 1);
        const strict = harness(bars);
        start(strict, { ...BUSY, minBreaks: 3 });
        expect(drawn(h.last())).toEqual(drawn(strict.last()));
        expect(drawn(h.last())).not.toEqual(before);

        h.instance.setInputs({ ...defaults(), ...BUSY, minBreaks: 3, bullColor: '#112233' });
        expect(h.outputs.length).toBe(emits + 2);
        const recoloured = harness(bars);
        start(recoloured, { ...BUSY, minBreaks: 3, bullColor: '#112233' });
        expect(drawn(h.last())).toEqual(drawn(recoloured.last()));
    });

    it('suspend stops it, resume starts it over, stop drops everything', () => {
        const bars = walk(600, 3);
        const h = harness(bars);
        start(h, BUSY);
        const emits = h.outputs.length;
        h.instance.suspend();
        h.bars = [...bars, { ...bars[bars.length - 1]!, time: bars[bars.length - 1]!.time + 3_600_000 }];
        h.instance.onBars();
        h.instance.setInputs({ ...defaults(), ...BUSY, minBreaks: 3 });
        expect(h.outputs.length).toBe(emits); // nothing while suspended
        h.instance.resume();
        expect(h.outputs.length).toBe(emits + 1);
        h.instance.stop();
        h.instance.onBars();
        expect(h.outputs.length).toBe(emits + 1);
    });
});

describe('SMC Fibo OTE: alerts', () => {
    /** The scenario's 18 bars and one forming bar, fed so that bar 17 closes while live. */
    const play = (h: Harness, inputs: Record<string, InputValue> = {}): void => {
        const all = candles([...LONG_ROWS, [10.9, 10.1, 10.8]]);
        h.bars = all.slice(0, 6);
        start(h, { ...SCENARIO, ...inputs });
        for (let n = 7; n <= all.length; n++) {
            h.bars = all.slice(0, n);
            h.instance.onBars();
        }
    };

    it('a BUY raises one alert, on live data', () => {
        const h = harness([], { live: true });
        play(h);
        expect(h.alerts).toHaveLength(1);
        expect(h.alerts[0]).toMatchObject({ title: 'SMC Fibo OTE' });
        expect(h.alerts[0]!.message).toMatch(/^BUY · SL 9\.9 · TP1 11\.8 · TP2 12\.556$/);
        expect(signalLabels(h.last())).toHaveLength(1);
    });

    it('raises none on replay data, with alerts switched off, or from a history run', () => {
        const replay = harness([], { live: false });
        play(replay);
        expect(replay.alerts).toEqual([]);
        expect(signalLabels(replay.last())).toHaveLength(1); // still drawn
        const muted = harness([], { live: true });
        play(muted, { alerts: false });
        expect(muted.alerts).toEqual([]);
        const history = harness(candles([...LONG_ROWS, [10.9, 10.1, 10.8]]), { live: true });
        start(history, SCENARIO);
        expect(history.alerts).toEqual([]);
        expect(signalLabels(history.last())).toHaveLength(1);
    });
});
