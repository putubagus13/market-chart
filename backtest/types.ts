// Shared shapes of the LPOI rule backtest (see docs/superpowers/specs/2026-12-01-lpoi-backtest-design.md).

export type Style = 'scalping' | 'intraday' | 'swing' | 'position';
export type Split = 'IS' | 'OOS';

/** One closed candle; `time` is its open time in epoch ms (UTC). */
export interface Bar {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
}

export interface SeriesMeta {
    symbol: string;
    tf: string;
    source: 'futures' | 'spot';
    /** Volume-0 candles removed. */
    dropped: number;
    /** Steps between consecutive candles longer than one interval. */
    gaps: number;
    /** Open time of the first / last candle (NaN when empty). */
    first: number;
    last: number;
}

export interface Series {
    meta: SeriesMeta;
    bars: Bar[];
}

export interface FundingPoint {
    time: number;
    rate: number;
}
