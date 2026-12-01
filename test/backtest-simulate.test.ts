// The backtest's trade simulator: a limit entry, a stop, partial targets with a break-even move, a time stop,
// and costs in R (spec §3.2–§3.6, rulings R9–R15).
import { describe, it, expect } from 'vitest';
import { buildPlan, simulateTrade, type CostModel, type TradePlan, type TradeResult } from '../backtest/simulate';
import { STYLES } from '../backtest/config';
import type { POI } from '../src/core/native-indicators/liquidity-poi/engine';
import type { Setup } from '../backtest/setups';
import type { Bar } from '../backtest/types';

const H = 3_600_000;
const T = Date.UTC(2026, 0, 5); // 00:00 UTC
type Row = [number, number, number, number];
const mk = (rows: Row[]): Bar[] => rows.map(([open, high, low, close], i) => ({ time: T + i * H, open, high, low, close, volume: 1 }));
/** Mirror prices around 100 to turn a long scenario into a short one. */
const mirror = (rows: Row[]): Row[] => rows.map(([o, h, l, c]) => [200 - o, 200 - l, 200 - h, 200 - c]);

const BORN: Row = [101, 102, 100.5, 101];
const FILL: Row = [101, 101.5, 99.9, 100.4];
const FLAT: Row = [100.4, 100.8, 100.2, 100.4];
const flat = (n: number): Row[] => Array.from({ length: n }, () => FLAT);

const long = (over: Partial<TradePlan> = {}): TradePlan => ({
    dir: 1,
    entry: 100,
    stop: 98,
    legs: [
        { fraction: 0.5, price: 103 },
        { fraction: 0.5, price: 105 },
    ],
    finalTarget: 105,
    startIndex: 1,
    expireIndex: 50,
    farEdge: 99,
    timeStopBars: 100,
    ...over,
});
const short = (over: Partial<TradePlan> = {}): TradePlan =>
    long({ dir: -1, entry: 100, stop: 102, legs: [{ fraction: 0.5, price: 97 }, { fraction: 0.5, price: 95 }], finalTarget: 95, farEdge: 101, ...over });
const FREE: CostModel = { maker: 0, taker: 0, slippage: 0, funding: 'none' };
const filled = (r: TradeResult) => {
    if (r.kind !== 'filled') throw new Error(`expected a fill, got ${r.kind}`);
    return r;
};

describe('simulateTrade', () => {
    it('never fills on the born bar', () => {
        const bars = mk([[101, 102, 99, 101], ...Array.from({ length: 60 }, (): Row => [101, 102, 100.5, 101.5])]);
        expect(simulateTrade(bars, long(), FREE).kind).toBe('cancelled');
    });

    it('fills a limit when low reaches the entry', () => {
        const r = filled(simulateTrade(mk([BORN, FILL, ...flat(3)]), long(), FREE));
        expect(r.entryIndex).toBe(1);
        expect(r.entryPrice).toBe(100);
    });

    it('gap through the entry fills at the open', () => {
        expect(filled(simulateTrade(mk([BORN, [99.5, 100.2, 99.2, 99.8], ...flat(3)]), long(), FREE)).entryPrice).toBe(99.5);
    });

    it('a fill bar touching the stop is a full loss', () => {
        const r = filled(simulateTrade(mk([BORN, [101, 101, 97.9, 98.5]]), long(), FREE));
        expect(r.exitReason).toBe('sl');
        expect(r.exitIndex).toBe(1);
        expect(r.rGross).toBeCloseTo(-1);
        // even when the fill gapped below the stop
        expect(filled(simulateTrade(mk([BORN, [97.5, 98, 97, 97.5]]), long(), FREE)).rGross).toBeCloseTo(-1);
    });

    it('stop first when stop and target share a bar', () => {
        const r = filled(simulateTrade(mk([BORN, FILL, [100.4, 105.5, 97.5, 100]]), long(), FREE));
        expect(r.exitReason).toBe('sl');
        expect(r.rGross).toBeCloseTo(-1);
        expect(r.tp1Hit).toBe(false);
    });

    it('TP1 then break-even', () => {
        const r = filled(simulateTrade(mk([BORN, FILL, [100.4, 103.2, 100.3, 102], [102, 102.5, 99.9, 100.1]]), long(), FREE));
        expect(r.tp1Hit).toBe(true);
        expect(r.exitReason).toBe('be');
        expect(r.exitPrice).toBe(100);
        expect(r.rGross).toBeCloseTo(0.75);
    });

    it('TP1 then final target', () => {
        const r = filled(simulateTrade(mk([BORN, FILL, [100.4, 103.2, 100.3, 102], [102, 105.2, 101.5, 104]]), long(), FREE));
        expect(r.exitReason).toBe('tp2');
        expect(r.exitIndex).toBe(3);
        expect(r.rGross).toBeCloseTo(2);
        expect(r.barsHeld).toBe(2);
    });

    it('break-even starts the bar after TP1', () => {
        const r = filled(simulateTrade(mk([BORN, FILL, [100.4, 103.2, 99.95, 101], [101, 105.2, 100.5, 104]]), long(), FREE));
        expect(r.exitReason).toBe('tp2');
    });

    it('gap through the stop exits at the open', () => {
        const r = filled(simulateTrade(mk([BORN, FILL, [97, 97.5, 96, 97]]), long(), FREE));
        expect(r.exitReason).toBe('sl');
        expect(r.exitPrice).toBe(97);
        expect(r.rGross).toBeCloseTo(-1.5);
    });

    it('time stop exits at the close', () => {
        const bars = mk([BORN, FILL, ...flat(2), [100.4, 100.8, 100.2, 100.6], ...flat(3)]);
        const r = filled(simulateTrade(bars, long({ timeStopBars: 3 }), FREE));
        expect(r.exitReason).toBe('time');
        expect(r.exitIndex).toBe(4);
        expect(r.exitPrice).toBe(100.6);
        expect(r.rGross).toBeCloseTo(0.3);
    });

    it('a short mirrors a long', () => {
        const r = filled(simulateTrade(mk(mirror([BORN, FILL, [100.4, 103.2, 100.3, 102], [102, 105.2, 101.5, 104]])), short(), FREE));
        expect(r.exitReason).toBe('tp2');
        expect(r.rGross).toBeCloseTo(2);
    });

    it('missed when the final target trades before the fill', () => {
        expect(simulateTrade(mk([BORN, [101, 105.1, 100.5, 104], FILL, ...flat(3)]), long(), FREE).kind).toBe('missed');
    });

    it('cancelled after maxZoneAge', () => {
        const bars = mk([BORN, ...Array.from({ length: 10 }, (): Row => [101, 101.5, 100.5, 101])]);
        expect(simulateTrade(bars, long({ expireIndex: 3 }), FREE).kind).toBe('cancelled');
        // a fill on the last allowed bar still counts
        const late = mk([BORN, [101, 101.5, 100.5, 101], [101, 101.5, 100.5, 101], FILL, ...flat(2)]);
        expect(simulateTrade(late, long({ expireIndex: 3 }), FREE).kind).toBe('filled');
    });

    it('costs in R', () => {
        const costs: CostModel = { maker: 0.0002, taker: 0.0005, slippage: 0.0003, funding: 'none' };
        const stopped = filled(simulateTrade(mk([BORN, FILL, [100.4, 100.5, 97.5, 98]]), long(), costs));
        expect(stopped.feesR).toBeCloseTo((0.0002 * 100 + 0.0008 * 98) / 2, 10);
        expect(stopped.rNet).toBeCloseTo(-1 - stopped.feesR, 10);
        const won = filled(simulateTrade(mk([BORN, FILL, [100.4, 103.2, 100.3, 102], [102, 105.2, 101.5, 104]]), long(), costs));
        expect(won.feesR).toBeCloseTo((0.0002 * 100 + 0.0002 * 103 * 0.5 + 0.0002 * 105 * 0.5) / 2, 10);
    });

    it('funding is signed for futures and adverse for spot', () => {
        const bars = mk([BORN, FILL, ...flat(12)]);
        const held = long({ timeStopBars: 9 }); // fill 01:00, exit 10:00 — crosses 08:00
        const at8 = T + 8 * H;
        const pos = filled(simulateTrade(bars, held, { ...FREE, funding: { points: [{ time: at8, rate: 0.0001 }, { time: T + 16 * H, rate: 0.5 }] } }));
        expect(pos.feesR).toBeCloseTo((0.0001 * 100) / 2, 10);
        const neg = filled(simulateTrade(bars, held, { ...FREE, funding: { points: [{ time: at8, rate: -0.0001 }] } }));
        expect(neg.feesR).toBeCloseTo((-0.0001 * 100) / 2, 10);
        const spotLong = filled(simulateTrade(bars, held, { ...FREE, funding: { adversePer8h: 0.0001 } }));
        expect(spotLong.feesR).toBeCloseTo((0.0001 * 100) / 2, 10);
        const shortBars = mk(mirror([BORN, FILL, ...flat(12)]));
        const spotShort = filled(simulateTrade(shortBars, short({ timeStopBars: 9 }), { ...FREE, funding: { adversePer8h: 0.0001 } }));
        expect(spotShort.feesR).toBeCloseTo((0.0001 * 100) / 2, 10);
        // a short is paid by positive funding
        const shortPaid = filled(simulateTrade(shortBars, short({ timeStopBars: 9 }), { ...FREE, funding: { points: [{ time: at8, rate: 0.0001 }] } }));
        expect(shortPaid.feesR).toBeCloseTo((-0.0001 * 100) / 2, 10);
    });
});

describe('buildPlan', () => {
    const poi = (over: Partial<POI> = {}): POI =>
        ({
            id: 7, kind: 'OB', dir: 1, top: 100, bottom: 99, obBar: 8, bornBar: 10, state: 'fresh', touches: 0, hasFvg: true, sweptRank: 3,
            breakType: 'BOS', breakLayer: 'swing', idmSwept: false, target: 105, rr: 4.5, score: 75, tier: 'B', visible: true,
            breakdown: { sweep: 15, displacement: 10, structure: 11.25, fvg: 10, premiumDiscount: 7, htf: 10, freshness: 5, inducement: 0, room: 5, session: 5 },
            ...over,
        }) as POI;
    const setup = (p: POI): Setup => ({ symbol: 'X', poi: p, bornIndex: 10, atr: 1, bornClose: 100.5, split: 'IS' });

    it('places the order the bar after birth and expires it after maxZoneAge', () => {
        const p = buildPlan(setup(poi()), STYLES.intraday, 'proximal', 'main');
        expect(p.startIndex).toBe(11);
        expect(p.expireIndex).toBe(10 + 384);
        expect(p.farEdge).toBe(99);
        expect(p.timeStopBars).toBe(96);
    });

    it('intraday: stop beyond the zone, TP1 at 2R, rest at the target', () => {
        const p = buildPlan(setup(poi()), STYLES.intraday, 'proximal', 'main');
        expect(p.entry).toBe(100);
        expect(p.stop).toBeCloseTo(98.9);
        expect(p.legs.map((l) => l.fraction)).toEqual([0.5, 0.5]);
        expect(p.legs[0]!.price).toBeCloseTo(102.2);
        expect(p.legs[1]!.price).toBe(105);
        expect(p.finalTarget).toBe(105);
    });

    it('caps the target and falls back to the cap without one', () => {
        expect(buildPlan(setup(poi({ target: 110 })), STYLES.intraday, 'proximal', 'main').finalTarget).toBeCloseTo(105.5);
        expect(buildPlan(setup(poi({ target: undefined, rr: undefined })), STYLES.intraday, 'proximal', 'main').finalTarget).toBeCloseTo(105.5);
    });

    it('a target inside TP1 becomes the only leg', () => {
        const p = buildPlan(setup(poi({ target: 101.5 })), STYLES.intraday, 'proximal', 'main');
        expect(p.legs).toEqual([{ fraction: 1, price: 101.5 }]);
    });

    it('CE entry uses the zone midpoint', () => {
        const p = buildPlan(setup(poi()), STYLES.intraday, 'ce', 'main');
        expect(p.entry).toBe(99.5);
        expect(p.legs[0]!.price).toBeCloseTo(99.5 + 2 * 0.6);
    });

    it('scalping takes 1.5R and 2.5R; full-TP variants have one leg', () => {
        const p = buildPlan(setup(poi()), STYLES.scalping, 'proximal', 'main');
        expect(p.legs.map((l) => +l.price.toFixed(6))).toEqual([101.65, 102.75]);
        expect(buildPlan(setup(poi()), STYLES.scalping, 'proximal', 'full2r').legs).toEqual([{ fraction: 1, price: expect.closeTo(102.2, 6) }]);
        expect(buildPlan(setup(poi()), STYLES.scalping, 'proximal', 'fullTarget').finalTarget).toBeCloseTo(102.75);
        expect(buildPlan(setup(poi()), STYLES.swing, 'proximal', 'fullTarget').legs).toEqual([{ fraction: 1, price: 105 }]);
    });

    it('position takes a third at TP1', () => {
        expect(buildPlan(setup(poi()), STYLES.position, 'proximal', 'main').legs.map((l) => l.fraction)).toEqual([0.33, 0.67]);
    });

    it('bearish plans mirror', () => {
        const p = buildPlan(setup(poi({ dir: -1, top: 101, bottom: 100, target: 95 })), STYLES.intraday, 'proximal', 'main');
        expect(p.entry).toBe(100);
        expect(p.stop).toBeCloseTo(101.1);
        expect(p.legs[0]!.price).toBeCloseTo(97.8);
        expect(p.finalTarget).toBe(95);
        expect(p.farEdge).toBe(101);
    });
});
