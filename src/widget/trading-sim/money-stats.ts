// The Statistics view's figures: closed trades in money, in R or in percent of the start
// balance, and the plain-language lessons they support. Pure — no DOM.
import type { LinePoint } from '@luxalgo/vela-ui/line-chart';
import type { Account } from './account';
import { feesOf, moneyFields, netPnl } from './money';
import type { SimTrade, TradeSide } from './sim-engine';
import { computeStats } from './sim-stats';
import { PER_TRADE_BARS } from './sim-stats-model';

/** Fewer trades than this say little. */
const FEW_TRADES = 20;
/** The fewest trades on each side before one side is called better. */
const SIDE_SAMPLE = 5;

export type StatsUnit = 'usd' | 'r' | 'percent';

export interface StatsSource {
    trades: readonly SimTrade[];
    netOf(t: SimTrade): { value: number; estimated: boolean };
    /** The account these trades are the whole history of; null when they are not one account's. */
    account: Account | null;
}

/** `net`, the averages, the falls, the curve and the sides read in the chosen unit; balances, fees and gross profit are USD. */
export interface MoneyStats {
    count: number;
    /** Trades whose money is assumed, as they have no size. */
    estimated: number;
    net: number;
    netPercent: number | null;
    start: number | null;
    current: number | null;
    wins: number;
    losses: number;
    breakeven: number;
    winRate: number;
    avgWin: number | null;
    avgLoss: number | null;
    /** Largest fall from a peak (≥ 0). */
    drawdown: number;
    /** The largest fall in money, as a share of the start balance. */
    drawdownPercent: number | null;
    losingStreak: number;
    curve: LinePoint[];
    /** The newest trades only. */
    perTrade: Array<{ n: number; value: number; estimated: boolean }>;
    fees: number;
    grossProfit: number;
    liquidations: number;
    /** The worst single result (≤ 0). */
    largestLoss: number;
    avgLeverage: number | null;
    sides: Record<TradeSide, { count: number; net: number }>;
}

export type Lesson =
    | { kind: 'profit-low-winrate' | 'profit-high-winrate' | 'loss-low-winrate' | 'loss-high-winrate' }
    | { kind: 'fees'; share: number }
    | { kind: 'side'; better: TradeSide }
    | { kind: 'liquidations' | 'few-trades' | 'estimated'; count: number };

const average = (values: readonly number[]): number | null => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

/** What a trade with a size paid in fees and made before them; null for one without. */
function costsOf(t: SimTrade): { fees: number; gross: number; leverage: number } | null {
    const money = moneyFields(t);
    if (!money || t.exit === undefined) return null;
    const { notional, leverage, feeRate } = money;
    // A liquidation takes the margin: only the fee of getting in is charged.
    if (t.liquidated) return { fees: (feeRate / 100) * notional, gross: 0, leverage };
    const fees = feesOf(notional, feeRate, t.entry, t.exit);
    return { fees, gross: netPnl({ side: t.side, entry: t.entry, notional, feeRate }, t.exit) + fees, leverage };
}

export function computeMoneyStats(source: StatsSource, unit: StatsUnit): MoneyStats {
    const start = source.account?.startBalance ?? null;
    // Percent is a share of one account's start balance: without one, money is shown.
    const shown: StatsUnit = unit === 'percent' && start === null ? 'usd' : unit;
    const ordered = [...source.trades].sort((a, b) => (a.closeTime ?? 0) - (b.closeTime ?? 0));
    const byPrice = computeStats(ordered); // wins and losses follow price, whatever the fees did
    const rows = ordered.map((trade, i) => {
        const { value: usd, estimated } = source.netOf(trade);
        const r = byPrice.perTrade[i]!.r;
        const value = shown === 'r' ? r : shown === 'percent' ? (usd / start!) * 100 : usd;
        return { trade, usd, r, value, estimated };
    });

    const base = shown === 'usd' ? (start ?? 0) : 0;
    const curve: LinePoint[] = [{ x: 0, y: base }];
    let net = 0;
    let peak = 0;
    let drawdown = 0;
    let usdNet = 0;
    let usdPeak = 0;
    let usdDrawdown = 0;
    let fees = 0;
    let grossProfit = 0;
    const leverages: number[] = [];
    const sides: MoneyStats['sides'] = { long: { count: 0, net: 0 }, short: { count: 0, net: 0 } };
    rows.forEach(({ trade, usd, value }, i) => {
        net += value;
        peak = Math.max(peak, net);
        drawdown = Math.max(drawdown, peak - net);
        usdNet += usd;
        usdPeak = Math.max(usdPeak, usdNet);
        usdDrawdown = Math.max(usdDrawdown, usdPeak - usdNet);
        curve.push({ x: i + 1, y: base + net });
        sides[trade.side].count += 1;
        sides[trade.side].net += value;
        const costs = costsOf(trade);
        if (!costs) return;
        fees += costs.fees;
        grossProfit += Math.max(0, costs.gross);
        leverages.push(costs.leverage);
    });

    const share = (usd: number): number | null => (start === null ? null : (usd / start) * 100);
    return {
        count: rows.length,
        estimated: rows.filter((row) => row.estimated).length,
        net,
        netPercent: share(usdNet),
        start,
        current: start === null ? null : start + usdNet,
        wins: byPrice.wins,
        losses: byPrice.losses,
        breakeven: byPrice.breakeven,
        winRate: byPrice.winRate,
        avgWin: average(rows.filter((row) => row.r > 1e-9).map((row) => row.value)),
        avgLoss: average(rows.filter((row) => row.r < -1e-9).map((row) => row.value)),
        drawdown,
        drawdownPercent: share(usdDrawdown),
        losingStreak: byPrice.longestLosingStreak,
        curve,
        perTrade: rows.map((row, i) => ({ n: i + 1, value: row.value, estimated: row.estimated })).slice(-PER_TRADE_BARS),
        fees,
        grossProfit,
        liquidations: ordered.filter((t) => t.liquidated).length,
        largestLoss: rows.reduce((worst, row) => Math.min(worst, row.value), 0),
        avgLeverage: average(leverages),
        sides,
    };
}

/** What the figures say, in the order the view tells it. */
export function lessonsOf(stats: MoneyStats): Lesson[] {
    const { net, winRate, fees, grossProfit, liquidations, count, estimated } = stats;
    const { long, short } = stats.sides;
    const lessons: Lesson[] = [];
    if (Math.abs(net) > 1e-9) lessons.push({ kind: `${net > 0 ? 'profit' : 'loss'}-${winRate >= 0.5 ? 'high' : 'low'}-winrate` });
    if (grossProfit > 0 && fees * 10 >= grossProfit) lessons.push({ kind: 'fees', share: fees / grossProfit });
    if (long.count >= SIDE_SAMPLE && short.count >= SIDE_SAMPLE && Math.abs(long.net - short.net) > 1e-9) {
        lessons.push({ kind: 'side', better: long.net > short.net ? 'long' : 'short' });
    }
    if (liquidations > 0) lessons.push({ kind: 'liquidations', count: liquidations });
    if (count < FEW_TRADES) lessons.push({ kind: 'few-trades', count });
    if (estimated > 0) lessons.push({ kind: 'estimated', count: estimated });
    return lessons;
}
