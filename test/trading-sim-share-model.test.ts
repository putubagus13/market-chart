// What a share card says: the tone, the figures and their words, built from the same statistics the
// Stats tab shows. The fixtures reproduce the three reference cards.
import { describe, it, expect } from 'vitest';
import { BREAKEVEN_R, MAX_CURVE_POINTS, buildShareModel, thinCurve, toneOf, tradeRange, type ShareInput } from '../src/widget/trading-sim/share-model';
import { normalizeShareName } from '../src/widget/trading-sim/share-name';
import type { MoneyStats } from '../src/widget/trading-sim/money-stats';
import type { StatsModel } from '../src/widget/trading-sim/sim-stats-model';
import type { SimTrade } from '../src/widget/trading-sim/sim-engine';
import type { WidgetContext } from '../src/widget/contributions';
import { createTranslator, registerLocale } from '../src/plugin';
import indonesian from '../src/locales/id';

const ctxOf = (locale = 'en') => ({ i18n: createTranslator({ locale }) }) as Pick<WidgetContext, 'i18n'>;
const en = ctxOf();

function money(over: Partial<MoneyStats>): MoneyStats {
    return {
        count: 0, estimated: 0, net: 0, netPercent: null, start: null, current: null, wins: 0, losses: 0, breakeven: 0, winRate: 0,
        avgWin: null, avgLoss: null, drawdown: 0, drawdownPercent: null, losingStreak: 0, curve: [{ x: 0, y: 0 }, { x: 1, y: 0 }], perTrade: [],
        fees: 0, grossProfit: 0, liquidations: 0, largestLoss: 0, avgLeverage: null, sides: { long: { count: 0, net: 0 }, short: { count: 0, net: 0 } },
        ...over,
    };
}

function stats(over: Partial<StatsModel>): StatsModel {
    return {
        empty: false, total: 0, netR: 0, netPips: 0, avgR: 0, winRate: 0, split: { wins: 0, losses: 0, breakeven: 0 }, maxDrawdownR: 0,
        maxDrawdownPips: 0, longestLosingStreak: 0, longestWinningStreak: 0, equity: [], drawdown: [], bars: [], barsTruncated: false,
        ratios: [], recommendedRR: null, samplesToRecommend: 0, ...over,
    };
}

const input = (over: Partial<ShareInput> = {}): ShareInput => ({
    money: money({}), model: stats({}), unit: 'r', estimates: { any: false, win: false, loss: false }, chips: ['All symbols'], range: null, ...over,
});

/** The first reference: +11.44R over 55 trades. */
const profit = (): ShareInput =>
    input({
        money: money({ count: 55, net: 11.44, wins: 24, losses: 28, breakeven: 3, winRate: 24 / 55, avgWin: 1.55, avgLoss: -0.92, drawdown: 8.64, losingStreak: 5 }),
        model: stats({ avgR: 11.44 / 55, longestWinningStreak: 4, longestLosingStreak: 5 }),
    });

describe('toneOf', () => {
    it('calls an average within half a hundredth of a risk breakeven, either way', () => {
        expect(BREAKEVEN_R).toBe(0.05);
        expect(toneOf(0.05)).toBe('breakeven');
        expect(toneOf(-0.05)).toBe('breakeven');
        expect(toneOf(0)).toBe('breakeven');
    });

    it('calls anything beyond it a profit or a lesson', () => {
        expect(toneOf(0.0501)).toBe('profit');
        expect(toneOf(-0.0501)).toBe('loss');
    });
});

describe('buildShareModel', () => {
    it('reads the profit reference: +11.44R, 43.6% won, a 1.7× win to loss ratio', () => {
        const m = buildShareModel(en, profit(), null, null);
        expect(m.tone).toBe('profit');
        expect(m.badge).toBe('PROFIT');
        expect(m.hero).toBe('+11.44R');
        expect(m.summary).toBe('55 trades · average +0.21R per trade');
        expect(m.win.rate).toBe('43.6%');
        expect(m.win.label).toBe('Win rate');
        expect(m.win).toMatchObject({ wins: 24, losses: 28, breakeven: 3 });
        expect(m.win.legend).toEqual(['24 wins', '28 losses', '3 breakeven']);
        expect(m.figures.map((f) => f.id)).toEqual(['ratio', 'drawdown', 'winStreak', 'lossStreak']);
        expect(m.figures[0]).toMatchObject({ value: '1.7×', sub: '+1.55R / −0.92R', tone: 'profit' });
        expect(m.figures[1]).toMatchObject({ value: '−8.64R', tone: 'loss' });
        expect(m.figures[2]).toMatchObject({ value: '4', tone: 'profit' });
        expect(m.figures[3]).toMatchObject({ value: '5', tone: 'loss' });
        expect(m.balance).toBeNull();
    });

    it('reads the breakeven reference as breakeven although it is positive', () => {
        const m = buildShareModel(en, input({ money: money({ count: 48, net: 0.62 }), model: stats({ avgR: 0.62 / 48 }) }), null, null);
        expect(m.tone).toBe('breakeven');
        expect(m.badge).toBe('BREAKEVEN');
        expect(m.hero).toBe('+0.62R');
    });

    it('reads the loss reference as a lesson', () => {
        const m = buildShareModel(en, input({ money: money({ count: 45, net: -11.7, wins: 14, losses: 30, breakeven: 1, winRate: 14 / 45 }), model: stats({ avgR: -11.7 / 45 }) }), null, null);
        expect(m.tone).toBe('loss');
        expect(m.badge).toBe('LESSON');
        expect(m.hero).toBe('−11.70R');
        expect(m.win.rate).toBe('31.1%');
    });

    it('writes the balance when the unit is money or percent and the trades are one account', () => {
        const base = profit();
        const usd = buildShareModel(en, { ...base, unit: 'usd', money: { ...base.money, start: 10000, current: 11240.5, net: 1240.5 } }, null, null);
        expect(usd.balance).toBe('Balance $10,000.00 → $11,240.50');
        expect(usd.hero).toBe('+$1,240.50');
        const r = buildShareModel(en, { ...base, unit: 'r', money: { ...base.money, start: 10000, current: 11240.5 } }, null, null);
        expect(r.balance).toBeNull();
    });

    it('marks money that includes estimated trades with ≈, and leaves R exact', () => {
        const base = profit();
        const usd = buildShareModel(en, { ...base, unit: 'usd', estimates: { any: true, win: true, loss: false }, money: { ...base.money, net: 100, start: 1000, current: 1100 } }, null, null);
        expect(usd.hero.startsWith('≈')).toBe(true);
        expect(usd.balance).toContain('≈$1,100.00');
        expect(buildShareModel(en, { ...base, estimates: { any: true, win: true, loss: true } }, null, null).hero).toBe('+11.44R');
    });

    it('shows no ratio when a side has no trades', () => {
        const base = profit();
        const m = buildShareModel(en, { ...base, money: { ...base.money, avgLoss: null } }, null, null);
        expect(m.figures[0]).toMatchObject({ value: '—', sub: null, tone: null });
    });

    it('calls a ratio below one a loss in tone', () => {
        const base = profit();
        const m = buildShareModel(en, { ...base, money: { ...base.money, avgWin: 0.5, avgLoss: -1 } }, null, null);
        expect(m.figures[0]).toMatchObject({ value: '0.5×', tone: 'loss' });
    });

    it('leaves the footer bare without a name, a range, or a brand', () => {
        const m = buildShareModel(en, profit(), null, null);
        expect(m.footer).toEqual({ name: null, initials: null, range: null, promo: null, url: null });
    });

    it('fills the footer from the name, the range, and the brand address', () => {
        const range = { from: Date.UTC(2025, 0, 15), to: Date.UTC(2026, 10, 3) };
        const m = buildShareModel(en, { ...profit(), range }, normalizeShareName('putubagus'), { url: 'chartlab.disatu.xyz' });
        expect(m.footer).toEqual({ name: '@putubagus', initials: 'PU', range: 'Jan 2025 – Nov 2026', promo: 'Free backtesting at', url: 'chartlab.disatu.xyz' });
        const same = buildShareModel(en, { ...profit(), range: { from: Date.UTC(2026, 10, 1), to: Date.UTC(2026, 10, 28) } }, null, null);
        expect(same.footer.range).toBe('Nov 2026');
    });

    it('keeps the chips as given and thins the curve', () => {
        const curve = Array.from({ length: 2000 }, (_, i) => ({ x: i, y: i % 7 }));
        const m = buildShareModel(en, { ...profit(), chips: ['BTCUSDT', 'S&R'], money: { ...profit().money, curve } }, null, null);
        expect(m.chips).toEqual(['BTCUSDT', 'S&R']);
        expect(m.curve.length).toBeLessThanOrEqual(MAX_CURVE_POINTS);
        expect(m.baseline).toBe(0);
    });

    it('speaks Indonesian with the references\' words and decimal comma', () => {
        const off = registerLocale(indonesian);
        try {
            const id = ctxOf('id');
            const m = buildShareModel(id, profit(), null, null);
            expect(m.hero).toBe('+11,44R');
            expect(m.summary).toBe('55 trade · rata-rata +0,21R per trade');
            expect(m.heroLabel).toBe('Hasil bersih');
            expect(m.figures.map((f) => f.label)).toEqual(['Untung : Rugi', 'Drawdown maks', 'Streak menang', 'Streak kalah']);
            expect(m.win.legend).toEqual(['24 menang', '28 kalah', '3 impas']);
            const even = buildShareModel(id, input({ money: money({ count: 48, net: 0.62 }), model: stats({ avgR: 0.013 }) }), null, null);
            expect(even.badge).toBe('IMPAS');
        } finally {
            off();
        }
    });
});

describe('thinCurve', () => {
    it('keeps a short curve as it is', () => {
        const points = [{ x: 0, y: 0 }, { x: 1, y: 2 }, { x: 2, y: 1 }];
        expect(thinCurve(points)).toEqual(points);
    });

    it('cuts a long curve to the limit, keeping its first and last points and its order', () => {
        const points = Array.from({ length: 2000 }, (_, i) => ({ x: i, y: Math.sin(i) }));
        const thin = thinCurve(points);
        expect(thin.length).toBeLessThanOrEqual(MAX_CURVE_POINTS);
        expect(thin[0]).toEqual(points[0]);
        expect(thin[thin.length - 1]).toEqual(points[1999]);
        expect(thin.every((p, i) => i === 0 || p.x > thin[i - 1]!.x)).toBe(true);
    });
});

describe('tradeRange', () => {
    const trade = (openTime: number, closeTime: number): SimTrade =>
        ({ id: 't', symbol: 'BTC', timeframe: '60', side: 'long', entry: 1, sl: 0, tp: 2, openTime, closeTime, pip: 1, mfe: 0, mae: 0 }) as SimTrade;

    it('runs from the first open to the last close', () => {
        expect(tradeRange([trade(300, 400), trade(100, 200), trade(250, 900)])).toEqual({ from: 100, to: 900 });
    });

    it('is null with no trades', () => {
        expect(tradeRange([])).toBeNull();
    });
});
