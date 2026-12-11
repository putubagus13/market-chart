// What the order being written would cost and pay, and what stands in its way. Pure.
import type { Account, AccountState } from './account';
import { MAX_LEVERAGE, feesOf, isLeverage, liquidationPrice, marginOf, maxLeverageForStop, netPnl, sizeNotional, type SizeMode } from './money';
import { adverseLevel, plannedRR, validLevels, type TradeSide } from './sim-engine';

/** How the ticket was last sized: what the amount means, the amount, and the leverage. */
export interface TicketPrefs {
    mode: SizeMode;
    amount: number;
    leverage: number;
}

export interface TicketLevels {
    side: TradeSide;
    entry: number;
    sl: number;
    tp: number;
}

export type TicketWarning =
    | { kind: 'levels' }
    | { kind: 'amount' }
    /** `fix` names the account setting that can bring the balance back. */
    | { kind: 'no-balance'; fix: 'startBalance' | 'estimateRisk' }
    | { kind: 'margin'; fixLeverage?: number; fixAmount?: number }
    | { kind: 'liquidation'; fixLeverage: number };

export interface TicketQuote {
    notional: number;
    margin: number;
    /** Null at 1x. */
    liqPrice: number | null;
    /** Where the position leaves against itself: the stop, or the liquidation price before it. */
    stopPrice: number;
    stopNet: number;
    stopLiquidates: boolean;
    targetNet: number;
    /** The fees of both sides at the entry price. */
    fees: number;
    stopPct: number;
    targetPct: number;
    targetR: number;
    warnings: TicketWarning[];
    canPlace: boolean;
}

const DEFAULT_LEVERAGE = 10;
const MAX_AMOUNT = 1e9;
const MODES: ReadonlySet<string> = new Set<SizeMode>(['margin', 'riskPct', 'riskUsd']);

export function defaultPrefs(account: Account): TicketPrefs {
    return { mode: 'riskUsd', amount: account.startBalance / 100, leverage: DEFAULT_LEVERAGE };
}

/** Saved prefs (untrusted), or undefined when they cannot be used. */
export function cleanPrefs(raw: unknown): TicketPrefs | undefined {
    if (typeof raw !== 'object' || raw === null) return undefined;
    const { mode, amount, leverage } = raw as Record<string, unknown>;
    if (typeof mode !== 'string' || !MODES.has(mode)) return undefined;
    if (!Number.isFinite(amount) || (amount as number) <= 0 || (amount as number) > MAX_AMOUNT || !isLeverage(leverage)) return undefined;
    return { mode: mode as SizeMode, amount: amount as number, leverage };
}

export function quoteTicket(levels: TicketLevels, prefs: TicketPrefs, account: Account, state: AccountState): TicketQuote {
    const { side, entry, sl, tp } = levels;
    const { mode, amount, leverage } = prefs;
    const { feeRate } = account;
    const noBalance = !(state.balance > 0);
    const sound = validLevels(levels);
    const notional = sizeNotional({ mode, amount, leverage, entry, stop: sl, feeRate, balance: state.balance }) ?? 0;
    const margin = notional ? marginOf(notional, leverage) : 0;
    const adverse = adverseLevel({ side, entry, sl, leverage });
    const stopLiquidates = sound && adverse.liquidated;
    const stopPrice = stopLiquidates ? adverse.price : sl;
    const net = (exit: number): number => (notional ? netPnl({ side, entry, notional, feeRate }, exit) : 0);
    // A liquidation takes the margin, and the fee of getting in.
    const stopNet = notional && stopLiquidates ? -(margin + (feeRate / 100) * notional) : net(stopPrice);

    const warnings: TicketWarning[] = [];
    if (!sound) warnings.push({ kind: 'levels' });
    if (noBalance) warnings.push({ kind: 'no-balance', fix: balanceFix(state) });
    else {
        // A percent or a risk needs a stop away from the entry; levels on the wrong side already say so.
        if (!notional && (sound || mode === 'margin')) warnings.push({ kind: 'amount' });
        if (margin > state.available * (1 + 1e-9)) warnings.push(marginWarning(mode, notional, state.available));
    }
    const canPlace = warnings.length === 0;
    if (stopLiquidates) warnings.push({ kind: 'liquidation', fixLeverage: maxLeverageForStop(side, entry, sl) });

    return {
        notional,
        margin,
        liqPrice: leverage > 1 ? liquidationPrice(side, entry, leverage) : null,
        stopPrice,
        stopNet,
        stopLiquidates,
        targetNet: net(tp),
        fees: notional ? feesOf(notional, feeRate, entry, entry) : 0,
        stopPct: (Math.abs(entry - sl) / entry) * 100,
        targetPct: (Math.abs(tp - entry) / entry) * 100,
        targetR: plannedRR({ entry, sl, tp }),
        warnings,
        canPlace,
    };
}

/** The amount that gives `notional` in `mode`, in whole cents; null when no amount does. */
export function amountIn(mode: SizeMode, notional: number, i: { entry: number; stop: number; leverage: number; feeRate: number; balance: number }): number | null {
    if (!(notional > 0)) return null;
    // What the stop would lose, fees included: the same sum `sizeNotional` divides a risk by.
    const risk = notional * (Math.abs(i.entry - i.stop) / i.entry + (i.feeRate / 100) * (1 + i.stop / i.entry));
    const amount = mode === 'margin' ? notional / i.leverage : mode === 'riskUsd' ? risk : i.balance > 0 ? (risk / i.balance) * 100 : 0;
    const cents = Math.round(amount * 100) / 100;
    return cents > 0 ? cents : null;
}

/**
 * What can bring a used-up balance back. Where there would be money left without the trades that have no size, it is
 * the risk assumed for them: no start balance helps there, since that risk grows with it by default.
 */
function balanceFix(state: AccountState): 'startBalance' | 'estimateRisk' {
    return state.estimatedNet < 0 && state.balance > state.estimatedNet ? 'estimateRisk' : 'startBalance';
}

/** The order needs more margin than there is: a leverage that fits, or in margin mode the margin that does. */
function marginWarning(mode: SizeMode, notional: number, available: number): TicketWarning {
    if (mode === 'margin') {
        const fixAmount = Math.floor(available * 100) / 100; // whole cents, so the field shows what fits
        return fixAmount > 0 ? { kind: 'margin', fixAmount } : { kind: 'margin' };
    }
    const fixLeverage = available > 0 ? Math.ceil(notional / available) : Infinity;
    return fixLeverage <= MAX_LEVERAGE ? { kind: 'margin', fixLeverage } : { kind: 'margin' };
}
