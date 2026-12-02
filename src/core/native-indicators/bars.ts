import type { OHLCV } from '../model/ohlcv';

/** Whether two bars are the same bar with the same prices (a price style re-derives them all). */
export const sameBar = (a: OHLCV | undefined, b: OHLCV | null): boolean =>
    !!a && !!b && a.time === b.time && a.open === b.open && a.high === b.high && a.low === b.low && a.close === b.close;
