// Backtest setups: the POIs the engine creates on one symbol, each with what was known at its birth,
// and the spec's setup filters (§3.1, §4, rulings R7–R8).
import { LiquidityPOIEngine, createHtfBias, type POI } from '../src/core/native-indicators/liquidity-poi/engine';
import { timeframeToMs } from '../src/data/timeframe';
import type { StyleConfig } from './config';
import type { Bar, Series, Split } from './types';

export interface Setup {
    symbol: string;
    /** The POI as the engine created it. */
    poi: POI;
    /** The POI at its first tap, when it was tapped (inducement is final there). */
    tapped?: POI;
    bornIndex: number;
    /** ATR on the born bar. */
    atr: number;
    /** Close of the born bar. */
    bornClose: number;
    split: Split;
}

export type FilterVariant = 'main' | 'inducement' | 'tierA' | 'noHtf';
export type Ablation = 'sweep' | 'htf' | 'pd' | 'rr' | 'structure' | 'session';

/** One continuous engine run over `series` (R7); POIs born in the warm-up (2 × swingLen bars) are dropped. */
export function collectSetups(series: Series, htf: Bar[], style: StyleConfig): Setup[] {
    const ltfMs = timeframeToMs(style.tf);
    const htfBiasAt = htf.length > 0 ? createHtfBias(htf, timeframeToMs(style.htf), ltfMs) : undefined;
    const eng = new LiquidityPOIEngine({ ...style.engine, htfBiasAt });
    const warmup = 2 * eng.cfg.swingLen;
    const byId = new Map<number, Setup>();
    const out: Setup[] = [];
    const { bars } = series;
    for (let i = 0; i < bars.length; i++) {
        const bar = bars[i]!;
        const events = eng.update(bar);
        for (const e of events) {
            if (e.type === 'poi_created') {
                const s: Setup = {
                    symbol: series.meta.symbol,
                    poi: e.poi,
                    bornIndex: i,
                    atr: eng.snapshot().atr,
                    bornClose: bar.close,
                    split: bar.time >= style.oosFrom ? 'OOS' : 'IS',
                };
                byId.set(e.poi.id, s);
                if (i >= warmup) out.push(s);
            } else if (e.type === 'poi_tapped') {
                const s = byId.get(e.poi.id);
                if (s && !s.tapped) s.tapped = e.poi;
            }
        }
    }
    return out;
}

/** The proximal entry and the §3.3 stop of a setup. */
export function entryAndStop(s: Setup): { entry: number; stop: number } {
    const { poi } = s;
    return poi.dir === 1 ? { entry: poi.top, stop: poi.bottom - 0.1 * s.atr } : { entry: poi.bottom, stop: poi.top + 0.1 * s.atr };
}

/** Whether a setup passes the style's filters under a filter variant, with at most one filter ablated. */
export function passesFilters(s: Setup, style: StyleConfig, filter: FilterVariant, ablate?: Ablation): boolean {
    const f = style.filters;
    const { poi } = s;
    const b = poi.breakdown;
    if (poi.score < (filter === 'tierA' ? Math.max(80, f.score) : f.score)) return false;
    if (ablate !== 'sweep' && b.sweep < f.sweep) return false;
    if (ablate !== 'htf' && filter !== 'noHtf' && b.htf !== 10) return false;
    if (ablate !== 'pd' && !(b.premiumDiscount > 0)) return false;
    if (ablate !== 'rr' && !(poi.rr !== undefined && poi.rr >= 2)) return false;
    if (ablate !== 'structure' && f.structure !== undefined && b.structure < f.structure) return false;
    if (ablate !== 'session' && f.session !== undefined && b.session !== f.session) return false;
    if (f.minRiskPct !== undefined) {
        const { entry, stop } = entryAndStop(s);
        if (Math.abs(entry - stop) / entry < f.minRiskPct) return false;
    }
    if (filter === 'inducement' && s.tapped?.breakdown.inducement !== 5) return false;
    return true;
}
