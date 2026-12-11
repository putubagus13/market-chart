// A demo account, one per method and one for "No method": its settings, and the balance, equity
// and margin that follow from its trades. Only the settings are ever stored. Pure.
import { marginOf, moneyFields, netPnl } from './money';
import { resultR, type PendingOrder, type SimTrade } from './sim-engine';

/** What the user set; anything not set takes its default. */
export interface AccountSettings {
    /** USD the account started with. */
    startBalance?: number;
    /** Fee per side in percent of the position value. */
    feeRate?: number;
    /** USD assumed at risk in a trade that has no size, so older trades still count in money. */
    estimateRisk?: number;
}

export interface Account {
    startBalance: number;
    feeRate: number;
    estimateRisk: number;
}

const DEFAULT_START_BALANCE = 10_000;
const DEFAULT_FEE_RATE = 0.05;
const MAX_AMOUNT = 1e9;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const within = (v: unknown, min: number, max: number): v is number => Number.isFinite(v) && (v as number) >= min && (v as number) <= max;
const isAmount = (v: unknown): v is number => within(v, 0, MAX_AMOUNT) && v > 0;

/** The usable settings in `raw` (untrusted: storage and backup files). */
export function cleanAccountSettings(raw: unknown): AccountSettings {
    if (!isRecord(raw)) return {};
    const { startBalance, feeRate, estimateRisk } = raw;
    return {
        ...(isAmount(startBalance) ? { startBalance } : {}),
        ...(within(feeRate, 0, 1) ? { feeRate } : {}),
        ...(isAmount(estimateRisk) ? { estimateRisk } : {}),
    };
}

export function resolveAccount(settings?: AccountSettings): Account {
    const set = cleanAccountSettings(settings);
    const startBalance = set.startBalance ?? DEFAULT_START_BALANCE;
    return { startBalance, feeRate: set.feeRate ?? DEFAULT_FEE_RATE, estimateRisk: set.estimateRisk ?? startBalance / 100 };
}

/** What a closed trade did to the balance. A trade without a size counts its R at the assumed risk. */
export function closedNet(t: SimTrade, estimateRisk: number): { value: number; estimated: boolean } {
    const money = moneyFields(t);
    if (!money || t.exit === undefined) return { value: resultR(t) * estimateRisk, estimated: true };
    // A liquidation takes the margin, and the fee of getting in.
    if (t.liquidated) return { value: -(marginOf(money.notional, money.leverage) + (money.feeRate / 100) * money.notional), estimated: false };
    return { value: netPnl({ side: t.side, entry: t.entry, ...money }, t.exit), estimated: false };
}

/** The balance after each closed trade, in the order they closed. */
export function balanceCurve(account: Account, closed: readonly SimTrade[]): Array<{ trade: SimTrade; net: number; estimated: boolean; balance: number }> {
    let balance = account.startBalance;
    return [...closed]
        .sort((a, b) => (a.closeTime ?? 0) - (b.closeTime ?? 0))
        .map((trade) => {
            const { value, estimated } = closedNet(trade, account.estimateRisk);
            balance += value;
            return { trade, net: value, estimated, balance };
        });
}

export interface AccountState {
    balance: number;
    /** The balance plus what the open positions would net if closed now. */
    equity: number;
    /** Margin held by open positions and pending orders. */
    usedMargin: number;
    available: number;
    /** Whether the balance counts any trade without a size. */
    estimated: boolean;
    /** What the trades without a size add up to in the balance. */
    estimatedNet: number;
}

/** The account's figures. `items` are its own trades and orders; `priceOf` is the last price seen of a market. */
export function accountState(
    account: Account,
    items: { closed: readonly SimTrade[]; open: readonly SimTrade[]; pending: readonly PendingOrder[] },
    priceOf: (symbol: string) => number | undefined,
): AccountState {
    const curve = balanceCurve(account, items.closed);
    const balance = curve[curve.length - 1]?.balance ?? account.startBalance;
    let result = 0;
    let usedMargin = 0;
    for (const t of items.open) {
        const money = moneyFields(t);
        if (!money) continue;
        usedMargin += marginOf(money.notional, money.leverage);
        const price = priceOf(t.symbol);
        if (price !== undefined) result += netPnl({ side: t.side, entry: t.entry, ...money }, price);
    }
    for (const order of items.pending) {
        const money = moneyFields(order);
        if (money) usedMargin += marginOf(money.notional, money.leverage);
    }
    const guessed = curve.filter((p) => p.estimated);
    const estimatedNet = guessed.reduce((sum, p) => sum + p.net, 0);
    return { balance, equity: balance + result, usedMargin, available: balance - usedMargin, estimated: guessed.length > 0, estimatedNet };
}
