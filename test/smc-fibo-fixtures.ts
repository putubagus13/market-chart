// Shared by the SMC Fibo OTE tests: a hand-built scenario and small helpers. Not a test file.
import type { OHLCV } from '../src/core/model/ohlcv';

export const H = 3_600_000;
export const T0 = Date.UTC(2026, 0, 5, 0);

/** Bars from [high, low, close] rows: open = close, volume 1, hourly from T0. */
export const candles = (rows: ReadonlyArray<readonly [number, number, number]>): OHLCV[] =>
    rows.map(([high, low, close], i) => ({ time: T0 + i * H, open: close, high, low, close, volume: 1 }));

/** The same bars reflected about `axis`: highs become lows and a long setup becomes a short one. */
export const mirror = (bars: readonly OHLCV[], axis = 20): OHLCV[] =>
    bars.map((b) => ({ ...b, open: axis - b.open, high: axis - b.low, low: axis - b.high, close: axis - b.close }));

/** Deterministic random walk, hourly. */
export function walk(n: number, seed = 7): OHLCV[] {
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

/** Small lengths so a handful of bars forms every stage; the ATR starts on bar 0 so the zone has no tolerance. */
export const SCENARIO_CONFIG = { swingLen: 2, internalLen: 1, atrLen: 1, toleranceAtr: 0, minBreaks: 1, maxBars: 10, slBufferAtr: 0 } as const;

/**
 * [high, low, close] per bar. A swing BOS on bar 9 (strong low 9.0 on bar 6, weak high 11.8 on bar 9), one internal
 * bearish break on bar 13, the zone touched on bar 14 (level 1 = 10.0696), an internal CHoCH on bar 17.
 */
export const LONG_ROWS = [
    [10.0, 9.0, 9.5], [10.5, 9.5, 10.0], [11.0, 10.0, 10.5], [10.8, 10.0, 10.2], [10.6, 9.8, 10.0],
    [10.4, 9.6, 9.8], [10.0, 9.0, 9.2], [10.1, 9.4, 10.0], [10.6, 9.9, 10.5], [11.8, 10.4, 11.6],
    [11.4, 10.9, 11.0], [11.0, 10.4, 10.5], [10.9, 10.5, 10.8], [10.6, 10.1, 10.2], [10.4, 9.95, 10.0],
    [10.6, 10.0, 10.3], [10.3, 9.9, 10.0], [10.9, 10.1, 10.8],
] as const;
