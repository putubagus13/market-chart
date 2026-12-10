// The money side of a simulated trade: how large a position is, what it costs and where it is
// liquidated. Pure; the engine imports it, so it imports only types back.
import type { TradeSide } from './sim-engine';

export const MAX_LEVERAGE = 150;
/** The share of a position that must stay as margin. One rate for every symbol; venues use tiers. */
export const MAINTENANCE_RATE = 0.005;

/** What the size of an order was typed as: margin in USD, or the loss at the stop in percent of the balance or in USD. */
export type SizeMode = 'margin' | 'riskPct' | 'riskUsd';

/** What makes a trade count in money: its position value in USD, its leverage, and the fee per side in percent. */
export interface MoneyFields {
    notional: number;
    leverage: number;
    feeRate: number;
}

const direction = (side: TradeSide): 1 | -1 => (side === 'long' ? 1 : -1);
const isPositive = (value: unknown): value is number => Number.isFinite(value) && (value as number) > 0;
export const isLeverage = (value: unknown): value is number => Number.isFinite(value) && (value as number) >= 1 && (value as number) <= MAX_LEVERAGE;
const isFeeRate = (value: unknown): value is number => Number.isFinite(value) && (value as number) >= 0 && (value as number) <= 1;

/** The money fields of a trade, or null unless all three are valid. */
export function moneyFields(t: Partial<MoneyFields>): MoneyFields | null {
    const { notional, leverage, feeRate } = t as MoneyFields;
    if (!isPositive(notional) || !isLeverage(leverage) || !isFeeRate(feeRate)) return null;
    return { notional, leverage, feeRate };
}

/** `record` without the money fields that cannot be used. The record stays, whatever its money says. */
export function sanitizeMoney<T extends object>(record: T): T {
    const out = { ...record } as Record<string, unknown>;
    if (!isPositive(out.notional)) delete out.notional;
    if (!isLeverage(out.leverage)) delete out.leverage;
    if (!isFeeRate(out.feeRate)) delete out.feeRate;
    if (out.liquidated !== true) delete out.liquidated;
    return out as T;
}

export function marginOf(notional: number, leverage: number): number {
    return notional / leverage;
}

export function liquidationPrice(side: TradeSide, entry: number, leverage: number): number {
    return entry * (1 - direction(side) * (1 / leverage - MAINTENANCE_RATE));
}

/** The fees of both sides of a position that entered at `entry` and left at `exit`. */
export function feesOf(notional: number, feeRate: number, entry: number, exit: number): number {
    return (feeRate / 100) * notional * (1 + exit / entry);
}

export function netPnl(t: { side: TradeSide; entry: number; notional: number; feeRate: number }, exit: number): number {
    return (t.notional * direction(t.side) * (exit - t.entry)) / t.entry - feesOf(t.notional, t.feeRate, t.entry, exit);
}

/** The position value an amount buys, or null when it buys none. A risk includes the fees, so what is typed is what the stop loses. */
export function sizeNotional(i: { mode: SizeMode; amount: number; leverage: number; entry: number; stop: number; feeRate: number; balance: number }): number | null {
    const { mode, amount, leverage, entry, stop, feeRate, balance } = i;
    if (!isPositive(amount) || !isLeverage(leverage) || !isPositive(entry)) return null;
    let notional: number;
    if (mode === 'margin') notional = amount * leverage;
    else {
        const distance = Math.abs(entry - stop) / entry;
        if (!isPositive(distance)) return null;
        const risk = mode === 'riskPct' ? (balance * amount) / 100 : amount;
        notional = risk / (distance + (feeRate / 100) * (1 + stop / entry));
    }
    return isPositive(notional) ? notional : null;
}

/** The largest whole leverage whose liquidation price lies beyond the stop; 1 when even that does not. */
export function maxLeverageForStop(side: TradeSide, entry: number, stop: number): number {
    const distance = (direction(side) * (entry - stop)) / entry;
    if (!(distance > 0)) return MAX_LEVERAGE; // the stop is not on the losing side, so it always comes first
    let leverage = Math.floor(1 / (distance + MAINTENANCE_RATE));
    // A stop on the liquidation price would be a liquidation.
    if (leverage >= 1 && Math.abs(liquidationPrice(side, entry, leverage) - stop) <= entry * 1e-9) leverage -= 1;
    return Math.min(Math.max(leverage, 1), MAX_LEVERAGE);
}
