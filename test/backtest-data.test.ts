// The backtest's data layer: month-by-month candle downloads through a bar source, cached on disk,
// cleaned, and with the futures/spot source chosen per symbol.
import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanBars, loadSeries, loadFunding, type BarSource } from '../backtest/data';
import type { Bar } from '../backtest/types';

const M5 = 300_000;
const DAY = 86_400_000;
const T0 = Date.UTC(2025, 0, 1);
const PERIOD = { from: T0, to: Date.UTC(2025, 2, 31, 23, 59, 59, 999) }; // Jan–Mar 2025

const bar = (time: number, volume = 1): Bar => ({ time, open: 1, high: 2, low: 0.5, close: 1.5, volume });
const tmp = (): string => mkdtempSync(join(tmpdir(), 'bt-data-'));
const noSleep = async (): Promise<void> => {};

/** A source serving one bar per day (timeframe ignored) from each ticker's listing time. */
function fakeSource(listing: Record<string, number>, calls: string[] = []): BarSource {
    return {
        async getBars(ticker, _tf, range) {
            calls.push(ticker);
            const start = listing[ticker];
            if (start === undefined) return [];
            const out: Bar[] = [];
            for (let t = Math.max(start, range.from); t <= range.to; t += DAY) out.push(bar(t));
            return out;
        },
    };
}

describe('backtest data', () => {
    it('cleanBars drops volume-0 candles and counts gaps', () => {
        const r = cleanBars([bar(T0), bar(T0 + M5, 0), bar(T0 + 3 * M5)], M5);
        expect(r.bars.map((b) => b.time)).toEqual([T0, T0 + 3 * M5]);
        expect(r.dropped).toBe(1);
        expect(r.gaps).toBe(1);
    });

    it('prefers futures unless spot covers 30 more days', async () => {
        const near = await loadSeries(fakeSource({ 'BTCUSDT.P': T0 + 10 * DAY, BTCUSDT: T0 }), 'BTCUSDT', 'D', PERIOD, tmp(), { sleep: noSleep });
        expect(near.meta.source).toBe('futures');
        expect(near.bars[0]!.time).toBe(T0 + 10 * DAY);
        const far = await loadSeries(fakeSource({ 'BTCUSDT.P': T0 + 40 * DAY, BTCUSDT: T0 }), 'BTCUSDT', 'D', PERIOD, tmp(), { sleep: noSleep });
        expect(far.meta.source).toBe('spot');
        expect(far.bars[0]!.time).toBe(T0);
    });

    it('a forced source overrides the choice', async () => {
        const s = await loadSeries(fakeSource({ 'BTCUSDT.P': T0 + 40 * DAY, BTCUSDT: T0 }), 'BTCUSDT', 'D', PERIOD, tmp(), { sleep: noSleep, source: 'futures' });
        expect(s.meta.source).toBe('futures');
        expect(s.bars[0]!.time).toBe(T0 + 40 * DAY);
    });

    it('sizes windows to about 1000 candles, whole months at least', async () => {
        const daily: string[] = [];
        await loadSeries(fakeSource({ 'XRPUSDT.P': T0, XRPUSDT: T0 }, daily), 'XRPUSDT', 'D', PERIOD, tmp(), { sleep: noSleep });
        expect(daily).toHaveLength(2 + 1); // two probes, one window for three months of daily candles
        const fine: string[] = [];
        await loadSeries(fakeSource({ 'XRPUSDT.P': T0, XRPUSDT: T0 }, fine), 'XRPUSDT', '5', PERIOD, tmp(), { sleep: noSleep });
        expect(fine).toHaveLength(2 + 3); // one window per month
    });

    it('drops candles that have not closed and still caches the window', async () => {
        const dir = tmp();
        // The period has ended, but weekly candles opened in its last week close after `now`.
        const now = Date.UTC(2025, 3, 1, 12);
        const s = await loadSeries(fakeSource({ 'ADAUSDT.P': T0, ADAUSDT: T0 }), 'ADAUSDT', 'W', PERIOD, dir, { sleep: noSleep, now });
        expect(s.bars.at(-1)!.time).toBe(Date.UTC(2025, 2, 25));
        const throwing: BarSource = {
            getBars: () => {
                throw new Error('network used offline');
            },
        };
        expect(await loadSeries(throwing, 'ADAUSDT', 'W', PERIOD, dir, { offline: true, sleep: noSleep, now })).toEqual(s);
    });

    it('retries a failed probe and never caches a probe where both markets failed', async () => {
        const base = fakeSource({ 'DOTUSDT.P': T0, DOTUSDT: T0 });
        let probes = 0;
        const flaky: BarSource = {
            async getBars(ticker, tf, range) {
                if (ticker === 'DOTUSDT.P' && tf === 'D' && range.from === PERIOD.from && range.to === PERIOD.to && ++probes === 1) return [];
                return base.getBars(ticker, tf, range);
            },
        };
        expect((await loadSeries(flaky, 'DOTUSDT', '5', PERIOD, tmp(), { sleep: noSleep })).meta.source).toBe('futures');

        const dir = tmp();
        const down: BarSource = { getBars: async () => [] };
        expect((await loadSeries(down, 'DOTUSDT', 'D', PERIOD, dir, { sleep: noSleep })).bars).toEqual([]);
        // the network is back: the failed probe was not cached
        expect((await loadSeries(base, 'DOTUSDT', 'D', PERIOD, dir, { sleep: noSleep })).meta.source).toBe('futures');
    });

    it('caches each month and reads it back offline', async () => {
        const dir = tmp();
        const first = await loadSeries(fakeSource({ 'ETHUSDT.P': T0, ETHUSDT: T0 }), 'ETHUSDT', 'D', PERIOD, dir, { sleep: noSleep });
        const throwing: BarSource = {
            getBars: () => {
                throw new Error('network used offline');
            },
        };
        const again = await loadSeries(throwing, 'ETHUSDT', 'D', PERIOD, dir, { offline: true, sleep: noSleep });
        expect(again).toEqual(first);
        expect(first.bars).toHaveLength(90);
    });

    it('retries an empty window then records a gap', async () => {
        const base = fakeSource({ 'SOLUSDT.P': T0, SOLUSDT: T0 });
        const feb = Date.UTC(2025, 1, 1);
        let febCalls = 0;
        const flaky: BarSource = {
            async getBars(ticker, tf, range) {
                if (range.from === feb && tf === '5') {
                    febCalls += 1;
                    if (febCalls <= 3) return [];
                }
                return base.getBars(ticker, tf, range);
            },
        };
        const sleeps: number[] = [];
        const s = await loadSeries(flaky, 'SOLUSDT', '5', PERIOD, tmp(), { sleep: async (ms) => void sleeps.push(ms) });
        expect(sleeps.filter((ms) => ms >= 2000)).toEqual([2000, 4000, 8000]);
        expect(s.bars.some((b) => b.time === feb)).toBe(true);

        const dead: BarSource = {
            async getBars(ticker, tf, range) {
                return range.from === feb && tf === '5' ? [] : base.getBars(ticker, tf, range);
            },
        };
        const gappy = await loadSeries(dead, 'SOLUSDT', '5', PERIOD, tmp(), { sleep: noSleep });
        expect(gappy.meta.gaps).toBeGreaterThanOrEqual(1);
        expect(gappy.bars.some((b) => b.time === feb)).toBe(false);
    });

    it('loadFunding paginates and caches', async () => {
        const dir = tmp();
        const rows = Array.from({ length: 1003 }, (_, i) => ({ fundingTime: T0 + i * 8 * 3_600_000, fundingRate: String(i % 2 ? 0.0001 : -0.0001) }));
        const urls: string[] = [];
        const fetchJson = async (url: string): Promise<unknown> => {
            urls.push(url);
            const start = Number(new URL(url).searchParams.get('startTime'));
            return rows.filter((r) => r.fundingTime >= start).slice(0, 1000);
        };
        const pts = await loadFunding('BTCUSDT', { from: T0, to: T0 + 2000 * 8 * 3_600_000 }, dir, fetchJson);
        expect(pts).toHaveLength(1003);
        expect(urls).toHaveLength(2);
        expect(pts.every((p, i) => i === 0 || p.time > pts[i - 1]!.time)).toBe(true);
        expect(pts[1]!.rate).toBeCloseTo(0.0001);
        const cached = await loadFunding('BTCUSDT', { from: T0, to: T0 + 2000 * 8 * 3_600_000 }, dir, async () => {
            throw new Error('network used with a cache');
        });
        expect(cached).toEqual(pts);
    });
});
