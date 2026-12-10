// The money side of a simulated trade: sizing, fees, margin and liquidation.
import { describe, it, expect } from 'vitest';
import { feesOf, liquidationPrice, marginOf, maxLeverageForStop, moneyFields, netPnl, sizeNotional } from '../src/widget/trading-sim/money';

const base = { leverage: 10, entry: 100, feeRate: 0.05, balance: 10000 };

describe('sizing', () => {
    it('sizes by risk so the loss at the stop is what was typed, fees included', () => {
        const n = sizeNotional({ ...base, mode: 'riskUsd', amount: 100, stop: 98 })!;
        expect(n).toBeCloseTo(4764.173, 3);
        expect(netPnl({ side: 'long', entry: 100, notional: n, feeRate: 0.05 }, 98)).toBeCloseTo(-100, 6);
        expect(sizeNotional({ ...base, mode: 'riskPct', amount: 1, stop: 98 })).toBeCloseTo(n, 6);
        expect(sizeNotional({ ...base, mode: 'margin', amount: 100, stop: 98 })).toBe(1000);
    });

    it('does the same for a short', () => {
        const n = sizeNotional({ ...base, mode: 'riskUsd', amount: 100, stop: 102 })!;
        expect(netPnl({ side: 'short', entry: 100, notional: n, feeRate: 0.05 }, 102)).toBeCloseTo(-100, 6);
    });

    it('returns null for what cannot be sized', () => {
        expect(sizeNotional({ ...base, mode: 'riskUsd', amount: 0, stop: 98 })).toBeNull();
        expect(sizeNotional({ ...base, mode: 'riskUsd', amount: 100, stop: 100 })).toBeNull();
        expect(sizeNotional({ ...base, mode: 'riskPct', amount: 1, stop: 98, balance: 0 })).toBeNull();
        expect(sizeNotional({ ...base, mode: 'margin', amount: NaN, stop: 98 })).toBeNull();
    });
});

describe('results', () => {
    it('charges both sides', () => {
        expect(feesOf(1000, 0.05, 100, 104)).toBeCloseTo(1.02, 9);
        expect(netPnl({ side: 'long', entry: 100, notional: 1000, feeRate: 0.05 }, 104)).toBeCloseTo(38.98, 9);
        expect(marginOf(1000, 10)).toBe(100);
    });
});

describe('liquidation', () => {
    it('places the liquidation price', () => {
        expect(liquidationPrice('long', 100, 10)).toBeCloseTo(90.5, 9);
        expect(liquidationPrice('short', 100, 10)).toBeCloseTo(109.5, 9);
        expect(liquidationPrice('long', 100, 150)).toBeCloseTo(99.8333, 4);
    });

    it('names the largest leverage whose liquidation is beyond the stop', () => {
        expect(maxLeverageForStop('long', 100, 98)).toBe(39);
        expect(maxLeverageForStop('short', 100, 102)).toBe(39);
        expect(maxLeverageForStop('long', 100, 90)).toBe(9);
        expect(maxLeverageForStop('long', 100, 99.99)).toBe(150);
        expect(maxLeverageForStop('long', 100, 0.2)).toBe(1);
    });
});

describe('money fields', () => {
    const valid = { notional: 1000, leverage: 10, feeRate: 0 };

    it('keeps them only when all three are valid', () => {
        expect(moneyFields(valid)).toEqual(valid);
        expect(moneyFields({ notional: 1000, leverage: 10 })).toBeNull();
        expect(moneyFields({ ...valid, notional: 0 })).toBeNull();
        expect(moneyFields({ ...valid, leverage: 151 })).toBeNull();
        expect(moneyFields({ ...valid, leverage: 0.5 })).toBeNull();
        expect(moneyFields({ ...valid, feeRate: 1.5 })).toBeNull();
        expect(moneyFields({ ...valid, notional: '1000' as unknown as number })).toBeNull();
    });
});
