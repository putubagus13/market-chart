// How the Statistics view writes a result in the unit on screen, and which figures count a trade
// without a size. Shared with the share card, so the two always read the same. Pure — no DOM.
import type { WidgetContext } from '../contributions';
import type { StatsSource, StatsUnit } from './money-stats';
import { resultR } from './sim-engine';
import { signedR } from './sim-stats-model';
import { fmtMoney } from './sim-text';

/** Which money figures count a trade without a size, and so read `≈`. */
export interface Estimates {
    any: boolean;
    win: boolean;
    loss: boolean;
}

export function percentText(ctx: Pick<WidgetContext, 'i18n'>, value: number): string {
    const sign = value >= 0.005 ? '+' : value <= -0.005 ? '−' : '';
    return `${sign}${ctx.i18n.format.price(Math.abs(value), { decimals: 2 })}%`;
}

/** A result in `unit`, with its sign. */
export function valueText(ctx: Pick<WidgetContext, 'i18n'>, unit: StatsUnit, value: number): string {
    if (unit === 'r') return signedR(ctx.i18n.format, value);
    if (unit === 'percent') return percentText(ctx, value);
    return fmtMoney(ctx, value, true);
}

export function approx(text: string, estimated: boolean): string {
    return estimated ? `≈${text}` : text;
}

export function estimatesOf(source: Pick<StatsSource, 'trades' | 'netOf'>): Estimates {
    const results = source.trades.filter((trade) => source.netOf(trade).estimated).map(resultR);
    return { any: results.length > 0, win: results.some((r) => r > 1e-9), loss: results.some((r) => r < -1e-9) };
}
