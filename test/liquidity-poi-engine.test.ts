// The Liquidity POI Score engine's own tests, ported unchanged in substance to the repo's runner.
import { describe, it, expect } from 'vitest';
import { LiquidityPOIEngine, createHtfBias, type Candle } from '../src/core/native-indicators/liquidity-poi/engine';

const H = 3_600_000;
const T0 = Date.UTC(2026, 0, 5, 0); // Monday 00:00 UTC
const mk = (rows: Array<[number, number, number, number]>, start = T0): Candle[] =>
    rows.map(([open, high, low, close], i) => ({ time: start + i * H, open, high, low, close }));

// Hand-built scenario: equal lows ≈100 → sweep wick to 98.5 → bullish displacement + FVG → BOS → retrace → invalidation
const scenario = mk([
    [110, 111, 109, 110],
    [110, 110.5, 107, 107.5],
    [107.5, 108, 105, 105.5],
    [105.5, 106, 103, 103.5],
    [103.5, 104, 100, 101], // 4: low 100
    [101, 103, 100.8, 102.5],
    [102.5, 104, 102, 103.5],
    [103.5, 105, 103, 104.5], // 7: internal high 105
    [104.5, 104.8, 102, 102.5],
    [102.5, 103, 100.05, 100.6], // 9: equal low
    [100.6, 102.5, 100.4, 102],
    [102, 103.5, 101.8, 103],
    [103, 104, 102.5, 103.5],
    [103.5, 104, 101.5, 102],
    [102, 102.3, 98.5, 100.4], // 14: sweep of EQL, bearish → OB
    [100.4, 104.5, 100.3, 104.3], // 15: displacement
    [104.3, 107.5, 104.2, 107.2], // 16: displacement + FVG, breaks 105
    [107.2, 108, 106.5, 107.5],
    [107.5, 107.8, 105, 105.5],
    [105.5, 106, 103, 103.5],
    [103.5, 103.8, 101.5, 102], // 20: taps the OB
    [102, 105, 101.8, 104.8],
    [104.8, 106, 104, 105.5],
    [105.5, 106.5, 105, 106],
    [106, 106.2, 104.5, 105],
    [105, 105.5, 103, 103.2],
    [103.2, 103.5, 97, 97.5], // 26: close below OB → invalidated
]);

const cfg = { swingLen: 10, internalLen: 3, usePeriodLevels: false, killzonesUtc: [] as Array<[number, number]> };

/** Deterministic random walk. */
function randomWalk(n: number, seed = 42): Candle[] {
    let s = seed;
    const rnd = () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;
    const out: Candle[] = [];
    let px = 30000;
    for (let i = 0; i < n; i++) {
        const open = px;
        const close = open * (1 + (rnd() - 0.5) * 0.02);
        const high = Math.max(open, close) * (1 + rnd() * 0.006);
        const low = Math.min(open, close) * (1 - rnd() * 0.006);
        out.push({ time: T0 + i * H, open, high, low, close });
        px = close;
    }
    return out;
}

describe('Liquidity POI engine', () => {
    it('detects EQL, sweep, BOS and scores the order block', () => {
        const eng = new LiquidityPOIEngine(cfg);
        const events = eng.run(scenario.slice(0, 18));

        const snap = eng.snapshot();
        const eq = snap.levels.find((l) => l.kind === 'EQ' && l.side === -1);
        expect(eq, 'equal lows pool should exist').toBeDefined();
        expect(eq!.price).toBe(100);
        expect(eq!.state).toBe('swept');

        const sweep = events.find((e) => e.type === 'sweep' && e.sweep.side === -1);
        expect(sweep?.type).toBe('sweep');
        if (sweep?.type !== 'sweep') return;
        expect(sweep.bar).toBe(14);
        expect(sweep.sweep.kind).toBe('wick');
        expect(sweep.sweep.rank).toBe(3);

        const created = events.find((e) => e.type === 'poi_created');
        expect(created?.type).toBe('poi_created');
        if (created?.type !== 'poi_created') return;
        const poi = created.poi;
        expect(poi.dir).toBe(1);
        expect(poi.obBar).toBe(14);
        expect(poi.bornBar).toBe(16);
        expect(poi.bottom).toBe(98.5);
        expect(poi.top).toBe(102.3);
        expect(poi.breakdown.sweep).toBe(20);
        expect(poi.breakdown.fvg).toBe(10);
        expect(poi.breakdown.displacement).toBeGreaterThan(0);
        expect(poi.score >= 0 && poi.score <= 100).toBe(true);
    });

    it('POI lifecycle: tapped then invalidated', () => {
        const eng = new LiquidityPOIEngine(cfg);
        const events = eng.run(scenario);
        const tap = events.find((e) => e.type === 'poi_tapped');
        expect(tap?.bar).toBe(20);
        const inv = events.find((e) => e.type === 'poi_invalidated');
        expect(inv?.bar).toBe(26);
        const p = eng.snapshot().pois.find((x) => x.obBar === 14)!;
        expect(p.state).toBe('invalidated');
        expect(p.visible).toBe(false);
    });

    it('no lookahead: a prefix run produces exactly the same events', () => {
        const data = randomWalk(3000);
        const full = new LiquidityPOIEngine().run(data);
        const cut = 1777;
        const prefix = new LiquidityPOIEngine().run(data.slice(0, cut));
        expect(prefix).toEqual(full.filter((e) => e.bar < cut));
    });

    it('random walk sanity: valid zones and bounded scores', () => {
        const eng = new LiquidityPOIEngine();
        const ev = eng.run(randomWalk(5000, 7));
        const created = ev.filter((e) => e.type === 'poi_created');
        expect(created.length, 'should produce some POIs').toBeGreaterThan(0);
        for (const e of created) {
            if (e.type !== 'poi_created') continue;
            expect(e.poi.top).toBeGreaterThan(e.poi.bottom);
            expect(e.poi.score >= 0 && e.poi.score <= 100, `score ${e.poi.score}`).toBe(true);
            expect(e.poi.obBar).toBeLessThan(e.poi.bornBar);
        }
        const s = eng.snapshot();
        expect(s.levels.length).toBeLessThanOrEqual(eng.cfg.maxLevels);
        expect(s.pois.length).toBeLessThanOrEqual(eng.cfg.maxPois);
    });

    it('HTF bias lookup never uses an unclosed HTF bar', () => {
        const ltf = randomWalk(2000, 3);
        // aggregate 4 × 1H → 4H
        const htf: Candle[] = [];
        for (let i = 0; i + 3 < ltf.length; i += 4) {
            const g = ltf.slice(i, i + 4);
            htf.push({
                time: g[0]!.time,
                open: g[0]!.open,
                high: Math.max(...g.map((x) => x.high)),
                low: Math.min(...g.map((x) => x.low)),
                close: g[3]!.close,
            });
        }
        const bias = createHtfBias(htf, 4 * H, H);
        const truncated = createHtfBias(htf.slice(0, 200), 4 * H, H);
        // every LTF bar inside the first 200 HTF bars must read identical bias from both lookups
        for (let i = 0; i < 800; i++) expect(bias(ltf[i]!.time)).toBe(truncated(ltf[i]!.time));
        // first LTF bars of the very first HTF bar have no closed HTF bar yet
        expect(bias(ltf[0]!.time)).toBe(0);

        const eng = new LiquidityPOIEngine({ htfBiasAt: bias });
        const ev = eng.run(ltf);
        expect(ev.some((e) => e.type === 'poi_created' && (e.poi.breakdown.htf === 10 || e.poi.breakdown.htf === 0))).toBe(true);
    });
});
