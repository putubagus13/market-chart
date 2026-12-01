// The backtest protocol (spec §6–§7), its output files (§9) and the equity-curve PNG (R19).
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { effectiveOosFrom, passReasons, runStyle } from '../backtest/protocol';
import { writeResults } from '../backtest/output';
import { encodePng, equityPng } from '../backtest/png';
import { collectSetups } from '../backtest/setups';
import { MAIN, type SymbolInput } from '../backtest/variants';
import { STYLES, type StyleConfig } from '../backtest/config';
import type { Summary } from '../backtest/metrics';
import type { Bar, Series, SeriesMeta } from '../backtest/types';

const H = 3_600_000;
const T0 = Date.UTC(2026, 0, 5);
const DAY = 86_400_000;

function randomWalk(n: number, seed: number): Bar[] {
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

const style = (over: Partial<StyleConfig> = {}): StyleConfig => ({
    ...STYLES.intraday,
    tf: '60',
    engine: { ...STYLES.intraday.engine, swingLen: 10, internalLen: 3, killzonesUtc: [] },
    filters: { score: 0, sweep: 0 },
    minTrades: { is: 1, oos: 1 },
    oosFrom: T0 + 2000 * H,
    ...over,
});

function inputs(st: StyleConfig): SymbolInput[] {
    return [
        ['AAAUSDT', 42],
        ['BBBUSDT', 7],
    ].map(([symbol, seed]) => {
        const bars = randomWalk(3000, seed as number);
        const series: Series = { meta: { symbol: symbol as string, tf: '60', source: 'futures', dropped: 0, gaps: 0, first: bars[0]!.time, last: bars.at(-1)!.time }, bars };
        return { series, setups: collectSetups(series, [], st), costs: { maker: 0.0002, taker: 0.0005, slippage: 0.0002, funding: 'none' } };
    });
}

const tmp = (): string => mkdtempSync(join(tmpdir(), 'bt-out-'));

describe('protocol', () => {
    const st = style();
    const res = runStyle(inputs(st), st);

    it('picks at most three candidates from IS and always runs the main rule on OOS', () => {
        expect(res.candidates.length).toBeGreaterThan(0);
        expect(res.candidates.length).toBeLessThanOrEqual(3);
        const exp = res.candidates.map((id) => res.is[id]!.expectancyR);
        expect([...exp].sort((a, b) => b - a)).toEqual(exp);
        for (const id of res.candidates) expect(res.is[id]!.trades).toBeGreaterThanOrEqual(1);
        expect(Object.keys(res.oos).sort()).toEqual([...new Set([...res.candidates, MAIN.id])].sort());
        expect(Object.keys(res.is)).toHaveLength(24);
        expect(Object.keys(res.ablation)).toHaveLength(6);
        // every OOS variant has a placebo comparison
        for (const id of Object.keys(res.oos)) expect(res.placebo.some((p) => p.variant === id && p.split === 'OOS') || res.oos[id]!.trades === 0).toBe(true);
    });

    it('marks variants under the minimum as insufficient and does not rank them', () => {
        const strict = style({ minTrades: { is: 1e6, oos: 1e6 } });
        const r = runStyle(inputs(strict), strict);
        expect(r.candidates).toEqual([]);
        expect(r.oos[MAIN.id]!.status).toBe('insufficient');
        expect(r.oos[MAIN.id]!.passes).toBe(false);
        expect(r.oos[MAIN.id]!.reasons).toContain('insufficient sample');
    });

    it('pass reasons name each failed criterion', () => {
        const s: Summary = { trades: 300, winRate: 0.5, avgWinR: 2, avgLossR: -1, expectancyR: 0.05, ci95: { expectancy: [-0.1, 0.2], winRate: [0.4, 0.6] }, profitFactor: 1.1, maxDdR: 25, avgBarsHeld: 3, missedPct: 0, tp1Rate: 0.5, breakevens: 0 };
        const reasons = passReasons(s, 'ranked', false, { symbol: 'X', expectancyR: -0.1 });
        for (const word of ['expectancy', 'CI', 'profit factor', 'drawdown', 'placebo', 'X']) expect(reasons.some((r) => r.includes(word)), word).toBe(true);
        const good: Summary = { ...s, expectancyR: 0.3, ci95: { expectancy: [0.1, 0.5], winRate: [0.4, 0.6] }, profitFactor: 1.5, maxDdR: 10 };
        expect(passReasons(good, 'ranked', true, { symbol: 'X', expectancyR: 0.2 })).toEqual([]);
        expect(passReasons(good, 'indicative', true, { symbol: 'X', expectancyR: 0.2 })).toEqual([]);
    });

    it('shifts the split to 65/35 when the period is unavailable', () => {
        const meta = (first: number, last: number): SeriesMeta => ({ symbol: 'A', tf: 'D', source: 'spot', dropped: 0, gaps: 0, first, last });
        const s = { ...STYLES.position };
        expect(effectiveOosFrom([meta(s.period.from + 5 * DAY, s.period.to)], s)).toEqual({ oosFrom: s.oosFrom, shifted: false });
        const late = s.period.from + 400 * DAY;
        const r = effectiveOosFrom([meta(late, s.period.to), meta(s.period.from + 900 * DAY, s.period.to)], s);
        expect(r.shifted).toBe(true);
        expect(r.oosFrom).toBe(Math.round(late + 0.65 * (s.period.to - late)));
    });
});

describe('output', () => {
    const st = style();
    const res = runStyle(inputs(st), st);

    it('two runs write identical files', () => {
        const a = tmp();
        const b = tmp();
        writeResults(a, [res]);
        writeResults(b, [runStyle(inputs(st), st)]);
        const files = readdirSync(a).sort();
        expect(files).toEqual(readdirSync(b).sort());
        for (const f of ['trades_intraday.csv', 'summary.json', 'placebo.json', 'factors.md', 'REPORT.md', 'equity_intraday.png']) expect(files).toContain(f);
        for (const f of files) expect(readFileSync(join(a, f)).equals(readFileSync(join(b, f))), f).toBe(true);
    });

    it('trades CSV has the spec columns in order', () => {
        const d = tmp();
        writeResults(d, [res]);
        const [header, first] = readFileSync(join(d, 'trades_intraday.csv'), 'utf8').split('\n');
        expect(header).toBe(
            'symbol,tf,variant,dir,poi_id,score,sweep,displacement,structure,fvg,premium_discount,htf,freshness,inducement,room,session,born_time,entry_time,entry,stop,tp1,target,exit_time,exit_price,exit_reason,r_gross,fees_r,r_net,bars_held,split',
        );
        expect(first!.split(',')).toHaveLength(30);
    });

    it('keeps other styles when one style is written later', () => {
        const d = tmp();
        writeResults(d, [res]);
        const sw = { ...res, style: 'swing' as const };
        writeResults(d, [sw]);
        const summary = JSON.parse(readFileSync(join(d, 'summary.json'), 'utf8'));
        expect(Object.keys(summary).sort()).toEqual(['intraday', 'swing']);
        expect(readFileSync(join(d, 'factors.md'), 'utf8')).toContain('## intraday');
    });
});

describe('png', () => {
    it('encodePng writes a valid PNG', () => {
        const png = encodePng(3, 2, new Uint8Array(3 * 2 * 4).fill(200));
        expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
        expect(png.readUInt32BE(16)).toBe(3);
        expect(png.readUInt32BE(20)).toBe(2);
        const idatLen = png.readUInt32BE(33);
        expect(png.subarray(37, 41).toString('ascii')).toBe('IDAT');
        expect(inflateSync(png.subarray(41, 41 + idatLen))).toHaveLength(2 * (1 + 4 * 3));
        expect(png.subarray(png.length - 8, png.length - 4).toString('ascii')).toBe('IEND');
    });

    it('equityPng draws a curve', () => {
        const png = equityPng([1, 1.02, 0.99, 1.05], 120, 60);
        expect(png.readUInt32BE(16)).toBe(120);
        expect(equityPng([], 120, 60).readUInt32BE(20)).toBe(60);
    });
});
