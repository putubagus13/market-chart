// Statistics over backtest trades (spec §6, §7, §9.2; rulings R14, R19, R21). All figures in R after costs.
import { mulberry32, percentile } from './rng';
import type { TradeRow } from './variants';

export interface Summary {
    trades: number;
    /** Share of trades with `rNet > 0` (R14). */
    winRate: number;
    avgWinR: number;
    avgLossR: number;
    expectancyR: number;
    ci95?: { expectancy: [number, number]; winRate: [number, number] };
    /** Gross wins over gross losses; Infinity with no losses. */
    profitFactor: number;
    maxDdR: number;
    avgBarsHeld: number;
    /** Missed orders over filled + missed. */
    missedPct: number;
    tp1Rate: number;
    breakevens: number;
}

const mean = (xs: readonly number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** Filled trades in exit order (ties by symbol, then born time). */
export function filledInExitOrder(rows: readonly TradeRow[]): TradeRow[] {
    return rows
        .filter((r) => r.rNet !== undefined)
        .sort((a, b) => a.exitTime! - b.exitTime! || (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0) || a.bornTime - b.bornTime);
}

export function summarize(rows: readonly TradeRow[]): Summary {
    const filled = filledInExitOrder(rows);
    const r = filled.map((t) => t.rNet!);
    const wins = r.filter((x) => x > 0);
    const losses = r.filter((x) => x <= 0);
    const grossWin = wins.reduce((a, b) => a + b, 0);
    const grossLoss = -losses.reduce((a, b) => a + b, 0);
    let cum = 0;
    let peak = 0;
    let maxDd = 0;
    for (const x of r) {
        cum += x;
        peak = Math.max(peak, cum);
        maxDd = Math.max(maxDd, peak - cum);
    }
    const missed = rows.length - filled.length;
    return {
        trades: filled.length,
        winRate: filled.length ? wins.length / filled.length : 0,
        avgWinR: mean(wins),
        avgLossR: mean(losses),
        expectancyR: mean(r),
        profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0,
        maxDdR: maxDd,
        avgBarsHeld: mean(filled.map((t) => t.barsHeld!)),
        missedPct: rows.length ? missed / rows.length : 0,
        tp1Rate: filled.length ? filled.filter((t) => t.tp1Hit).length / filled.length : 0,
        breakevens: filled.filter((t) => t.exitReason === 'be').length,
    };
}

/** 95 % percentile bootstrap intervals for expectancy and win rate; undefined with no trades. */
export function bootstrapCI(rows: readonly TradeRow[], iters = 5000, seed = 42): Summary['ci95'] {
    const r = filledInExitOrder(rows).map((t) => t.rNet!);
    if (r.length === 0) return undefined;
    const rnd = mulberry32(seed);
    const exp: number[] = [];
    const wr: number[] = [];
    for (let k = 0; k < iters; k++) {
        let sum = 0;
        let w = 0;
        for (let i = 0; i < r.length; i++) {
            const x = r[Math.floor(rnd() * r.length)]!;
            sum += x;
            if (x > 0) w++;
        }
        exp.push(sum / r.length);
        wr.push(w / r.length);
    }
    return { expectancy: [percentile(exp, 0.025), percentile(exp, 0.975)], winRate: [percentile(wr, 0.025), percentile(wr, 0.975)] };
}

/** Expectancy once the symbol with the largest summed R is removed (§7); NaN when nothing is left. */
export function withoutTopSymbol(rows: readonly TradeRow[]): { symbol: string; expectancyR: number } {
    const filled = filledInExitOrder(rows);
    const sums = new Map<string, number>();
    for (const t of filled) sums.set(t.symbol, (sums.get(t.symbol) ?? 0) + t.rNet!);
    let top = '';
    let best = -Infinity;
    for (const [symbol, sum] of [...sums].sort(([a], [b]) => (a < b ? -1 : 1))) {
        if (sum > best) {
            best = sum;
            top = symbol;
        }
    }
    const rest = filled.filter((t) => t.symbol !== top).map((t) => t.rNet!);
    return { symbol: top, expectancyR: rest.length ? mean(rest) : NaN };
}

/** Account value after each trade, risking `riskPct` of equity per trade (R19). */
export function equityCurve(rows: readonly TradeRow[], riskPct = 0.01): number[] {
    let eq = 1;
    return filledInExitOrder(rows).map((t) => (eq *= 1 + riskPct * t.rNet!));
}
