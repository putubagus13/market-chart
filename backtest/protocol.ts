// The backtest protocol for one style (spec §6–§7): every variant and ablation on in-sample data, at most three
// candidates chosen there, those candidates plus the main rule set run once out of sample, and the pass checks.
import type { StyleConfig } from './config';
import { bootstrapCI, equityCurve, summarize, withoutTopSymbol, type Summary } from './metrics';
import { runPlacebo, type PlaceboResult } from './placebo';
import type { Setup } from './setups';
import type { SeriesMeta, Style } from './types';
import { MAIN, ablations, grid, runVariant, setupKey, type SymbolInput, type TradeRow, type Variant } from './variants';

const DAY_MS = 86_400_000;
/** A period counts as available when some series starts within this of its start. */
const AVAILABLE_WITHIN_MS = 30 * DAY_MS;

export type OosStatus = 'ranked' | 'insufficient' | 'indicative';

export interface OosResult extends Summary {
    status: OosStatus;
    passes: boolean;
    reasons: string[];
    withoutTop: { symbol: string; expectancyR: number };
}

export interface StyleResult {
    style: Style;
    meta: SeriesMeta[];
    /** Symbols left out, with why. */
    dropped: string[];
    oosShift?: { from: number; to: number };
    is: Record<string, Summary>;
    ablation: Record<string, Summary>;
    candidates: string[];
    oos: Record<string, OosResult>;
    placebo: Array<PlaceboResult & { variant: string }>;
    /** Main rule set on IS + OOS, plus every other OOS variant's OOS trades. */
    rows: TradeRow[];
    /** The OOS variant whose equity curve is drawn. */
    best: string;
    equity: number[];
}

/** The style's OOS start, moved to 65 % of the available span when the period's data is unavailable (spec §1). */
export function effectiveOosFrom(meta: readonly SeriesMeta[], style: StyleConfig): { oosFrom: number; shifted: boolean } {
    const live = meta.filter((m) => Number.isFinite(m.first));
    if (live.length === 0 || live.some((m) => m.first <= style.period.from + AVAILABLE_WITHIN_MS)) return { oosFrom: style.oosFrom, shifted: false };
    const start = Math.min(...live.map((m) => m.first));
    const end = Math.max(...live.map((m) => m.last));
    return { oosFrom: Math.round(start + 0.65 * (end - start)), shifted: true };
}

/** Why an OOS result fails §7; empty when it passes. */
export function passReasons(s: Summary, status: OosStatus, beatsPlacebo: boolean, withoutTop: { symbol: string; expectancyR: number }): string[] {
    if (status === 'insufficient') return ['insufficient sample'];
    const out: string[] = [];
    if (!(s.expectancyR > 0.1)) out.push('expectancy ≤ 0.10R');
    if (!(s.ci95 && s.ci95.expectancy[0] > 0)) out.push('expectancy CI lower bound ≤ 0');
    if (!(s.profitFactor > 1.2)) out.push('profit factor ≤ 1.2');
    if (!(s.maxDdR < 20)) out.push('max drawdown ≥ 20R');
    if (!beatsPlacebo) out.push('does not beat the placebo');
    if (!(withoutTop.expectancyR > 0)) out.push(`expectancy ≤ 0 without ${withoutTop.symbol || 'its top symbol'}`);
    return out;
}

export function runStyle(inputs: SymbolInput[], style: StyleConfig, extra: Pick<StyleResult, 'dropped' | 'oosShift'> = { dropped: [] }): StyleResult {
    const setupsByKey = new Map<string, Setup>();
    for (const i of inputs) for (const s of i.setups) setupsByKey.set(setupKey(s), s);
    const bySymbol = new Map(inputs.map((i) => [i.series.meta.symbol, i] as [string, SymbolInput]));

    const is: Record<string, Summary> = {};
    const variants = grid();
    for (const v of variants) is[v.id] = summarize(runVariant(inputs, style, v, 'IS'));
    const ablation: Record<string, Summary> = {};
    for (const v of ablations()) ablation[v.id] = summarize(runVariant(inputs, style, v, 'IS'));

    const candidates = variants
        .filter((v) => is[v.id]!.trades >= style.minTrades.is)
        .sort((a, b) => is[b.id]!.expectancyR - is[a.id]!.expectancyR || (a.id < b.id ? -1 : 1))
        .slice(0, 3)
        .map((v) => v.id);
    const oosVariants: Variant[] = [...candidates.map((id) => variants.find((v) => v.id === id)!), ...(candidates.includes(MAIN.id) ? [] : [MAIN])];

    const oos: Record<string, OosResult> = {};
    const placebo: StyleResult['placebo'] = [];
    const rows: TradeRow[] = [];
    const mainIs = runVariant(inputs, style, MAIN, 'IS');
    rows.push(...mainIs);
    placebo.push(...runPlacebo(mainIs, setupsByKey, bySymbol, style, MAIN).map((p) => ({ ...p, variant: MAIN.id })));
    for (const v of oosVariants) {
        const r = runVariant(inputs, style, v, 'OOS');
        rows.push(...r);
        const s: Summary = { ...summarize(r), ci95: bootstrapCI(r) };
        const status: OosStatus = s.trades < style.minTrades.oos ? 'insufficient' : style.style === 'position' && s.trades < 40 ? 'indicative' : 'ranked';
        const pl = runPlacebo(r, setupsByKey, bySymbol, style, v).map((p) => ({ ...p, variant: v.id }));
        placebo.push(...pl);
        const withoutTop = withoutTopSymbol(r);
        const reasons = passReasons(s, status, pl.find((p) => p.split === 'OOS')?.beats ?? false, withoutTop);
        oos[v.id] = { ...s, status, passes: reasons.length === 0, reasons, withoutTop };
    }

    const ranked = Object.entries(oos).filter(([, o]) => o.status !== 'insufficient');
    const best = ranked.sort(([a, x], [b, y]) => y.expectancyR - x.expectancyR || (a < b ? -1 : 1))[0]?.[0] ?? MAIN.id;
    const sortRows = (a: TradeRow, b: TradeRow): number =>
        (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0) || a.bornTime - b.bornTime || (a.variant < b.variant ? -1 : a.variant > b.variant ? 1 : 0);
    return {
        style: style.style,
        meta: inputs.map((i) => i.series.meta),
        ...extra,
        is,
        ablation,
        candidates,
        oos,
        placebo,
        rows: rows.sort(sortRows),
        best,
        equity: equityCurve(rows.filter((r) => r.variant === best && r.split === 'OOS')),
    };
}
