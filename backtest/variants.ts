// The backtest's rule variants (spec §4) and the runner that trades one variant over many symbols with one
// position per symbol (spec §3.6, R18).
import type { ScoreBreakdown } from '../src/core/native-indicators/liquidity-poi/engine';
import type { StyleConfig } from './config';
import { passesFilters, type Ablation, type FilterVariant, type Setup } from './setups';
import { buildPlan, simulateTrade, type CostModel, type EntryVariant, type ExitReason, type ExitVariant } from './simulate';
import type { Series, Split } from './types';

export interface Variant {
    id: string;
    entry: EntryVariant;
    exit: ExitVariant;
    filter: FilterVariant;
    ablate?: Ablation;
}

const variantId = (entry: EntryVariant, exit: ExitVariant, filter: FilterVariant): string => `E:${entry}|X:${exit}|F:${filter}`;

export const MAIN: Variant = { id: variantId('proximal', 'main', 'main'), entry: 'proximal', exit: 'main', filter: 'main' };

/** The 24 combinations of §4, the main rule set first. */
export function grid(): Variant[] {
    const out: Variant[] = [];
    for (const entry of ['proximal', 'ce'] as const)
        for (const exit of ['main', 'full2r', 'fullTarget'] as const)
            for (const filter of ['main', 'inducement', 'tierA', 'noHtf'] as const) out.push({ id: variantId(entry, exit, filter), entry, exit, filter });
    return out;
}

/** The main rule set with one filter removed at a time (§4). */
export function ablations(): Variant[] {
    return (['sweep', 'htf', 'pd', 'rr', 'structure', 'session'] as const).map((ablate) => ({ ...MAIN, id: `ablate:${ablate}`, ablate }));
}

export interface SymbolInput {
    series: Series;
    setups: Setup[];
    costs: CostModel;
}

/** One row of `trades_<style>.csv`: a filled trade, or an order the price ran away from ("missed"). */
export interface TradeRow {
    symbol: string;
    tf: string;
    variant: string;
    /** `<symbol>#<poiId>`: finds the setup again (placebo). */
    setupKey: string;
    dir: 1 | -1;
    poiId: number;
    score: number;
    breakdown: ScoreBreakdown;
    bornTime: number;
    entryTime?: number;
    entry: number;
    stop: number;
    tp1: number;
    target?: number;
    exitTime?: number;
    exitPrice?: number;
    exitReason: ExitReason | 'missed';
    rGross?: number;
    feesR?: number;
    rNet?: number;
    barsHeld?: number;
    tp1Hit?: boolean;
    split: Split;
}

export const setupKey = (s: Setup): string => `${s.symbol}#${s.poi.id}`;

/** Trade variant `v` on every symbol; rows sorted by (symbol, born time). */
export function runVariant(inputs: SymbolInput[], style: StyleConfig, v: Variant, split?: Split): TradeRow[] {
    const out: TradeRow[] = [];
    for (const { series, setups, costs } of inputs) {
        const { bars } = series;
        const filled: Array<{ row: TradeRow; entryIndex: number; exitIndex: number; bornIndex: number }> = [];
        const missed: Array<{ row: TradeRow; bornIndex: number }> = [];
        for (const s of setups) {
            if (split && s.split !== split) continue;
            if (!passesFilters(s, style, v.filter, v.ablate)) continue;
            const plan = buildPlan(s, style, v.entry, v.exit);
            const r = simulateTrade(bars, plan, costs);
            if (r.kind === 'cancelled') continue;
            const base: TradeRow = {
                symbol: s.symbol,
                tf: series.meta.tf,
                variant: v.id,
                setupKey: setupKey(s),
                dir: s.poi.dir,
                poiId: s.poi.id,
                score: s.poi.score,
                breakdown: s.poi.breakdown,
                bornTime: bars[s.bornIndex]!.time,
                entry: plan.entry,
                stop: plan.stop,
                tp1: plan.legs[0]!.price,
                ...(s.poi.target !== undefined ? { target: s.poi.target } : {}),
                exitReason: 'missed',
                split: s.split,
            };
            if (r.kind !== 'filled') {
                missed.push({ row: base, bornIndex: s.bornIndex });
                continue;
            }
            filled.push({
                row: {
                    ...base,
                    entryTime: bars[r.entryIndex]!.time,
                    entry: r.entryPrice,
                    exitTime: bars[r.exitIndex]!.time,
                    exitPrice: r.exitPrice,
                    exitReason: r.exitReason,
                    rGross: r.rGross,
                    feesR: r.feesR,
                    rNet: r.rNet,
                    barsHeld: r.barsHeld,
                    tp1Hit: r.tp1Hit,
                },
                entryIndex: r.entryIndex,
                exitIndex: r.exitIndex,
                bornIndex: s.bornIndex,
            });
        }
        // One position per symbol: accept in fill order, skipping a fill while an accepted trade is open (R18).
        filled.sort((a, b) => a.entryIndex - b.entryIndex || a.bornIndex - b.bornIndex);
        const spans: Array<[number, number]> = [];
        let lastExit = -1;
        for (const t of filled) {
            if (t.entryIndex <= lastExit) continue;
            out.push(t.row);
            spans.push([t.entryIndex, t.exitIndex]);
            lastExit = t.exitIndex;
        }
        // A missed order born while a position was open was never placed.
        for (const m of missed) if (!spans.some(([a, b]) => m.bornIndex >= a && m.bornIndex <= b)) out.push(m.row);
    }
    return out.sort((a, b) => (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0) || a.bornTime - b.bornTime || a.poiId - b.poiId);
}
