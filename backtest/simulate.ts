// The backtest's trade simulator (spec §3.2–§3.6, rulings R9–R15): a limit order placed the bar after a POI's
// birth, a stop beyond the zone, partial targets with a break-even move, a time stop, and costs in R.
import type { StyleConfig } from './config';
import { entryAndStop, type Setup } from './setups';
import type { Bar, FundingPoint } from './types';

export type EntryVariant = 'proximal' | 'ce';
export type ExitVariant = 'main' | 'full2r' | 'fullTarget';

export interface TradePlan {
    dir: 1 | -1;
    entry: number;
    stop: number;
    /** Exit legs in the order price reaches them; fractions sum to 1. */
    legs: Array<{ fraction: number; price: number }>;
    /** The last leg's price; reaching it before the fill cancels the order as missed (R11). */
    finalTarget: number;
    /** First bar the order can fill on (the bar after birth). */
    startIndex: number;
    /** Last bar the order can fill on. */
    expireIndex: number;
    /** The zone edge away from the entry. */
    farEdge: number;
    timeStopBars: number;
}

export interface CostModel {
    maker: number;
    taker: number;
    slippage: number;
    /** Historical funding points (signed; a long pays positive rates), or a flat rate per 8 h against the position. */
    funding: 'none' | { points: FundingPoint[] } | { adversePer8h: number };
}

export type ExitReason = 'tp1' | 'tp2' | 'sl' | 'be' | 'time';

export type TradeResult =
    | { kind: 'missed' | 'cancelled' }
    | {
          kind: 'filled';
          entryIndex: number;
          entryPrice: number;
          exitIndex: number;
          /** Price of the last leg out. */
          exitPrice: number;
          exitReason: ExitReason;
          tp1Hit: boolean;
          rGross: number;
          /** Fees, slippage and funding, in R. */
          feesR: number;
          rNet: number;
          barsHeld: number;
      };

/** The order a setup places under an entry and exit variant (spec §3.2–§3.4, R12). */
export function buildPlan(s: Setup, style: StyleConfig, entryVariant: EntryVariant, exit: ExitVariant): TradePlan {
    const { poi } = s;
    const dir = poi.dir;
    const { entry: proximal, stop } = entryAndStop(s);
    const entry = entryVariant === 'ce' ? (poi.top + poi.bottom) / 2 : proximal;
    const risk = Math.abs(entry - stop);
    const atR = (r: number): number => entry + dir * r * risk;
    const beyond = (a: number, b: number): boolean => (dir === 1 ? a > b : a < b);

    const f = style.tp.final;
    let final: number;
    if ('r' in f) final = atR(f.r);
    else {
        const cap = atR(f.capR);
        final = poi.target === undefined ? cap : beyond(poi.target, cap) ? cap : poi.target;
    }

    let legs: TradePlan['legs'];
    if (exit === 'full2r') legs = [{ fraction: 1, price: atR(2) }];
    else if (exit === 'fullTarget') legs = [{ fraction: 1, price: final }];
    else {
        const tp1 = atR(style.tp.tp1R);
        legs = beyond(final, tp1)
            ? [
                  { fraction: style.tp.tp1Fraction, price: tp1 },
                  { fraction: +(1 - style.tp.tp1Fraction).toFixed(10), price: final },
              ]
            : [{ fraction: 1, price: final }];
    }
    return {
        dir,
        entry,
        stop,
        legs,
        finalTarget: legs[legs.length - 1]!.price,
        startIndex: s.bornIndex + 1,
        expireIndex: s.bornIndex + (style.engine.maxZoneAge ?? 500),
        farEdge: dir === 1 ? poi.bottom : poi.top,
        timeStopBars: style.timeStopBars,
    };
}

const EIGHT_H = 8 * 3_600_000;

/** Funding rates (signed for a long) charged between the fill and the exit bar's open. */
function fundingPoints(costs: CostModel, dir: 1 | -1, from: number, to: number): FundingPoint[] {
    const f = costs.funding;
    if (f === 'none') return [];
    if ('points' in f) return f.points.filter((p) => p.time > from && p.time <= to);
    const out: FundingPoint[] = [];
    for (let t = Math.floor(from / EIGHT_H) * EIGHT_H + EIGHT_H; t <= to; t += EIGHT_H) out.push({ time: t, rate: dir * f.adversePer8h });
    return out;
}

/** Simulate one plan over `bars` (R9–R15). */
export function simulateTrade(bars: readonly Bar[], plan: TradePlan, costs: CostModel): TradeResult {
    const { dir } = plan;
    const risk = Math.abs(plan.entry - plan.stop);
    const reaches = (high: number, low: number, price: number): boolean => (dir === 1 ? high >= price : low <= price);
    const falls = (high: number, low: number, price: number): boolean => (dir === 1 ? low <= price : high >= price);
    const opensBeyondStop = (open: number, stop: number): boolean => (dir === 1 ? open <= stop : open >= stop);

    // Pending: gap fill, missed, fill, expiry.
    let f = -1;
    let entryPrice = plan.entry;
    for (let i = plan.startIndex; i <= plan.expireIndex && i < bars.length; i++) {
        const b = bars[i]!;
        if (dir === 1 ? b.open <= plan.entry : b.open >= plan.entry) {
            f = i;
            entryPrice = b.open;
            break;
        }
        if (reaches(b.high, b.low, plan.finalTarget)) return { kind: 'missed' };
        if (falls(b.high, b.low, plan.entry)) {
            f = i;
            break;
        }
    }
    if (f < 0) return { kind: 'cancelled' };

    const exits: Array<{ index: number; price: number; fraction: number; taker: boolean }> = [];
    const done = (exitIndex: number, exitReason: ExitReason, tp1Hit: boolean, rGrossOverride?: number): TradeResult => {
        const rGross = rGrossOverride ?? exits.reduce((sum, e) => sum + (e.fraction * dir * (e.price - entryPrice)) / risk, 0);
        let fees = costs.maker * entryPrice;
        for (const e of exits) fees += e.fraction * e.price * (e.taker ? costs.taker + costs.slippage : costs.maker);
        // Funding on the part of the position still open at each funding time.
        for (const p of fundingPoints(costs, dir, bars[f]!.time, bars[exitIndex]!.time)) {
            const open = 1 - exits.filter((e) => bars[e.index]!.time < p.time).reduce((s, e) => s + e.fraction, 0);
            fees += dir * p.rate * entryPrice * open;
        }
        const feesR = fees / risk;
        const last = exits[exits.length - 1]!;
        return { kind: 'filled', entryIndex: f, entryPrice, exitIndex, exitPrice: last.price, exitReason, tp1Hit, rGross, feesR, rNet: rGross - feesR, barsHeld: exitIndex - f };
    };

    // The fill bar: only the stop counts, and touching it is a full loss (§3.6).
    const fb = bars[f]!;
    if (opensBeyondStop(fb.open, plan.stop) || falls(fb.high, fb.low, plan.stop)) {
        exits.push({ index: f, price: plan.stop, fraction: 1, taker: true });
        return done(f, 'sl', false, -1);
    }

    let leg = 0;
    let remaining = 1;
    let beFrom = Infinity; // bar index from which the stop sits at the entry
    const multi = plan.legs.length > 1;
    for (let i = f + 1; i < bars.length; i++) {
        const b = bars[i]!;
        const atBe = i >= beFrom;
        const stop = atBe ? entryPrice : plan.stop;
        const reason: ExitReason = atBe ? 'be' : 'sl';
        if (opensBeyondStop(b.open, stop)) {
            exits.push({ index: i, price: b.open, fraction: remaining, taker: true });
            return done(i, reason, leg > 0);
        }
        if (falls(b.high, b.low, stop)) {
            exits.push({ index: i, price: stop, fraction: remaining, taker: true });
            return done(i, reason, leg > 0);
        }
        while (leg < plan.legs.length && reaches(b.high, b.low, plan.legs[leg]!.price)) {
            const l = plan.legs[leg]!;
            exits.push({ index: i, price: l.price, fraction: l.fraction, taker: false });
            remaining = +(remaining - l.fraction).toFixed(10);
            leg += 1;
            if (multi && leg === 1) beFrom = i + 1;
        }
        if (leg === plan.legs.length) return done(i, 'tp2', multi);
        if (i - f >= plan.timeStopBars || i === bars.length - 1) {
            exits.push({ index: i, price: b.close, fraction: remaining, taker: true });
            return done(i, 'time', leg > 0);
        }
    }
    // Filled on the very last bar: close there.
    exits.push({ index: f, price: fb.close, fraction: 1, taker: true });
    return done(f, 'time', false);
}
