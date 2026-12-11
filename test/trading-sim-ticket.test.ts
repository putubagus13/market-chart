import { describe, expect, it } from 'vitest';
import { resolveAccount } from '../src/widget/trading-sim/account';
import { amountIn, cleanPrefs, defaultPrefs, quoteTicket } from '../src/widget/trading-sim/ticket';

const account = resolveAccount({});
const free = { balance: 10000, equity: 10000, usedMargin: 0, available: 10000, estimated: false, estimatedNet: 0 };
const levels = { side: 'long' as const, entry: 100, sl: 98, tp: 104 };
const prefs = { mode: 'riskUsd' as const, amount: 100, leverage: 10 };

describe('the order quote', () => {
    it('quotes an order net of fees', () => {
        const q = quoteTicket(levels, prefs, account, free);
        expect(q.notional).toBeCloseTo(4764.173, 3);
        expect(q.margin).toBeCloseTo(476.417, 3);
        expect(q.liqPrice).toBeCloseTo(90.5, 9);
        expect(q.stopNet).toBeCloseTo(-100, 6);
        expect(q.targetNet).toBeCloseTo(185.707, 2);
        expect([q.targetR, q.warnings, q.canPlace]).toEqual([2, [], true]);
    });

    it('states the stop and target distances and the fees of both sides at the entry', () => {
        const q = quoteTicket(levels, prefs, account, free);
        expect([q.stopPct, q.targetPct]).toEqual([2, 4]);
        expect(q.fees).toBeCloseTo(2 * 0.0005 * q.notional, 9);
    });

    it('shows no liquidation price at 1x', () => {
        expect(quoteTicket(levels, { ...prefs, leverage: 1 }, account, free).liqPrice).toBeNull();
    });

    it('shows the liquidation when the stop lies beyond it', () => {
        const q = quoteTicket(levels, { ...prefs, leverage: 100 }, account, free);
        expect(q.warnings).toEqual([{ kind: 'liquidation', fixLeverage: 39 }]);
        expect([q.stopLiquidates, q.stopPrice, q.canPlace]).toEqual([true, 99.5, true]);
        expect(q.stopNet).toBeCloseTo(-50.024, 2);
    });

    it('offers the lowest leverage that fits', () => {
        expect(quoteTicket(levels, prefs, account, { ...free, available: 100 }).warnings).toContainEqual({ kind: 'margin', fixLeverage: 48 });
        expect(quoteTicket(levels, prefs, account, { ...free, available: 20 }).warnings).toContainEqual({ kind: 'margin' });
        expect(quoteTicket(levels, prefs, account, { ...free, available: 0 }).warnings).toContainEqual({ kind: 'margin' });
        expect(quoteTicket(levels, prefs, account, { ...free, available: 100 }).canPlace).toBe(false);
    });

    it('offers the available amount in margin mode', () => {
        const margin = { mode: 'margin' as const, amount: 200, leverage: 10 };
        expect(quoteTicket(levels, margin, account, { ...free, available: 100 }).warnings).toContainEqual({ kind: 'margin', fixAmount: 100 });
        // Whole cents, and never more than there is: what the field shows is what fits.
        expect(quoteTicket(levels, margin, account, { ...free, available: 100.129 }).warnings).toContainEqual({ kind: 'margin', fixAmount: 100.12 });
        expect(quoteTicket(levels, { ...margin, amount: 100.12 }, account, { ...free, available: 100.129 }).canPlace).toBe(true);
    });

    it('refuses a used-up balance', () => {
        expect(quoteTicket(levels, prefs, account, { ...free, balance: -50, available: -50 })).toMatchObject({ warnings: [{ kind: 'no-balance', fix: 'startBalance' }], canPlace: false });
        // A percent of nothing sizes nothing: still one reason, the balance.
        expect(quoteTicket(levels, { ...prefs, mode: 'riskPct', amount: 1 }, account, { ...free, balance: 0, available: 0 }).warnings).toEqual([{ kind: 'no-balance', fix: 'startBalance' }]);
    });

    it('points a used-up balance at the setting that can bring it back', () => {
        const spent = (balance: number, estimatedNet: number) => quoteTicket(levels, prefs, account, { ...free, balance, available: balance, estimatedNet }).warnings;
        // Without the estimated trades there would be money left: the assumed risk is what to lower.
        expect(spent(-50, -200)).toEqual([{ kind: 'no-balance', fix: 'estimateRisk' }]);
        // Trades with a size used up the balance by themselves.
        expect(spent(-50, -20)).toEqual([{ kind: 'no-balance', fix: 'startBalance' }]);
        expect(spent(-50, 20)).toEqual([{ kind: 'no-balance', fix: 'startBalance' }]);
    });

    it('refuses levels on the wrong side', () => {
        expect(quoteTicket({ ...levels, sl: 101 }, prefs, account, free)).toMatchObject({ warnings: [{ kind: 'levels' }], canPlace: false });
        expect(quoteTicket({ ...levels, sl: 100 }, prefs, account, free)).toMatchObject({ warnings: [{ kind: 'levels' }], canPlace: false, notional: 0 });
    });

    it('refuses an amount that buys nothing', () => {
        const q = quoteTicket(levels, { ...prefs, amount: 0 }, account, free);
        expect(q).toMatchObject({ warnings: [{ kind: 'amount' }], canPlace: false, notional: 0, margin: 0, stopNet: 0, targetNet: 0, fees: 0 });
    });

    it('stays finite for a very small price', () => {
        const q = quoteTicket({ side: 'long', entry: 0.00001234, sl: 0.000012, tp: 0.000013 }, prefs, account, free);
        expect(Number.isFinite(q.notional) && q.notional > 0).toBe(true);
        expect(q.stopNet).toBeCloseTo(-100, 6);
    });
});

describe('the same position sized another way', () => {
    const size = { entry: 100, stop: 98, leverage: 10, feeRate: 0.05, balance: 10000 };
    const { notional } = quoteTicket(levels, prefs, account, free);

    it('gives the amount of each mode, in whole cents', () => {
        expect(amountIn('riskUsd', notional, size)).toBe(100);
        expect(amountIn('riskPct', notional, size)).toBe(1);
        expect(amountIn('margin', notional, size)).toBe(476.42);
    });

    it('has none for a position of nothing, or a percent of nothing', () => {
        expect(amountIn('margin', 0, size)).toBeNull();
        expect(amountIn('riskPct', notional, { ...size, balance: 0 })).toBeNull();
        expect(amountIn('riskUsd', notional, { ...size, stop: 100, feeRate: 0 })).toBeNull();
    });
});

describe('what the ticket remembers', () => {
    it('starts at 1% of the start balance, at 10x', () => {
        expect(defaultPrefs(resolveAccount({ startBalance: 5000 }))).toEqual({ mode: 'riskUsd', amount: 50, leverage: 10 });
    });

    it('reads back only a usable set', () => {
        expect(cleanPrefs({ mode: 'margin', amount: 250, leverage: 25, junk: 1 })).toEqual({ mode: 'margin', amount: 250, leverage: 25 });
        for (const bad of [null, 'x', { mode: 'coins', amount: 1, leverage: 1 }, { mode: 'margin', amount: 0, leverage: 1 }, { mode: 'margin', amount: 1e10, leverage: 1 }, { mode: 'margin', amount: 1, leverage: 200 }, { mode: 'margin', amount: 1 }]) expect(cleanPrefs(bad)).toBeUndefined();
    });
});
