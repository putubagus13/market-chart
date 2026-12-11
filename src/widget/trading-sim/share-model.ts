// What a share card says, built from the statistics the Stats tab shows. Pure — no DOM. The words and
// numbers are final here, so the SVG writer only lays them out.
import type { LinePoint } from '@luxalgo/vela-ui/line-chart';
import type { WidgetContext } from '../contributions';
import type { MoneyStats, StatsUnit } from './money-stats';
import type { ShareName } from './share-name';
import type { SimTrade } from './sim-engine';
import type { StatsModel } from './sim-stats-model';
import { fmtMoney } from './sim-text';
import { approx, valueText, type Estimates } from './stats-text';
import { SHARE_TEXT } from './share-text';

export type ShareTone = 'profit' | 'breakeven' | 'loss';

/** An average result per trade this close to zero, in risks, reads as breakeven. */
export const BREAKEVEN_R = 0.05;
/** Most points the card's curve keeps. */
export const MAX_CURVE_POINTS = 200;

/** The tone follows the average in R, so it does not change with the unit on screen. */
export function toneOf(avgR: number): ShareTone {
    if (avgR > BREAKEVEN_R) return 'profit';
    if (avgR < -BREAKEVEN_R) return 'loss';
    return 'breakeven';
}

/** At most `max` points, spread evenly, always keeping the first and the last. */
export function thinCurve(points: LinePoint[], max: number = MAX_CURVE_POINTS): LinePoint[] {
    if (points.length <= max) return points;
    const last = points.length - 1;
    return Array.from({ length: max }, (_, i) => points[Math.round((i * last) / (max - 1))]!);
}

/** From the first trade's open to the last one's close, in epoch ms; null with no trades. */
export function tradeRange(trades: readonly SimTrade[]): { from: number; to: number } | null {
    if (trades.length === 0) return null;
    return { from: Math.min(...trades.map((t) => t.openTime)), to: Math.max(...trades.map((t) => t.closeTime ?? t.openTime)) };
}

export interface ShareInput {
    /** Computed for `unit`. */
    money: MoneyStats;
    /** The figures in R: the average and the streaks. */
    model: StatsModel;
    /** The unit on screen; never `percent` without an account. */
    unit: StatsUnit;
    estimates: Estimates;
    /** Already translated: the scope chip, then the method chip when the tab has methods. */
    chips: string[];
    range: { from: number; to: number } | null;
}

export interface ShareFigure {
    id: 'ratio' | 'drawdown' | 'winStreak' | 'lossStreak';
    label: string;
    value: string;
    sub: string | null;
    tone: 'profit' | 'loss' | null;
}

export interface ShareModel {
    tone: ShareTone;
    title: string;
    badge: string;
    heroLabel: string;
    hero: string;
    summary: string;
    balance: string | null;
    chips: string[];
    /** Thinned; the first point is the start. */
    curve: LinePoint[];
    /** Where the dashed zero line sits on the curve's own scale. */
    baseline: number;
    win: { label: string; rate: string; wins: number; losses: number; breakeven: number; legend: [string, string, string] };
    /** Always four: ratio, drawdown, winning streak, losing streak. */
    figures: ShareFigure[];
    footer: { name: string | null; initials: string | null; range: string | null; promo: string | null; url: string | null };
}

function rangeText(locale: string, range: { from: number; to: number }): string {
    const month = new Intl.DateTimeFormat(locale, { month: 'short', year: 'numeric', timeZone: 'UTC' });
    const from = month.format(range.from);
    const to = month.format(range.to);
    return from === to ? from : `${from} – ${to}`;
}

export function buildShareModel(ctx: Pick<WidgetContext, 'i18n'>, input: ShareInput, name: ShareName | null, brand: { url?: string } | null): ShareModel {
    const tr = ctx.i18n;
    const { money, model, unit, estimates } = input;
    // R is exact for a trade without a size; money and percent of it are not.
    const moneyMark = (text: string, estimated: boolean): string => approx(text, estimated && unit !== 'r');
    const tone = toneOf(model.avgR);

    const average = money.count > 0 ? money.net / money.count : 0;
    const hasBalance = unit !== 'r' && money.start !== null && money.current !== null;

    const { avgWin, avgLoss } = money;
    const ratio = avgWin !== null && avgLoss !== null && avgWin > 0 && avgLoss < 0 ? avgWin / -avgLoss : null;
    const figures: ShareFigure[] = [
        {
            id: 'ratio',
            label: tr.t(SHARE_TEXT.ratioLabel),
            value: ratio === null ? '—' : `${tr.format.price(ratio, { decimals: 1 })}×`,
            sub: ratio === null ? null : `${moneyMark(valueText(ctx, unit, avgWin!), estimates.win)} / ${moneyMark(valueText(ctx, unit, avgLoss!), estimates.loss)}`,
            tone: ratio === null ? null : ratio >= 1 ? 'profit' : 'loss',
        },
        {
            id: 'drawdown',
            label: tr.t(SHARE_TEXT.drawdownLabel),
            value: moneyMark(valueText(ctx, unit, -money.drawdown || 0), estimates.any),
            sub: null,
            tone: money.drawdown > 1e-9 ? 'loss' : null,
        },
        { id: 'winStreak', label: tr.t(SHARE_TEXT.winStreakLabel), value: String(model.longestWinningStreak), sub: null, tone: model.longestWinningStreak > 0 ? 'profit' : null },
        { id: 'lossStreak', label: tr.t(SHARE_TEXT.lossStreakLabel), value: String(model.longestLosingStreak), sub: null, tone: model.longestLosingStreak > 0 ? 'loss' : null },
    ];

    return {
        tone,
        title: tr.t(SHARE_TEXT.title),
        badge: tr.t(tone === 'profit' ? SHARE_TEXT.badgeProfit : tone === 'loss' ? SHARE_TEXT.badgeLoss : SHARE_TEXT.badgeBreakeven),
        heroLabel: tr.t(SHARE_TEXT.netLabel),
        hero: moneyMark(valueText(ctx, unit, money.net), estimates.any),
        summary: tr.t(SHARE_TEXT.summary, { count: money.count, avg: moneyMark(valueText(ctx, unit, average), estimates.any) }),
        balance: hasBalance ? tr.t(SHARE_TEXT.balance, { start: fmtMoney(ctx, money.start!), current: approx(fmtMoney(ctx, money.current!), estimates.any) }) : null,
        chips: input.chips,
        curve: thinCurve(money.curve),
        baseline: money.curve[0]?.y ?? 0,
        win: {
            label: tr.t(SHARE_TEXT.winRate),
            rate: tr.format.percent(money.winRate * 100, { decimals: 1, signed: false }),
            wins: money.wins,
            losses: money.losses,
            breakeven: money.breakeven,
            legend: [tr.t(SHARE_TEXT.wins, { count: money.wins }), tr.t(SHARE_TEXT.losses, { count: money.losses }), tr.t(SHARE_TEXT.breakeven, { count: money.breakeven })],
        },
        figures,
        footer: {
            name: name?.display ?? null,
            initials: name?.initials ?? null,
            range: input.range ? rangeText(tr.locale, input.range) : null,
            promo: brand?.url ? tr.t(SHARE_TEXT.promo) : null,
            url: brand?.url ?? null,
        },
    };
}
