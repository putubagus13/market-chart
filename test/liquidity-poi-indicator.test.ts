// The Liquidity POI Score native indicator: how it feeds the engine (closed bars only, incrementally), what it draws
// from the engine's snapshot, how settings, the higher timeframe and alerts reach it.
import { describe, it, expect } from 'vitest';
import type { OHLCV } from '../src/core/model/ohlcv';
import type { InputValue } from '../src/core/model/inputs';
import type { BarRange } from '../src/core/ports/MarketDataFeed';
import type { NativeIndicatorContext, NativeIndicatorOutput } from '../src/core/native-indicators/NativeIndicator';
import { LiquidityPOIEngine, type Candle } from '../src/core/native-indicators/liquidity-poi/engine';
import { lpoiDescriptor, toCandles, engineConfig, poiLabelText, poiTooltip } from '../src/core/native-indicators/liquidity-poi';
import { createTranslator, type MessageLike } from '../src/plugin';

const english = createTranslator({ locale: 'en' });
const en = (m: MessageLike | undefined): string | undefined => (m === undefined ? undefined : english.t(m));

const H = 3_600_000;
const T0 = Date.UTC(2026, 0, 5, 0);

/** Deterministic random walk, hourly. */
function walk(n: number, seed = 7): OHLCV[] {
    let s = seed;
    const rnd = () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;
    const out: OHLCV[] = [];
    let px = 30000;
    for (let i = 0; i < n; i++) {
        const open = px;
        const close = open * (1 + (rnd() - 0.5) * 0.02);
        out.push({ time: T0 + i * H, open, high: Math.max(open, close) * (1 + rnd() * 0.006), low: Math.min(open, close) * (1 - rnd() * 0.006), close, volume: 1 });
        px = close;
    }
    return out;
}

/** The engine's hand-built scenario: equal lows → sweep → displacement + FVG → BOS → tap → invalidation. */
const SCENARIO: OHLCV[] = ([
    [110, 111, 109, 110], [110, 110.5, 107, 107.5], [107.5, 108, 105, 105.5], [105.5, 106, 103, 103.5], [103.5, 104, 100, 101],
    [101, 103, 100.8, 102.5], [102.5, 104, 102, 103.5], [103.5, 105, 103, 104.5], [104.5, 104.8, 102, 102.5], [102.5, 103, 100.05, 100.6],
    [100.6, 102.5, 100.4, 102], [102, 103.5, 101.8, 103], [103, 104, 102.5, 103.5], [103.5, 104, 101.5, 102], [102, 102.3, 98.5, 100.4],
    [100.4, 104.5, 100.3, 104.3], [104.3, 107.5, 104.2, 107.2], [107.2, 108, 106.5, 107.5], [107.5, 107.8, 105, 105.5], [105.5, 106, 103, 103.5],
    [103.5, 103.8, 101.5, 102], [102, 105, 101.8, 104.8], [104.8, 106, 104, 105.5], [105.5, 106.5, 105, 106], [106, 106.2, 104.5, 105],
    [105, 105.5, 103, 103.2], [103.2, 103.5, 97, 97.5],
] as Array<[number, number, number, number]>).map(([open, high, low, close], i) => ({ time: T0 + i * H, open, high, low, close, volume: 1 }));
const SCENARIO_INPUTS = { swingLen: 10, internalLen: 3, usePeriodLevels: false, useKillzones: false, useHtf: false };

const defaults = (): Record<string, InputValue> => lpoiDescriptor.defaultInputs();

interface Harness {
    bars: OHLCV[];
    outputs: NativeIndicatorOutput[];
    alerts: Array<{ message: string; title?: string; time: number }>;
    fetches: Array<{ symbol: string; timeframe: string; range: BarRange }>;
    statuses: string[];
    last(): NativeIndicatorOutput;
    instance: ReturnType<typeof lpoiDescriptor.create>;
}

function harness(bars: OHLCV[], opts: { live?: boolean; timeframe?: string; fetch?: (tf: string, range: BarRange) => Promise<OHLCV[]> } = {}): Harness {
    const h: Harness = {
        bars,
        outputs: [],
        alerts: [],
        fetches: [],
        statuses: [],
        last: () => h.outputs[h.outputs.length - 1]!,
        instance: lpoiDescriptor.create(),
    };
    const ctx: NativeIndicatorContext = {
        id: 'lpoi-test',
        symbol: 'BTCUSDT',
        timeframe: opts.timeframe ?? '60',
        live: opts.live ?? false,
        bars: () => h.bars,
        data: undefined as never,
        fetchSeries: (symbol, timeframe, range) => {
            h.fetches.push({ symbol, timeframe, range });
            return opts.fetch ? opts.fetch(timeframe, range) : Promise.resolve([]);
        },
        subscribeSeries: () => () => {},
        emit: (out) => h.outputs.push(out),
        pushData: () => {},
        setStatus: (s) => h.statuses.push(s),
        alert: (a) => h.alerts.push(a),
    };
    (h as Harness & { ctx: NativeIndicatorContext }).ctx = ctx;
    return h;
}
const start = async (h: Harness, inputs: Record<string, InputValue> = {}): Promise<void> => {
    h.instance.start((h as Harness & { ctx: NativeIndicatorContext }).ctx, { ...defaults(), ...inputs });
    await flush();
};
const flush = async (): Promise<void> => {
    for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
};
/** Every drawing of one output, without its runtime id, for comparing two outputs. */
const drawn = (out: NativeIndicatorOutput) => ({
    lines: out.lines ?? [],
    boxes: out.boxes ?? [],
    labels: out.labels ?? [],
});

describe('Liquidity POI Score: registration', () => {
    it('is an overlay named Liquidity POI Score / LPOI, flagged beta, computed over the whole history', () => {
        expect(lpoiDescriptor.type).toBe('lpoi');
        expect(en(lpoiDescriptor.title)).toBe('Liquidity POI Score');
        expect(en(lpoiDescriptor.shortTitle)).toBe('LPOI');
        expect(lpoiDescriptor.overlay).toBe(true);
        expect(lpoiDescriptor.paneHint).toBe('price');
        expect(lpoiDescriptor.beta).toBe(true);
        expect(lpoiDescriptor.waitsForHistory).toBe(true);
    });

    it('defaults mirror the engine defaults', () => {
        const d = defaults();
        expect(d).toMatchObject({
            swingLen: 50, internalLen: 5, atrLen: 14,
            eqTolAtr: 0.1, minSweepPenAtr: 0.1, sweepRetestBars: 3, usePeriodLevels: true, showLevels: true, minLevelRank: 'Minor',
            dispRangeAtr: 1.5, dispBodyRatio: 0.6, bosWindowBars: 15, minFvgAtr: 0.2, maxZoneAge: 500, scoreThreshold: 60, obUseBody: false,
            useHtf: true, htfTimeframe: '240', useKillzones: true,
            bullColor: '#22c55e', bearColor: '#ef4444', bslColor: '#FFD33F', sslColor: '#38bdf8', showMitigated: true, maxDistanceAtr: 10,
        });
        const cfg = engineConfig(d);
        expect(cfg).toMatchObject({ swingLen: 50, internalLen: 5, atrLen: 14, scoreThreshold: 60, killzonesUtc: [[7, 10], [12, 15]] });
        expect(engineConfig({ ...d, useKillzones: false }).killzonesUtc).toEqual([]);
    });

    it('every input has a title, and the schema keys match the defaults', () => {
        const schema = lpoiDescriptor.inputsSchema();
        expect(schema.map((i) => i.key).sort()).toEqual(Object.keys(defaults()).sort());
        for (const i of schema) expect(i.title, i.key).toBeTruthy();
    });
});

describe('Liquidity POI Score: candles in', () => {
    it('converts chart bars to engine candles, leaving out the forming last bar', () => {
        const bars = walk(4);
        const candles = toCandles(bars);
        expect(candles).toHaveLength(3);
        expect(candles[0]).toEqual({ time: bars[0]!.time, open: bars[0]!.open, high: bars[0]!.high, low: bars[0]!.low, close: bars[0]!.close, volume: 1 });
        expect(toCandles([])).toEqual([]);
        expect(toCandles(bars.slice(0, 1))).toEqual([]);
    });

    it('a tick on the forming bar changes nothing; a new bar feeds the one that just closed', async () => {
        const h = harness(walk(600));
        await start(h, { useHtf: false });
        const emits = h.outputs.length;
        // the forming bar moves wildly: no engine input, no emit
        const f = h.bars[h.bars.length - 1]!;
        h.bars = [...h.bars.slice(0, -1), { ...f, high: f.high * 1.2, low: f.low * 0.8 }];
        h.instance.onBars();
        expect(h.outputs.length).toBe(emits);
        // a new bar opens: the previous one is closed now
        h.bars = [...h.bars, { ...f, time: f.time + H }];
        h.instance.onBars();
        expect(h.outputs.length).toBe(emits + 1);
        // same drawings as a fresh start over the same bars
        const fresh = harness(h.bars);
        await start(fresh, { useHtf: false });
        expect(drawn(h.last())).toEqual(drawn(fresh.last()));
    });

    it('bar by bar (replay) ends where one run over the same bars does', async () => {
        const all = walk(900, 11);
        const stepped = harness(all.slice(0, 300));
        await start(stepped, { useHtf: false, scoreThreshold: 0 });
        for (let n = 301; n <= all.length; n++) {
            stepped.bars = all.slice(0, n);
            stepped.instance.onBars();
        }
        const once = harness(all);
        await start(once, { useHtf: false, scoreThreshold: 0 });
        expect(drawn(stepped.last())).toEqual(drawn(once.last()));
        expect((stepped.last().boxes ?? []).length).toBeGreaterThan(0);
    });

    it('history landing in front, or the bars being re-derived, starts the engine over', async () => {
        const all = walk(800, 5);
        const h = harness(all.slice(200));
        await start(h, { useHtf: false, scoreThreshold: 0 });
        h.bars = all; // older history lands
        h.instance.onBars();
        const fresh = harness(all);
        await start(fresh, { useHtf: false, scoreThreshold: 0 });
        expect(drawn(h.last())).toEqual(drawn(fresh.last()));
        // a price style re-derives every closed bar
        const derived = all.map((b) => ({ ...b, close: b.close * 1.01, high: b.high * 1.01 }));
        h.bars = derived;
        h.instance.onBars();
        const fresh2 = harness(derived);
        await start(fresh2, { useHtf: false, scoreThreshold: 0 });
        expect(drawn(h.last())).toEqual(drawn(fresh2.last()));
    });

    it('a stop and a start over another market leaves nothing of the old one', async () => {
        const h = harness(walk(700, 1));
        await start(h, { useHtf: false, scoreThreshold: 0 });
        h.instance.stop();
        const other = walk(500, 2);
        const h2 = harness(other);
        h2.instance = h.instance; // the same instance, restarted
        await start(h2, { useHtf: false, scoreThreshold: 0 });
        const fresh = harness(other);
        await start(fresh, { useHtf: false, scoreThreshold: 0 });
        expect(drawn(h2.last())).toEqual(drawn(fresh.last()));
    });

    it('5,000 bars run in under 200 ms', async () => {
        const bars = walk(5000, 3);
        const warm = harness(bars);
        await start(warm, { useHtf: false });
        const h = harness(bars);
        const t = performance.now();
        h.instance.start((h as Harness & { ctx: NativeIndicatorContext }).ctx, { ...defaults(), useHtf: false });
        expect(performance.now() - t).toBeLessThan(200);
        expect(h.outputs.length).toBeGreaterThan(0);
    });
});

describe('Liquidity POI Score: drawing', () => {
    const bars = walk(3000, 7);
    const snapshotOf = (inputs: Record<string, InputValue>) => {
        const eng = new LiquidityPOIEngine(engineConfig({ ...defaults(), ...inputs }));
        eng.run(toCandles(bars));
        return eng.snapshot();
    };

    it('a box per shown POI, from its order-block bar to the last bar, colored by direction and tier', async () => {
        const h = harness(bars);
        await start(h, { useHtf: false, scoreThreshold: 0, maxDistanceAtr: 0 });
        const snap = snapshotOf({ useHtf: false, scoreThreshold: 0 });
        const shown = snap.pois.filter((p) => p.visible);
        expect(shown.length).toBeGreaterThan(3);
        const boxes = (h.last().boxes ?? []).filter((b) => b.id.includes('lpoi-poi-'));
        expect(boxes).toHaveLength(shown.length);
        const lastTime = bars[bars.length - 1]!.time;
        for (const p of shown) {
            const b = boxes.find((x) => x.left === bars[p.obBar]!.time && x.top === p.top && x.bottom === p.bottom);
            expect(b, `POI ${p.id}`).toBeDefined();
            expect(b!.right).toBe(lastTime);
            const ink = p.dir === 1 ? '#22c55e' : '#ef4444';
            expect(b!.borderColor!.slice(0, 7).toLowerCase()).toBe(ink);
            expect(b!.bgColor!.slice(0, 7).toLowerCase()).toBe(ink);
            // tier A fills thicker (transparency 70) than the others (85)
            expect(b!.bgColor!.slice(7).toLowerCase()).toBe(p.tier === 'A' ? '4d' : '26');
            expect(b!.borderStyle).toBe(p.state === 'mitigated' ? 'dashed' : 'solid');
        }
        // each box has its label at the zone's right edge
        const labels = (h.last().labels ?? []).filter((l) => l.id.includes('lpoi-poi-'));
        expect(labels).toHaveLength(shown.length);
        for (const l of labels) {
            expect(l.x).toBe(lastTime);
            expect(l.tooltip).toMatch(/^Score \d+ · Tier [ABC]\n(Bullish|Bearish) OB/);
        }
    });

    it('label and tooltip text', () => {
        const snap = snapshotOf({ useHtf: false, scoreThreshold: 0 });
        const p = snap.pois.find((x) => x.visible)!;
        const fvg = p.hasFvg ? '+FVG' : '';
        const sweep = p.sweptRank ? (p.dir === 1 ? ' · SSL sweep' : ' · BSL sweep') : '';
        expect(poiLabelText(p)).toBe(`${p.tier} ${p.score} · OB${fvg}${sweep}`);
        const b = p.breakdown;
        const tip = poiTooltip(p);
        const state = p.state.charAt(0).toUpperCase() + p.state.slice(1);
        expect(tip.split('\n')).toEqual([
            `Score ${p.score} · Tier ${p.tier}`,
            `${p.dir === 1 ? 'Bullish' : 'Bearish'} OB${p.hasFvg ? ' + FVG' : ''} · ${p.breakLayer} ${p.breakType}`,
            '',
            `Liquidity sweep\t${b.sweep}/20`,
            `Displacement\t${b.displacement}/15`,
            `Structure\t${b.structure}/15`,
            `Fair value gap\t${b.fvg}/10`,
            `Premium/discount\t${b.premiumDiscount}/10`,
            `HTF bias\t${b.htf}/10`,
            `Freshness\t${b.freshness}/5`,
            `Inducement\t${b.inducement}/5`,
            `Room to target\t${b.room}/5`,
            `Killzone\t${b.session}/5`,
            '',
            `${state} · ${p.rr !== undefined ? `${p.rr.toFixed(1)}R to target` : 'no target'}`,
        ]);
        expect(poiLabelText({ ...p, tier: 'A', score: 84, hasFvg: true, sweptRank: 3, dir: 1 })).toBe('A 84 · OB+FVG · SSL sweep');
        expect(poiLabelText({ ...p, tier: 'B', score: 61, hasFvg: false, sweptRank: 0, dir: -1 })).toBe('B 61 · OB');
    });

    it('the threshold and Keep Mitigated decide which POIs show', async () => {
        const h = harness(bars);
        await start(h, { useHtf: false, scoreThreshold: 0, showMitigated: false, maxDistanceAtr: 0 });
        const snap = snapshotOf({ useHtf: false, scoreThreshold: 0 });
        const expected = snap.pois.filter((p) => p.visible && p.state !== 'mitigated');
        expect(snap.pois.some((p) => p.visible && p.state === 'mitigated')).toBe(true);
        expect((h.last().boxes ?? []).filter((b) => b.id.includes('lpoi-poi-'))).toHaveLength(expected.length);
        const strict = harness(bars);
        await start(strict, { useHtf: false, scoreThreshold: 100 });
        expect((strict.last().boxes ?? []).filter((b) => b.id.includes('lpoi-poi-'))).toHaveLength(0);
    });

    it('liquidity lines: active solid to the last bar, swept dashed and broken dotted gray up to where they resolved', async () => {
        const h = harness(bars);
        await start(h, { useHtf: false, maxDistanceAtr: 0 });
        const snap = snapshotOf({ useHtf: false });
        const lines = (h.last().lines ?? []).filter((l) => l.id.includes('lpoi-lvl-'));
        const drawnLevels = snap.levels.filter((l) => l.state !== 'expired');
        expect(lines).toHaveLength(drawnLevels.length);
        const lastTime = bars[bars.length - 1]!.time;
        const states = new Set<string>();
        for (const l of drawnLevels) {
            const line = lines.find((x) => x.id === `lpoi:line:lpoi-lvl-${l.id}#0`)!;
            expect(line, `level ${l.id}`).toBeDefined();
            states.add(l.state);
            expect(line.x1).toBe(bars[l.originBar]!.time);
            expect(line.y1).toBe(l.price);
            expect(line.y2).toBe(l.price);
            expect(line.width).toBe(l.rank === 3 ? 2 : 1);
            if (l.state === 'swept') {
                expect(line.style).toBe('dashed');
                expect(line.x2).toBe(bars[l.resolvedBar!]!.time);
            } else if (l.state === 'broken') {
                expect(line.style).toBe('dotted');
                expect(line.x2).toBe(bars[l.resolvedBar!]!.time);
                expect(line.color!.slice(0, 7).toLowerCase()).toBe('#808080');
            } else {
                expect(line.style).toBe('solid');
                expect(line.x2).toBe(lastTime);
                expect(line.color!.slice(0, 7).toLowerCase()).toBe(l.side === 1 ? '#ffd33f' : '#38bdf8');
            }
        }
        expect([...states].sort()).toEqual(expect.arrayContaining(['active', 'broken', 'swept']));
    });

    it('the minimum rank and Show Liquidity Lines filter the lines', async () => {
        const snap = snapshotOf({ useHtf: false });
        const major = harness(bars);
        await start(major, { useHtf: false, minLevelRank: 'Major', maxDistanceAtr: 0 });
        expect((major.last().lines ?? []).filter((l) => l.id.includes('lpoi-lvl-'))).toHaveLength(snap.levels.filter((l) => l.state !== 'expired' && l.rank === 3).length);
        const off = harness(bars);
        await start(off, { useHtf: false, showLevels: false });
        expect((off.last().lines ?? []).filter((l) => l.id.includes('lpoi-lvl-'))).toHaveLength(0);
    });

    it('untaken levels and POIs far from price are left out, so they do not squeeze the chart', async () => {
        const snap = snapshotOf({ useHtf: false, scoreThreshold: 0 });
        const close = bars[snap.bar]!.close;
        const k = 3;
        const near = (lo: number, hi: number) => (close >= lo && close <= hi ? 0 : Math.min(Math.abs(close - lo), Math.abs(close - hi))) <= k * snap.atr;
        const h = harness(bars);
        await start(h, { useHtf: false, scoreThreshold: 0, maxDistanceAtr: k });
        const pois = snap.pois.filter((p) => p.visible);
        const nearPois = pois.filter((p) => near(p.bottom, p.top));
        expect(nearPois.length).toBeLessThan(pois.length);
        expect((h.last().boxes ?? []).filter((b) => b.id.includes('lpoi-poi-'))).toHaveLength(nearPois.length);
        const untaken = (s: string) => s === 'active' || s === 'pending_break';
        const levels = snap.levels.filter((l) => l.state !== 'expired');
        const expected = levels.filter((l) => !untaken(l.state) || near(l.price, l.price));
        expect(expected.length).toBeLessThan(levels.length);
        expect((h.last().lines ?? []).filter((l) => l.id.includes('lpoi-lvl-'))).toHaveLength(expected.length);
    });

    it('drawing ids are unique', async () => {
        const h = harness(bars);
        await start(h, { useHtf: false, scoreThreshold: 0, showEquilibrium: true });
        const ids = [...(h.last().lines ?? []), ...(h.last().boxes ?? []), ...(h.last().labels ?? [])].map((d) => d.id);
        expect(new Set(ids).size).toBe(ids.length);
    });

    it('a style-only change redraws from the same engine state', async () => {
        const h = harness(bars);
        await start(h, { useHtf: false, scoreThreshold: 0, maxDistanceAtr: 0 });
        const before = h.last();
        h.instance.setInputs({ ...defaults(), useHtf: false, scoreThreshold: 0, maxDistanceAtr: 0, bullColor: '#0000ff', bearColor: '#ff00ff' });
        const after = h.last();
        expect(h.outputs.length).toBeGreaterThan(1);
        const ink = (out: NativeIndicatorOutput) => (out.boxes ?? []).map((b) => [b.left, b.top, b.borderColor!.slice(0, 7).toLowerCase()]);
        const recolor: Record<string, string> = { '#22c55e': '#0000ff', '#ef4444': '#ff00ff' };
        expect(ink(before).length).toBeGreaterThan(0);
        expect(ink(after)).toEqual(ink(before).map(([l, t, c]) => [l, t, recolor[c as string]]));
    });
});

describe('Liquidity POI Score: higher timeframe', () => {
    /** 4h candles aggregated from hourly bars. */
    const aggregate = (bars: OHLCV[]): OHLCV[] => {
        const out: OHLCV[] = [];
        for (let i = 0; i + 3 < bars.length; i += 4) {
            const g = bars.slice(i, i + 4);
            out.push({ time: g[0]!.time, open: g[0]!.open, high: Math.max(...g.map((x) => x.high)), low: Math.min(...g.map((x) => x.low)), close: g[3]!.close, volume: 4 });
        }
        return out;
    };

    it('fetches the higher timeframe and scores HTF alignment against it (10 or 0, never the 5 fallback)', async () => {
        const bars = walk(2000, 3);
        const h = harness(bars, { fetch: () => Promise.resolve(aggregate(bars)) });
        await start(h, { scoreThreshold: 0 });
        expect(h.fetches.map((f) => [f.symbol, f.timeframe])).toEqual([['BTCUSDT', '240']]);
        expect(h.fetches[0]!.range.from!).toBeLessThan(bars[0]!.time);
        const tips = (h.last().labels ?? []).map((l) => l.tooltip ?? '').filter(Boolean);
        expect(tips.length).toBeGreaterThan(0);
        for (const t of tips) expect(t).toMatch(/\nHTF bias\t(10|0)\/10\n/);
    });

    it('a higher timeframe at or below the chart one, a failed or an empty fetch, run without it', async () => {
        const bars = walk(1500, 4);
        const plain = harness(bars);
        await start(plain, { useHtf: false, scoreThreshold: 0 });
        const cases: Array<[string, Record<string, InputValue>, (() => Promise<OHLCV[]>) | undefined]> = [
            ['same timeframe', { htfTimeframe: '60' }, undefined],
            ['lower timeframe', { htfTimeframe: '15' }, undefined],
            ['chart timeframe', { htfTimeframe: '' }, undefined],
            ['failed fetch', {}, () => Promise.reject(new Error('down'))],
            ['empty fetch', {}, () => Promise.resolve([])],
        ];
        for (const [name, inputs, fetch] of cases) {
            const h = harness(bars, fetch ? { fetch } : {});
            await start(h, { scoreThreshold: 0, ...inputs });
            if (!fetch) expect(h.fetches, name).toHaveLength(0);
            expect(drawn(h.last()), name).toEqual(drawn(plain.last()));
        }
    });

    it('shows a loading status while the higher timeframe loads', async () => {
        const bars = walk(600, 4);
        let release: (v: OHLCV[]) => void = () => {};
        const h = harness(bars, { fetch: () => new Promise<OHLCV[]>((r) => (release = r)) });
        await start(h);
        expect(h.statuses).toContain('loading');
        release(aggregate(bars));
        await flush();
        expect(h.statuses[h.statuses.length - 1]).toBe('idle');
    });
});

describe('Liquidity POI Score: alerts', () => {
    const feedLive = async (live: boolean) => {
        const h = harness(SCENARIO.slice(0, 2), { live });
        await start(h, { ...SCENARIO_INPUTS, scoreThreshold: 0 });
        for (let n = 3; n <= SCENARIO.length; n++) {
            h.bars = SCENARIO.slice(0, n);
            h.instance.onBars();
        }
        return h;
    };

    it('live: a major sweep and a first tap above the threshold raise alerts, at the bar they happened on', async () => {
        const h = await feedLive(true);
        const sweep = h.alerts.find((a) => /swept/.test(a.message));
        expect(sweep?.message).toBe('SSL swept · EQ @ 100');
        expect(sweep?.time).toBe(SCENARIO[14]!.time);
        const tap = h.alerts.find((a) => /tapped/.test(a.message));
        expect(tap?.message).toMatch(/^POI tapped · [ABC] \d+ · bullish$/);
        expect(tap?.time).toBe(SCENARIO[20]!.time);
        for (const a of h.alerts) expect(a.title).toBe('Liquidity POI Score');
    });

    it('a tier A POI raises an alert when it forms', async () => {
        const h = await feedLive(true);
        const eng = new LiquidityPOIEngine(engineConfig({ ...defaults(), ...SCENARIO_INPUTS, scoreThreshold: 0 }));
        const created = eng.run(toCandles(SCENARIO)).filter((e) => e.type === 'poi_created');
        const tierA = created.filter((e) => e.type === 'poi_created' && e.poi.tier === 'A');
        expect(h.alerts.filter((a) => /^Tier A/.test(a.message))).toHaveLength(tierA.length);
    });

    it('no alerts from the history run, from a replay, or with alerts off', async () => {
        const h = harness(SCENARIO, { live: true });
        await start(h, { ...SCENARIO_INPUTS, scoreThreshold: 0 });
        expect(h.alerts).toEqual([]);
        expect((await feedLive(false)).alerts).toEqual([]);
        const off = harness(SCENARIO.slice(0, 2), { live: true });
        await start(off, { ...SCENARIO_INPUTS, scoreThreshold: 0, alerts: false });
        for (let n = 3; n <= SCENARIO.length; n++) {
            off.bars = SCENARIO.slice(0, n);
            off.instance.onBars();
        }
        expect(off.alerts).toEqual([]);
    });
});

// Types the tests rely on staying exported.
export type { Candle };
