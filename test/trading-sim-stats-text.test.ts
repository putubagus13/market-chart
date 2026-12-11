// The Stats tab's unit text, shared with the share card so the two can never disagree.
import { describe, it, expect } from 'vitest';
import { approx, estimatesOf, percentText, valueText } from '../src/widget/trading-sim/stats-text';
import type { SimTrade } from '../src/widget/trading-sim/sim-engine';
import type { WidgetContext } from '../src/widget/contributions';
import { createTranslator } from '../src/plugin';

const ctx = { i18n: createTranslator({ locale: 'en' }) } as Pick<WidgetContext, 'i18n'>;

/** A closed long with risk 10 and no size: TP at 120 is +2R, SL at 90 is −1R. */
function closed(i: number, outcome: 'tp' | 'sl'): SimTrade {
    return {
        id: `t${i}`, symbol: 'BTC', timeframe: '60', side: 'long', entry: 100, sl: 90, tp: 120, openTime: 0, pip: 1,
        closeTime: i + 1, exit: outcome === 'tp' ? 120 : 90, outcome, mfe: outcome === 'tp' ? 20 : 0, mae: outcome === 'sl' ? 10 : 0,
    };
}

describe('valueText', () => {
    it('writes R with its sign and two decimals', () => {
        expect(valueText(ctx, 'r', 2.5)).toBe('+2.50R');
        expect(valueText(ctx, 'r', -1)).toBe('−1.00R');
    });

    it('writes no sign for zero', () => {
        expect(valueText(ctx, 'r', 0)).toBe('0.00R');
    });

    it('writes money with grouping, a plus for a gain and a true minus for a loss', () => {
        expect(valueText(ctx, 'usd', -1234.5)).toBe('−$1,234.50');
        expect(valueText(ctx, 'usd', 12.5)).toBe('+$12.50');
    });

    it('writes percent with a true minus', () => {
        expect(valueText(ctx, 'percent', -3)).toBe('−3.00%');
        expect(percentText(ctx, 3)).toBe('+3.00%');
    });
});

describe('approx', () => {
    it('marks an estimated figure with ≈ and leaves a recorded one alone', () => {
        expect(approx('+$5.00', true)).toBe('≈+$5.00');
        expect(approx('+$5.00', false)).toBe('+$5.00');
    });
});

describe('estimatesOf', () => {
    it('reports which sides of the result hold an estimated trade', () => {
        const win = closed(0, 'tp');
        const loss = closed(1, 'sl');
        const source = { trades: [win, loss], netOf: (t: SimTrade) => ({ value: 0, estimated: t.id === loss.id }) };
        expect(estimatesOf(source)).toEqual({ any: true, win: false, loss: true });
    });

    it('reports none when every trade is recorded', () => {
        const source = { trades: [closed(0, 'tp')], netOf: () => ({ value: 0, estimated: false }) };
        expect(estimatesOf(source)).toEqual({ any: false, win: false, loss: false });
    });
});
