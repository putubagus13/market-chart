// A demo account: its settings, and the balance, equity and margin that follow from its trades.
import { describe, it, expect } from 'vitest';
import { accountState, balanceCurve, cleanAccountSettings, closedNet, resolveAccount } from '../src/widget/trading-sim/account';
import type { PendingOrder, SimTrade } from '../src/widget/trading-sim/sim-engine';

const money = { notional: 1000, leverage: 10, feeRate: 0.05 };
const trade = (extra: Partial<SimTrade> = {}): SimTrade => ({ id: 'a', symbol: 'X', timeframe: '60', side: 'long', entry: 100, sl: 90, tp: 120, openTime: 0, pip: 1, mfe: 0, mae: 0, ...extra });
/** A long that left at 104, +38.98 in money. */
const won = (extra: Partial<SimTrade> = {}): SimTrade => trade({ ...money, closeTime: 10, exit: 104, outcome: 'manual', ...extra });
/** A trade from before money: +2R, no size. */
const old = (extra: Partial<SimTrade> = {}): SimTrade => trade({ id: 'old', closeTime: 20, exit: 120, outcome: 'tp', ...extra });

describe('account settings', () => {
    it('fills what is not set, the assumed risk following the start balance', () => {
        expect(resolveAccount()).toEqual({ startBalance: 10000, feeRate: 0.05, estimateRisk: 100 });
        expect(resolveAccount({ startBalance: 1000 })).toEqual({ startBalance: 1000, feeRate: 0.05, estimateRisk: 10 });
        expect(resolveAccount({ startBalance: 1000, feeRate: 0, estimateRisk: 25 })).toEqual({ startBalance: 1000, feeRate: 0, estimateRisk: 25 });
    });

    it('keeps only settings that can be used', () => {
        expect(cleanAccountSettings(null)).toEqual({});
        expect(cleanAccountSettings({ startBalance: 0, feeRate: -1, estimateRisk: '5' })).toEqual({});
        expect(cleanAccountSettings({ startBalance: 2e9, feeRate: 1.5, estimateRisk: Infinity })).toEqual({});
        expect(cleanAccountSettings({ startBalance: 1e9, feeRate: 1, estimateRisk: 1, other: 1 })).toEqual({ startBalance: 1e9, feeRate: 1, estimateRisk: 1 });
    });
});

describe('the result of a closed trade in money', () => {
    it('estimates an old trade from its R, and a liquidation from its margin', () => {
        expect(closedNet(old(), 10)).toEqual({ value: 20, estimated: true });
        const liquidated = trade({ ...money, closeTime: 1, exit: 90.5, outcome: 'sl', liquidated: true });
        expect(closedNet(liquidated, 10).value).toBeCloseTo(-100.5, 6);
        expect(closedNet(won(), 10).value).toBeCloseTo(38.98, 6);
        expect(closedNet(won(), 10).estimated).toBe(false);
    });
});

describe('the account of its trades', () => {
    const open = [trade({ ...money, id: 'b', symbol: 'Y' })];
    const pending: PendingOrder[] = [{ id: 'c', kind: 'limit', symbol: 'X', timeframe: '60', side: 'long', entry: 90, sl: 80, tp: 120, openTime: 0, pip: 1, ...money, notional: 500 }];

    it('computes balance, equity, used margin and available', () => {
        const account = resolveAccount({ startBalance: 1000 });
        const s = accountState(account, { closed: [won()], open, pending }, (sym) => (sym === 'Y' ? 102 : undefined));
        expect(s.balance).toBeCloseTo(1038.98, 6);
        expect(s.equity).toBeCloseTo(1057.97, 6);
        expect(s.usedMargin).toBeCloseTo(150, 6);
        expect(s.available).toBeCloseTo(888.98, 6);
        expect(s.estimated).toBe(false);
    });

    it('counts no open result without a price, and says when a figure is estimated', () => {
        const s = accountState(resolveAccount({ startBalance: 1000 }), { closed: [old()], open, pending: [] }, () => undefined);
        expect(s.balance).toBe(1020);
        expect(s.equity).toBe(1020);
        expect(s.usedMargin).toBe(100);
        expect(s.estimated).toBe(true);
    });

    it('walks the balance trade by trade in the order they closed', () => {
        const curve = balanceCurve(resolveAccount({ startBalance: 1000 }), [old(), won()]);
        expect(curve.map((p) => p.trade.id)).toEqual(['a', 'old']);
        expect(curve[0]!.balance).toBeCloseTo(1038.98, 6);
        expect(curve[1]).toMatchObject({ net: 20, estimated: true });
        expect(curve[1]!.balance).toBeCloseTo(1058.98, 6);
    });
});
