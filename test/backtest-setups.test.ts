// Backtest setups: every POI the engine creates on a symbol, with what was known at its birth, and the
// spec's setup filters (§3.1, §4).
import { describe, it, expect } from 'vitest';
import { LiquidityPOIEngine, type POI } from '../src/core/native-indicators/liquidity-poi/engine';
import { collectSetups, passesFilters, type Setup } from '../backtest/setups';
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

const bars = randomWalk(3000);
const series: Series = { meta: { symbol: 'TEST', tf: '60', source: 'futures', dropped: 0, gaps: 0, first: bars[0]!.time, last: bars.at(-1)!.time }, bars };
const style: StyleConfig = {
    ...STYLES.intraday,
    tf: '60',
    engine: { ...STYLES.intraday.engine, swingLen: 10, internalLen: 3, killzonesUtc: [] },
    oosFrom: bars[1500]!.time,
};

const basePoi = (over: Partial<POI> = {}, bd: Partial<POI['breakdown']> = {}): POI => ({
    id: 1,
    kind: 'OB',
    dir: 1,
    top: 100,
    bottom: 99,
    obBar: 10,
    bornBar: 12,
    state: 'fresh',
    touches: 0,
    hasFvg: true,
    sweptRank: 3,
    breakType: 'BOS',
    breakLayer: 'swing',
    idmSwept: false,
    target: 105,
    rr: 2.5,
    score: 75,
    tier: 'B',
    visible: true,
    ...over,
    breakdown: { sweep: 15, displacement: 10, structure: 11.25, fvg: 10, premiumDiscount: 7, htf: 10, freshness: 5, inducement: 0, room: 5, session: 5, ...bd },
});
const setup = (poi: POI, extra: Partial<Setup> = {}): Setup => ({ symbol: 'X', poi, bornIndex: poi.bornBar, atr: 0, bornClose: 100, split: 'IS', ...extra });

describe('backtest setups', () => {
    const setups = collectSetups(series, [], style);

    it('setups carry only data known at birth', () => {
        expect(setups.length).toBeGreaterThan(5);
        for (const s of setups.filter((_, i) => i % 7 === 0)) {
            expect(s.poi.bornBar).toBe(s.bornIndex);
            const eng = new LiquidityPOIEngine(style.engine);
            const created = eng.run(bars.slice(0, s.bornIndex + 1)).find((e) => e.type === 'poi_created' && e.poi.id === s.poi.id);
            expect(created?.type === 'poi_created' ? created.poi : undefined).toEqual(s.poi);
            expect(s.atr).toBe(eng.snapshot().atr);
            expect(s.bornClose).toBe(bars[s.bornIndex]!.close);
            if (s.tapped) expect(s.tapped.state).not.toBe('fresh');
        }
    });

    it('scores HTF alignment from the HTF candles', () => {
        const htf: Bar[] = [];
        for (let i = 0; i + 3 < bars.length; i += 4) {
            const g = bars.slice(i, i + 4);
            htf.push({ time: g[0]!.time, open: g[0]!.open, high: Math.max(...g.map((x) => x.high)), low: Math.min(...g.map((x) => x.low)), close: g[3]!.close, volume: 1 });
        }
        const withHtf = collectSetups(series, htf, { ...style, htf: '240' });
        expect(new Set(withHtf.map((s) => s.poi.breakdown.htf))).toEqual(new Set([0, 10]));
        // without HTF candles the engine falls back to its own swing trend (half weight)
        expect(setups.some((s) => s.poi.breakdown.htf === 5)).toBe(true);
    });

    it('drops POIs born during warm-up', () => {
        expect(setups.every((s) => s.bornIndex >= 2 * 10)).toBe(true);
    });

    it('splits by born time', () => {
        expect(setups.some((s) => s.split === 'IS')).toBe(true);
        expect(setups.some((s) => s.split === 'OOS')).toBe(true);
        for (const s of setups) expect(s.split).toBe(bars[s.bornIndex]!.time >= style.oosFrom ? 'OOS' : 'IS');
    });

    it('main filters follow the spec table', () => {
        const sc = STYLES.scalping;
        expect(passesFilters(setup(basePoi()), sc, 'main')).toBe(true);
        const failing: Array<[string, POI]> = [
            ['score', basePoi({ score: 69 })],
            ['sweep', basePoi({}, { sweep: 14 })],
            ['htf', basePoi({}, { htf: 0 })],
            ['pd', basePoi({}, { premiumDiscount: 0 })],
            ['rr', basePoi({ rr: 1.9 })],
            ['no target', basePoi({ rr: undefined, target: undefined })],
            ['session', basePoi({}, { session: 0 })],
            ['min risk', basePoi({ bottom: 99.71 })],
        ];
        for (const [name, poi] of failing) expect(passesFilters(setup(poi), sc, 'main'), name).toBe(false);
        // structure only binds swing and position
        expect(passesFilters(setup(basePoi({}, { structure: 7.5 })), sc, 'main')).toBe(true);
        expect(passesFilters(setup(basePoi({}, { structure: 7.5 })), STYLES.swing, 'main')).toBe(false);
        expect(passesFilters(setup(basePoi()), STYLES.swing, 'main')).toBe(true);
        // a bearish POI measures risk from its bottom edge
        expect(passesFilters(setup(basePoi({ dir: -1, top: 100.29, bottom: 100 })), sc, 'main')).toBe(false);
    });

    it('ablation removes exactly one filter', () => {
        const noHtf = setup(basePoi({}, { htf: 0 }));
        expect(passesFilters(noHtf, STYLES.scalping, 'main', 'htf')).toBe(true);
        expect(passesFilters(noHtf, STYLES.scalping, 'main', 'sweep')).toBe(false);
        expect(passesFilters(noHtf, STYLES.scalping, 'noHtf')).toBe(true);
        expect(passesFilters(setup(basePoi({ rr: undefined, target: undefined })), STYLES.scalping, 'main', 'rr')).toBe(true);
    });

    it('tier A needs a score of 80', () => {
        expect(passesFilters(setup(basePoi({ score: 79 })), STYLES.scalping, 'tierA')).toBe(false);
        expect(passesFilters(setup(basePoi({ score: 80 })), STYLES.scalping, 'tierA')).toBe(true);
    });

    it('inducement filter reads the tap copy', () => {
        const poi = basePoi();
        expect(passesFilters(setup(poi, { tapped: basePoi({ state: 'tapped' }, { inducement: 5 }) }), STYLES.scalping, 'inducement')).toBe(true);
        expect(passesFilters(setup(poi, { tapped: basePoi({ state: 'tapped' }, { inducement: 0 }) }), STYLES.scalping, 'inducement')).toBe(false);
        expect(passesFilters(setup(poi), STYLES.scalping, 'inducement')).toBe(false);
    });
});
