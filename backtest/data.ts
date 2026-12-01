// Candles and funding for the backtest: downloaded month by month through the chart's own Binance
// provider, cached on disk, and cleaned (spec §1, rulings R3–R5).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { BinanceProvider } from '../src/data/providers/binance/BinanceProvider';
import { timeframeToMs } from '../src/data/timeframe';
import type { Bar, FundingPoint, Series } from './types';

export interface BarSource {
    getBars(ticker: string, tf: string, range: { from: number; to: number }): Promise<Bar[]>;
}

export interface LoadOptions {
    /** Read the cache only; never touch the network. */
    offline?: boolean;
    sleep?: (ms: number) => Promise<void>;
    /** Use this market instead of choosing one (an HTF series follows its chart series). */
    source?: 'futures' | 'spot';
    /** The current time (tests); candles that have not closed by then are dropped. */
    now?: number;
}

const DAY_MS = 86_400_000;
/** Spot must cover this much more of the period than futures before it is preferred (R4). */
const SPOT_LEAD_MS = 30 * DAY_MS;
/** Pause between network requests. */
const THROTTLE_MS = 250;
/** Waits before each retry of an empty window (R3). */
const RETRY_MS = [2000, 4000, 8000];
/** Candles aimed for per request window. */
const WINDOW_BARS = 1000;

const realSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function readJson<T>(path: string): T | undefined {
    return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : undefined;
}

function writeJson(path: string, value: unknown): void {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(value));
}

/** Sort, de-duplicate, drop volume-0 candles and count interval gaps (R5). */
export function cleanBars(raw: Bar[], tfMs: number): { bars: Bar[]; dropped: number; gaps: number } {
    const sorted = [...raw].sort((a, b) => a.time - b.time).filter((b, i, a) => i === 0 || b.time !== a[i - 1]!.time);
    let gaps = 0;
    for (let i = 1; i < sorted.length; i++) if (sorted[i]!.time - sorted[i - 1]!.time > tfMs) gaps++;
    const bars = sorted.filter((b) => b.volume > 0);
    return { bars, dropped: sorted.length - bars.length, gaps };
}

/** Windows of `months` calendar months covering [from, to]. */
function monthWindows(from: number, to: number, months: number): Array<{ key: string; from: number; to: number }> {
    const out: Array<{ key: string; from: number; to: number }> = [];
    const d = new Date(from);
    let y = d.getUTCFullYear();
    let m = d.getUTCMonth();
    for (;;) {
        const start = Date.UTC(y, m, 1);
        if (start > to) break;
        const next = Date.UTC(y, m + months, 1);
        out.push({ key: `${y}-${String(m + 1).padStart(2, '0')}_${months}m`, from: Math.max(start, from), to: Math.min(next - 1, to) });
        m += months;
        y += Math.floor(m / 12);
        m %= 12;
    }
    return out;
}

/**
 * The candles of `symbol` on `tf` over `period`: futures (`<symbol>.P`) unless spot covers at least 30 more
 * days of the period (R4), one month per request, each month cached under `cacheDir`.
 */
export async function loadSeries(
    src: BarSource,
    symbol: string,
    tf: string,
    period: { from: number; to: number },
    cacheDir: string,
    opts: LoadOptions = {},
): Promise<Series> {
    const sleep = opts.sleep ?? realSleep;
    const now = opts.now ?? Date.now();
    const call = async (ticker: string, t: string, range: { from: number; to: number }): Promise<Bar[]> => {
        if (opts.offline) throw new Error(`offline: ${ticker} ${t} is not cached`);
        await sleep(THROTTLE_MS);
        return src.getBars(ticker, t, range);
    };

    // Where each market's data starts inside the period (daily probe, cached).
    const probePath = join(cacheDir, 'probe', `${symbol}_${period.from}_${period.to}.json`);
    let probe = readJson<{ futures: number | null; spot: number | null }>(probePath);
    if (!probe) {
        // getBars fails soft ([]), so an empty answer is retried before it is believed (R3).
        const first = async (ticker: string): Promise<number | null> => {
            let bars = await call(ticker, 'D', period);
            for (let i = 0; bars.length === 0 && i < RETRY_MS.length; i++) {
                await sleep(RETRY_MS[i]!);
                bars = await call(ticker, 'D', period);
            }
            return bars[0]?.time ?? null;
        };
        probe = { futures: await first(`${symbol}.P`), spot: await first(symbol) };
        // A market can be absent (a spot-only coin); both absent means the network failed — ask again next run.
        if (probe.futures !== null || probe.spot !== null) writeJson(probePath, probe);
        else console.warn(`  ${symbol}: neither futures nor spot answered; not cached`);
    }
    const useSpot = opts.source
        ? opts.source === 'spot'
        : probe.futures === null || (probe.spot !== null && probe.futures - probe.spot >= SPOT_LEAD_MS);
    const source = useSpot ? 'spot' : 'futures';
    const ticker = useSpot ? symbol : `${symbol}.P`;
    const start = useSpot ? probe.spot : probe.futures;

    const tfMs = timeframeToMs(tf);
    // About WINDOW_BARS candles per request window, never less than a month.
    const months = Math.max(1, Math.floor((WINDOW_BARS * tfMs) / (31 * DAY_MS)));
    const raw: Bar[] = [];
    if (start !== null) {
        for (const w of monthWindows(Math.max(period.from, start), period.to, months)) {
            const path = join(cacheDir, 'klines', ticker, tf, `${w.key}.json`);
            let bars = readJson<Bar[]>(path);
            if (!bars) {
                if (opts.offline) bars = [];
                else {
                    const fetchWindow = async (): Promise<Bar[]> => (await call(ticker, tf, w)).filter((b) => b.time + tfMs <= now);
                    bars = await fetchWindow();
                    for (let i = 0; bars.length === 0 && i < RETRY_MS.length; i++) {
                        await sleep(RETRY_MS[i]!);
                        bars = await fetchWindow();
                    }
                    // Cache only non-empty windows whose range has ended, so a failed one is fetched again next run.
                    if (bars.length > 0 && w.to < now) writeJson(path, bars);
                }
            }
            raw.push(...bars);
        }
    }
    const inPeriod = raw.filter((b) => b.time >= period.from && b.time <= period.to);
    const { bars, dropped, gaps } = cleanBars(inPeriod, tfMs);
    return {
        meta: { symbol, tf, source, dropped, gaps, first: bars[0]?.time ?? NaN, last: bars[bars.length - 1]?.time ?? NaN },
        bars,
    };
}

const FUNDING_URL = 'https://fapi.binance.com/fapi/v1/fundingRate';

async function fetchJsonDefault(url: string): Promise<unknown> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return res.json();
}

/** Historical funding rates of the USDⓈ-M perpetual `symbol` over `period`, paginated and cached. */
export async function loadFunding(
    symbol: string,
    period: { from: number; to: number },
    cacheDir: string,
    fetchJson: (url: string) => Promise<unknown> = fetchJsonDefault,
): Promise<FundingPoint[]> {
    const path = join(cacheDir, 'funding', `${symbol}_${period.from}_${period.to}.json`);
    const cached = readJson<FundingPoint[]>(path);
    if (cached) return cached;
    const out: FundingPoint[] = [];
    let cursor = period.from;
    for (;;) {
        const url = `${FUNDING_URL}?symbol=${symbol}&startTime=${cursor}&endTime=${period.to}&limit=1000`;
        const chunk = (await fetchJson(url)) as Array<{ fundingTime: number; fundingRate: string }>;
        if (!Array.isArray(chunk) || chunk.length === 0) break;
        for (const r of chunk) out.push({ time: Number(r.fundingTime), rate: Number(r.fundingRate) });
        cursor = Number(chunk[chunk.length - 1]!.fundingTime) + 1;
        if (chunk.length < 1000) break;
        await realSleep(THROTTLE_MS);
    }
    out.sort((a, b) => a.time - b.time);
    writeJson(path, out);
    return out;
}

/** The chart's Binance provider as a bar source. */
export function binanceSource(): BarSource {
    const provider = new BinanceProvider();
    return {
        async getBars(ticker, tf, range) {
            const bars = await provider.getBars(ticker, tf, range);
            return bars.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume ?? 0 }));
        },
    };
}
