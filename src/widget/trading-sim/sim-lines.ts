// The simulator's orders as order lines on the chart: entry, take profit, stop loss and liquidation,
// with the bands between them. Pure; the session sets what this returns on the chart.
import type { OrderLine, OrderLineTone, OrderLines, OrderZone } from '../../core/orderLines/types';
import { liquidationPrice, marginOf, moneyFields, netPnl, type MoneyFields } from './money';
import { adverseLevel, pendingKind, riskOf, type PendingKind, type PendingOrder, type SimTrade, type TradeSide } from './sim-engine';

/** The order being written: shown on the chart, not placed yet. */
export interface SimDraft {
    symbol: string;
    side: TradeSide;
    type: 'market' | 'limit';
    entry: number;
    sl: number;
    tp: number;
    /** The bar its bands start at. */
    time: number;
}

export interface SimLinesText {
    buy: string;
    sell: string;
    long: string;
    short: string;
    buyLimit: string;
    buyStop: string;
    sellLimit: string;
    sellStop: string;
    takeProfit: string;
    stopLoss: string;
    liquidation: string;
    closeAgain: string;
    /** A leverage as the language writes it: `10x`. */
    times: (leverage: number) => string;
}

export interface SimLinesInput {
    /** The market the chart shows: only its orders get lines. */
    symbol: string;
    sameMarket: (a: string, b: string) => boolean;
    draft: SimDraft | null;
    draftLeverage: number;
    /** The draft's size in money, once it has one. */
    draftMoney?: MoneyFields | null;
    pending: readonly PendingOrder[];
    open: readonly SimTrade[];
    /** Trades that just closed and are still being photographed. */
    closing: readonly SimTrade[];
    /** The open trade whose × was clicked once. */
    armed: string | null;
    priceOf: (symbol: string) => number | undefined;
    text: SimLinesText;
    /** USD as the user reads it; `sign` writes a gain with its plus. */
    money: (value: number, sign?: boolean) => string;
    /** A result in multiples of the risk, as the user reads it. */
    ratio: (r: number) => string;
}

export type LineOwner = 'draft' | 'pending' | 'open' | 'closing';
export type LinePart = 'entry' | 'tp' | 'sl' | 'liq';

const OWNERS: ReadonlySet<string> = new Set<LineOwner>(['draft', 'pending', 'open', 'closing']);
const PARTS: ReadonlySet<string> = new Set<LinePart>(['entry', 'tp', 'sl', 'liq']);

/** What a line id names: `draft:sl`, or `<owner>:<order id>:<part>`. */
export function parseLineId(id: string): { owner: LineOwner; orderId: string | null; part: LinePart } | null {
    const pieces = id.split(':');
    const owner = pieces[0] as LineOwner;
    const part = pieces[pieces.length - 1] as LinePart;
    if (pieces.length < 2 || !OWNERS.has(owner) || !PARTS.has(part)) return null;
    const orderId = pieces.slice(1, -1).join(':');
    if (owner === 'draft') return orderId ? null : { owner, orderId: null, part };
    return orderId ? { owner, orderId, part } : null;
}

interface Order {
    side: TradeSide;
    entry: number;
    sl: number;
    tp: number;
    /** The stop the order was placed with: R is measured against it. */
    initialSl?: number;
    leverage?: number;
    money: MoneyFields | null;
}

/** What leaving at `exit` nets, when the order has a size. */
const netAt = (o: Order, exit: number): number | null => (o.money ? netPnl({ side: o.side, entry: o.entry, ...o.money }, exit) : null);

const liquidatesAtStop = (o: Order): boolean => !!o.money && adverseLevel({ side: o.side, entry: o.entry, sl: o.sl, leverage: o.money.leverage }).liquidated;

/** What a liquidation costs: the margin and the fee of getting in. */
const liquidationNet = (m: MoneyFields): number => -(marginOf(m.notional, m.leverage) + (m.feeRate / 100) * m.notional);

/** `exit` as a multiple of the risk taken at the start; a liquidation loses the margin's price distance. */
function ratioAt(o: Order, exit: number, liquidated: boolean): number {
    const risk = riskOf(o);
    if (!(risk > 0)) return 0;
    if (liquidated && o.money) return -(o.entry / o.money.leverage) / risk;
    return ((exit - o.entry) * (o.side === 'long' ? 1 : -1)) / risk;
}

const toneOf = (value: number | null): OrderLineTone => (value === null || value === 0 ? 'neutral' : value > 0 ? 'positive' : 'negative');

export function simOrderLines(input: SimLinesInput): OrderLines {
    const { text, money } = input;
    const lines: OrderLine[] = [];
    const zones: OrderZone[] = [];
    const valued = (value: number | null, sign = true): { value?: string } => (value === null ? {} : { value: money(value, sign) });
    /** What reaching `exit` brings: the money and the R, once the order has a size. */
    const worth = (o: Order, exit: number, liquidated = false): { value?: string } => {
        const net = liquidated && o.money ? liquidationNet(o.money) : netAt(o, exit);
        return net === null ? {} : { value: `${money(net, true)} · ${input.ratio(ratioAt(o, exit, liquidated))}` };
    };
    const levered = (label: string, leverage: number | undefined): string => (leverage !== undefined && leverage > 1 ? `${label} ${text.times(leverage)}` : label);
    const kindText = (side: TradeSide, kind: PendingKind): string => (side === 'long' ? (kind === 'limit' ? text.buyLimit : text.buyStop) : kind === 'limit' ? text.sellLimit : text.sellStop);
    const mine = (symbol: string): boolean => input.sameMarket(symbol, input.symbol);

    /** The target, the stop, the liquidation price and the two bands of one order, after its entry. */
    const levels = (prefix: string, o: Order, startTime: number, drags: { tp?: boolean; sl?: boolean }): void => {
        lines.push(
            { id: `${prefix}:tp`, price: o.tp, tone: 'positive', label: text.takeProfit, ...worth(o, o.tp), ...(drags.tp ? { draggable: true } : {}) },
            { id: `${prefix}:sl`, price: o.sl, tone: 'negative', label: text.stopLoss, ...worth(o, o.sl, liquidatesAtStop(o)), ...(drags.sl ? { draggable: true } : {}) },
        );
        if (o.leverage !== undefined && o.leverage > 1) lines.push({ id: `${prefix}:liq`, price: liquidationPrice(o.side, o.entry, o.leverage), tone: 'danger', label: text.liquidation });
        zones.push({ id: `${prefix}:tp`, from: o.entry, to: o.tp, startTime, tone: 'positive' }, { id: `${prefix}:sl`, from: o.entry, to: o.sl, startTime, tone: 'negative' });
    };
    const orderOf = (t: SimTrade | PendingOrder): Order => ({ side: t.side, entry: t.entry, sl: t.sl, tp: t.tp, initialSl: 'initialSl' in t ? t.initialSl : undefined, leverage: moneyFields(t)?.leverage, money: moneyFields(t) });

    const d = input.draft;
    if (d && mine(d.symbol)) {
        const limit = d.type === 'limit';
        const label = limit ? kindText(d.side, pendingKind(d.side, d.entry, input.priceOf(d.symbol) ?? d.entry)) : d.side === 'long' ? text.buy : text.sell;
        const draftMoney = input.draftMoney ?? null;
        lines.push({ id: 'draft:entry', price: d.entry, tone: 'neutral', label: levered(label, input.draftLeverage), ...valued(draftMoney ? draftMoney.notional : null, false), closable: true, ...(limit ? { draggable: true } : {}) });
        levels('draft', { side: d.side, entry: d.entry, sl: d.sl, tp: d.tp, leverage: input.draftLeverage, money: draftMoney }, d.time, { tp: true, sl: true });
    }
    for (const p of input.pending) {
        if (!mine(p.symbol)) continue;
        const o = orderOf(p);
        lines.push({ id: `pending:${p.id}:entry`, price: p.entry, tone: 'neutral', label: levered(kindText(p.side, p.kind), o.leverage), ...valued(o.money ? o.money.notional : null, false), closable: true });
        levels(`pending:${p.id}`, o, p.openTime, {});
    }
    for (const t of input.open) {
        if (!mine(t.symbol)) continue;
        const o = orderOf(t);
        const price = input.priceOf(t.symbol);
        const result = price === undefined ? null : netAt(o, price);
        const armed = input.armed === t.id;
        const label = armed ? text.closeAgain : levered(t.side === 'long' ? text.long : text.short, o.leverage);
        lines.push({ id: `open:${t.id}:entry`, price: t.entry, tone: armed ? 'danger' : toneOf(result), label, ...valued(result), closable: true });
        levels(`open:${t.id}`, o, t.openTime, { sl: true });
    }
    for (const t of input.closing) {
        if (!mine(t.symbol) || t.exit === undefined) continue;
        const o = orderOf(t);
        const result = t.liquidated && o.money ? liquidationNet(o.money) : netAt(o, t.exit);
        lines.push({ id: `closing:${t.id}:entry`, price: t.entry, tone: toneOf(result), label: levered(t.side === 'long' ? text.long : text.short, o.leverage), ...valued(result) });
        levels(`closing:${t.id}`, o, t.openTime, {});
    }
    return { lines, zones };
}
