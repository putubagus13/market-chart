// @vitest-environment jsdom
// The simulator's Stats tab: the plain-language answers, the balance and per-trade charts, the
// lessons, and the technical figures under Details, scoped by method and symbol.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { SimStatsView } from '../src/widget/trading-sim/sim-stats-view';
import { PipSizes } from '../src/widget/trading-sim/pip-sizes';
import { MethodBook } from '../src/widget/trading-sim/methods';
import { NO_METHOD } from '../src/widget/trading-sim/method-cards';
import { computeStats } from '../src/widget/trading-sim/sim-stats';
import { signedR } from '../src/widget/trading-sim/sim-stats-model';
import type { SimTrade } from '../src/widget/trading-sim/sim-engine';
import type { WidgetContext } from '../src/widget/contributions';
import { createTranslator, registerLocale } from '../src/plugin';

(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
};

/** A closed long with risk 10 (entry 100, stop 90) and no size: a TP exit at 120 (+2R), an SL exit at 90 (−1R). */
function closed(i: number, outcome: 'tp' | 'sl', over: Partial<SimTrade> = {}): SimTrade {
    return {
        id: `t${i}`, symbol: 'BTC', timeframe: '60', side: 'long', entry: 100, sl: 90, tp: 120, openTime: 0, pip: 1,
        closeTime: i + 1, exit: outcome === 'tp' ? 120 : 90, outcome, mfe: outcome === 'tp' ? 20 : 0, mae: outcome === 'sl' ? 10 : 0, ...over,
    };
}
const SEQ: Array<'tp' | 'sl'> = ['tp', 'sl', 'sl', 'sl', 'tp', 'tp', 'sl'];
const sequence = (): SimTrade[] => SEQ.map((o, i) => closed(i, o));
const money = { notional: 1000, leverage: 10, feeRate: 0.05 };
/** A sized long that left at 104: +38.98 after fees. */
const won = (i: number, over: Partial<SimTrade> = {}): SimTrade => closed(i, 'tp', { ...money, exit: 104, outcome: 'manual', ...over });

const format = createTranslator({ locale: 'en' }).format;
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function setup(locale = 'en') {
    const host = document.createElement('div');
    document.body.append(host);
    const toast = vi.fn();
    let i18n = createTranslator({ locale });
    const ctx = { host, get i18n() { return i18n; }, toast, stateChanged: () => {} } as unknown as WidgetContext;
    const pips = new PipSizes();
    const view = new SimStatsView(ctx, pips);
    host.append(view.el);
    const $ = <T extends Element = HTMLElement>(sel: string) => view.el.querySelector<T>(sel);
    const $$ = (sel: string) => view.el.querySelectorAll(sel);
    const section = (name: string): HTMLElement => $(`[data-section="${name}"]`)!;
    const text = (name: string): string => section(name).textContent ?? '';
    const shown = (el: Element | null): boolean => !!el && !el.closest('[hidden]');
    const unit = async (u: 'usd' | 'r' | 'percent'): Promise<void> => {
        $<HTMLElement>(`[data-unit="${u}"]`)!.click();
        await flush();
    };
    const relocale = (next: string): void => void (i18n = createTranslator({ locale: next }));
    return { host, view, pips, toast, $, $$, section, text, shown, unit, relocale };
}

function withMethods() {
    const s = setup();
    const book = new MethodBook();
    const a = book.add('S&R', 1);
    const b = book.add('Breakout', 1);
    if (!a.ok || !b.ok) throw new Error('add');
    return { ...s, book, A: a.method.id, B: b.method.id };
}

afterEach(() => document.body.replaceChildren());

describe('the Stats tab', () => {
    it("opens on the active method across all symbols, with its balance", () => {
        const m = withMethods();
        const trades = [
            won(0, { methodId: m.A }),
            closed(1, 'tp', { ...money, feeRate: 0, exit: 100, outcome: 'manual', symbol: 'ETH', methodId: m.A }),
            closed(2, 'sl', { methodId: m.B }),
        ];
        m.view.render(trades, 'BTC', { book: m.book, follow: m.A });
        expect(m.text('net')).toContain('10,038.98');
        expect(m.text('net')).toContain('2 trades');
        expect(m.text('balance')).toContain('Balance after each trade');
    });

    it('shows the balance when there are no methods to mix', () => {
        const s = setup();
        s.view.render([won(0)], 'BTC', { book: new MethodBook(), follow: 'all' });
        expect(s.text('net')).toContain('10,038.98');
        s.view.render([won(0)], 'BTC');
        expect(s.text('net')).toContain('10,038.98');
    });

    it('answers how often, how large and how far, in plain words', () => {
        const s = setup();
        s.view.render([won(0), won(1), closed(2, 'sl', { ...money, exit: 90, symbol: 'BTC' })], 'BTC');
        expect(s.text('winrate')).toContain('How often do you win?');
        expect(s.text('winrate')).toContain('66.7%');
        expect(s.$('.vela-sim-split')!.getAttribute('aria-label')).toContain('2 wins · 1 loss');
        expect(s.text('sizes')).toContain('+$38.98');
        expect(s.text('sizes')).toContain('−$100.95');
        expect(s.text('sizes')).toContain('No: the average loss is 2.6× the average win.');
        expect(s.text('fall')).toContain('−$100.95');
        expect(s.text('fall')).toContain('1.0% of the start balance');
        expect(s.text('fall')).toContain('Longest losing streak: 1 trade');
        expect(s.view.el.textContent).not.toContain('NaN');
    });

    it('says so when there is no loss or no win to compare', () => {
        const s = setup();
        s.view.render([won(0)], 'BTC');
        expect(s.text('sizes')).toContain('No losing trades yet.');
        s.view.render([closed(0, 'sl')], 'BTC');
        expect(s.text('sizes')).toContain('No winning trades yet.');
    });

    it('switches between USD, R and percent, and keeps the choice', async () => {
        const s = setup();
        s.view.render([won(0)], 'BTC');
        expect(s.text('net')).toContain('+$38.98');
        await s.unit('r');
        expect(s.text('net')).toMatch(/\+0\.40R/);
        expect(s.text('sizes')).toMatch(/\+0\.40R/);
        s.view.render([won(0), won(1)], 'BTC'); // a replay step re-renders
        expect(s.text('net')).toMatch(/\+0\.80R/);
        await s.unit('percent');
        expect(s.text('net')).toContain('+0.78%');
        expect(s.$('[data-unit="percent"]')!.getAttribute('data-state')).toBe('on');
    });

    it('hides balance and percent for All methods and for one symbol', async () => {
        const m = withMethods();
        m.view.render([won(0, { methodId: m.A })], 'BTC', { book: m.book, follow: m.A });
        await m.unit('percent');
        for (const narrow of [() => m.view.setMethodFilter('all'), () => m.view.setScope('symbol')]) {
            m.view.setMethodFilter(m.A);
            m.view.setScope('all');
            expect(m.$('[data-unit="percent"]')!.hidden).toBe(false);
            expect(m.text('net')).toContain('10,038.98');
            narrow();
            await flush(); // the unit group applies on a microtask
            expect(m.text('net')).not.toContain('10,0');
            expect(m.text('net')).toContain('+$38.98'); // percent falls back to money
            expect(m.text('balance')).toContain('Result after each trade');
            expect(m.text('fall')).not.toContain('of the start balance');
            expect(m.$('[data-unit="percent"]')!.hidden).toBe(true);
            expect(m.$('[data-unit="usd"]')!.getAttribute('data-state')).toBe('on');
        }
    });

    it('marks estimated money with ≈ and a footnote', async () => {
        const s = setup();
        s.view.render([closed(0, 'tp')], 'BTC'); // no size: +2R at the assumed $100
        expect(s.text('net')).toContain('≈+$200.00');
        expect(s.text('net')).toContain('≈$10,200.00');
        expect(s.text('sizes')).toContain('≈+$200.00');
        expect(s.shown(s.$('[data-footnote="estimated"]'))).toBe(true);
        await s.unit('r');
        expect(s.text('net')).not.toContain('≈+2.00R'); // R is exact
        s.view.render([won(0)], 'BTC');
        expect(s.view.el.textContent).not.toContain('≈');
        expect(s.$('[data-footnote="estimated"]')).toBeNull();
    });

    it('draws one balance line and one bar per trade, newest 50', () => {
        const s = setup();
        s.view.render(Array.from({ length: 60 }, (_, i) => won(i)), 'BTC');
        expect(s.section('balance').querySelectorAll('[data-slot="line-chart"]')).toHaveLength(1);
        expect(s.section('pertrade').querySelectorAll('[data-slot="bar-chart"]')).toHaveLength(1);
        expect(s.text('pertrade')).toContain('Newest 50 of 60 trades');
    });

    it('does not repeat the share of the start balance when the unit is already percent', async () => {
        const s = setup();
        s.view.render([won(0), closed(1, 'sl', { ...money, exit: 90 })], 'BTC');
        await s.unit('percent');
        expect(s.text('fall')).toContain('−1.01%');
        expect(s.text('fall')).not.toContain('of the start balance');
        await s.unit('r');
        expect(s.text('fall')).toContain('1.0% of the start balance');
    });

    it('numbers the balance line only where a trade is', () => {
        const size = (name: 'clientWidth' | 'clientHeight', value: number) => Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: () => value });
        size('clientWidth', 856); // 7 axis steps: 3 trades do not divide into them
        size('clientHeight', 170);
        try {
            const s = setup();
            s.view.render([won(0), won(1), won(2)], 'BTC');
            const labels = [...s.section('balance').querySelectorAll('[data-slot="line-chart-label"]')].map((l) => l.textContent ?? '');
            expect(labels.filter((l) => /^\d+$/.test(l))).toEqual(['0', '3']);
            expect(s.section('balance').querySelector('[data-slot="line-chart-line"]')!.getAttribute('d')).toContain('C');
        } finally {
            delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
            delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
        }
    });

    it('says what to learn', () => {
        const s = setup();
        s.view.render([won(0), closed(1, 'sl', { ...money, exit: 90.5, liquidated: true }), closed(2, 'sl')], 'BTC');
        const lessons = [...s.section('lessons').querySelectorAll('li')].map((li) => li.textContent);
        expect(lessons.length).toBeGreaterThanOrEqual(2);
        expect(lessons.join(' ')).toContain('1 trade was liquidated.');
        expect(lessons.join(' ')).toContain('Only 3 trades so far.');
        expect(lessons.join(' ')).toContain('1 trade has no size');
    });

    it('reads the lessons from the money, whatever unit is shown', async () => {
        const s = setup();
        // A win by price that the fees turn into a loss.
        s.view.render([won(0, { exit: 100.05 })], 'BTC');
        const before = s.text('lessons');
        expect(before).toContain('You lost money');
        await s.unit('r');
        expect(s.text('lessons')).toBe(before);
    });

    it("keeps the technical figures under Details, equal to today's", () => {
        const s = setup();
        s.view.render(sequence(), 'BTC');
        const stats = computeStats(sequence(), { pipOf: (t) => s.pips.pipOf(t) });
        const details = s.section('details') as HTMLDetailsElement;
        expect(details.open).toBe(false);
        expect(details.textContent).toContain(signedR(format, stats.netR));
        expect(details.textContent).toContain(format.price(stats.netPips, { decimals: 1 }));
        expect(details.textContent).toContain(String(stats.longestLosingStreak));
        expect(s.$('[data-figure="liquidations"]')!.textContent).toContain('0');
        expect(s.$('[data-figure="fees"]')!.textContent).toContain('$0.00');
        expect(s.$('[data-figure="leverage"]')!.textContent).toContain('—');
        details.open = true;
        s.view.render([...sequence(), won(7, { liquidated: true, exit: 90.5, outcome: 'sl' })], 'BTC');
        expect((s.section('details') as HTMLDetailsElement).open).toBe(true);
        expect(s.$('[data-figure="liquidations"]')!.textContent).toContain('1');
        expect(s.$('[data-figure="leverage"]')!.textContent).toContain('10x');
        expect(s.$('[data-figure="largest-loss"]')!.textContent).toContain('−$100.50');
    });

    it('renders an empty state with no trades, the pip size still reachable', () => {
        const s = setup();
        s.view.render([], 'BTC');
        expect([...s.$$('[data-slot="empty"]')].filter(s.shown)).toHaveLength(1);
        expect([...s.$$('[data-slot="line-chart"], [data-slot="bar-chart"], [data-figure]')].filter(s.shown)).toHaveLength(0);
        expect(s.shown(s.$('.vela-sim-pip'))).toBe(true);
        expect(s.view.el.textContent).not.toContain('NaN');
    });

    it('relabels everything when the language changes', () => {
        const off = registerLocale({ locale: 'xx', messages: { 'widget.sim.scope.symbol': 'XX symbol', 'widget.sim.stats.balanceTitle': 'XX balance', 'widget.sim.stats.emptyTitle': 'XX empty' } });
        try {
            const s = setup();
            s.view.render([], 'BTC');
            s.relocale('xx');
            s.view.render([], 'BTC');
            expect(s.view.el.textContent).toContain('XX symbol');
            expect(s.view.el.textContent).toContain('XX empty');
            s.view.render(sequence(), 'BTC');
            expect(s.view.el.textContent).toContain('XX balance');
        } finally {
            off();
        }
    });

    it('labels each legend key on its own, whatever the sentence looks like', () => {
        const off = registerLocale({ locale: 'xy', messages: { 'widget.sim.stats.split': '{wins}W、{losses}L、{breakeven}B' } });
        try {
            const s = setup('xy');
            s.view.render(sequence(), 'BTC');
            expect([...s.$$('.vela-sim-key')].map((k) => k.textContent)).toEqual(['3 wins', '4 losses', '0 breakeven']);
        } finally {
            off();
        }
    });

    it('marks exactly one recommended ratio', () => {
        const s = setup();
        const trades: SimTrade[] = [];
        for (let i = 0; i < 4; i += 1) trades.push(closed(i, 'sl', { mfe: 30 }));
        for (let i = 4; i < 8; i += 1) trades.push(closed(i, 'sl', { mfe: 15 }));
        for (let i = 8; i < 12; i += 1) trades.push(closed(i, 'sl', { mfe: 0 }));
        s.view.render(trades, 'BTC');
        const recommended = [...s.$$('.vela-sim-ratio[data-recommended]')];
        expect(recommended).toHaveLength(1);
        expect(recommended[0]!.textContent!.trim().startsWith('1:1.5')).toBe(true);
    });

    it('pip size refuses unparseable text and zero, and only empty resets it', () => {
        const s = setup();
        s.view.render([closed(0, 'tp')], 'BTC');
        s.pips.set('BTC', 10);
        const commit = (value: string): void => {
            const input = s.$<HTMLInputElement>('.vela-sim-pip input')!;
            input.value = value;
            input.dispatchEvent(new Event('change'));
        };
        for (const bad of ['abc', '-', '-3', '0', '1,5']) {
            s.toast.mockClear();
            commit(bad);
            expect(s.pips.get('BTC'), bad).toBe(10);
            expect(s.toast, bad).toHaveBeenCalledWith(expect.any(String), 'error');
        }
        commit('');
        expect(s.pips.get('BTC')).toBeUndefined();
    });

    it('counts pips with the saved pip size', () => {
        const s = setup();
        s.view.render([closed(0, 'tp')], 'BTC');
        expect(s.$('[data-figure="pips"]')!.textContent).toContain('20.0');
        const input = s.$<HTMLInputElement>('.vela-sim-pip input')!;
        input.value = '10';
        input.dispatchEvent(new Event('change'));
        expect(s.pips.get('BTC')).toBe(10);
        s.view.render([closed(0, 'tp')], 'BTC');
        expect(s.$('[data-figure="pips"]')!.textContent).toContain('2.0');
        expect(s.$('[data-figure="pips"]')!.textContent).not.toContain('20.0');
    });

    it('keeps the pip size field and what is typed in it across re-renders', () => {
        const s = setup();
        s.view.render([closed(0, 'tp')], 'BTC');
        const input = s.$<HTMLInputElement>('.vela-sim-pip input')!;
        input.focus();
        input.value = '1';
        s.view.render([closed(0, 'tp'), closed(1, 'sl')], 'BTC'); // a replay step re-renders
        expect(s.$<HTMLInputElement>('.vela-sim-pip input')).toBe(input);
        expect(input.value).toBe('1');
    });
});

describe('statistics per method and symbol', () => {
    const net = (s: ReturnType<typeof setup>): string => s.text('net');

    it('the method filter narrows the statistics', () => {
        const m = withMethods();
        const trades = [closed(1, 'tp', { methodId: m.A }), closed(2, 'tp', { methodId: m.A }), closed(3, 'sl', { methodId: m.B })];
        m.view.render(trades, 'BTC', { book: m.book, follow: 'all' });
        expect(net(m)).toContain('+$300.00');
        m.view.setMethodFilter(m.A);
        expect(net(m)).toContain('+$400.00');
        m.view.setMethodFilter(m.B);
        expect(net(m)).toContain('−$100.00');
    });

    it('"No method" counts trades with no method or a deleted one', () => {
        const m = withMethods();
        const trades = [closed(1, 'tp'), closed(2, 'sl', { methodId: 'm_gone' }), closed(3, 'tp', { methodId: m.A })];
        m.view.render(trades, 'BTC', { book: m.book, follow: NO_METHOD });
        expect(net(m)).toContain('+$100.00');
    });

    it('the symbol filter applies inside a method', () => {
        const m = withMethods();
        const trades = [closed(1, 'tp', { methodId: m.A }), closed(2, 'sl', { methodId: m.A, symbol: 'ETH' })];
        m.view.render(trades, 'BTC', { book: m.book, follow: m.A });
        expect(net(m)).toContain('+$100.00');
        m.view.setScope('symbol');
        expect(net(m)).toContain('+$200.00');
    });

    it('the filter follows the active method until the user picks one', () => {
        const m = withMethods();
        const trades = [closed(1, 'tp', { methodId: m.A }), closed(2, 'sl', { methodId: m.B })];
        m.view.render(trades, 'BTC', { book: m.book, follow: m.A });
        expect(net(m)).toContain('+$200.00');
        m.view.render(trades, 'BTC', { book: m.book, follow: m.B });
        expect(net(m)).toContain('−$100.00');
        m.view.setMethodFilter('all');
        m.view.render(trades, 'BTC', { book: m.book, follow: m.A });
        expect(net(m)).toContain('+$100.00');
    });

    it("uses each method's own account", () => {
        const m = withMethods();
        m.book.setAccount(m.A, { startBalance: 1000 });
        m.view.render([closed(1, 'tp', { methodId: m.A })], 'BTC', { book: m.book, follow: m.A });
        expect(net(m)).toContain('≈+$20.00'); // assumed risk: 1% of 1,000
        expect(net(m)).toContain('$1,000.00');
    });

    it('shows the method picker only when there are methods', () => {
        const m = withMethods();
        const picker = () => m.$('.vela-sim-method-filter');
        m.view.render([], 'BTC', { book: m.book, follow: 'all' });
        expect(m.shown(picker())).toBe(true);
        m.view.render([], 'BTC', { book: new MethodBook(), follow: 'all' });
        expect(m.shown(picker())).toBe(false);
        m.view.render([], 'BTC');
        expect(m.shown(picker())).toBe(false);
    });
});

describe('sharing the result', () => {
    const made: Blob[] = [];

    beforeEach(() => {
        made.length = 0;
        URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
            made.push(blob as Blob);
            return `blob:stats/${made.length}`;
        });
        URL.revokeObjectURL = vi.fn();
    });

    const control = (s: ReturnType<typeof setup>): HTMLElement | null => s.$<HTMLElement>('[data-action="share"]');
    const dialog = (s: ReturnType<typeof setup>): HTMLElement | null => s.host.querySelector<HTMLElement>('[data-slot="dialog-content"]');
    /** Open the dialog from the tab, and read the SVG its preview shows. */
    async function preview(s: ReturnType<typeof setup>): Promise<string> {
        control(s)!.click();
        await vi.waitFor(() => expect(dialog(s)).not.toBeNull());
        const src = dialog(s)!.querySelector<HTMLImageElement>('img[data-part="preview"]')!.src;
        const svg = await made[Number(src.split('/').pop()) - 1]!.text();
        dialog(s)!.querySelector<HTMLElement>('[data-action="cancel"]')!.click();
        await vi.waitFor(() => expect(dialog(s)).toBeNull());
        return svg;
    }

    it('offers Share only when there is a result to share', () => {
        const s = setup();
        s.view.render([], 'BTC');
        expect(s.shown(control(s))).toBe(false);
        s.view.render(sequence(), 'BTC');
        expect(s.shown(control(s))).toBe(true);
        s.view.render([], 'BTC');
        expect(s.shown(control(s))).toBe(false);
    });

    it('puts a share icon before the label of the Share button', () => {
        const s = setup();
        s.view.render(sequence(), 'BTC');
        const button = control(s)!;
        const icon = button.querySelector('svg');
        expect(icon).not.toBeNull();
        expect(button.textContent?.trim()).toBe('Share');
        expect(button.firstElementChild?.contains(icon)).toBe(true); // the icon comes first, the label after it
    });

    it('opens the Share dialog inside the chart when it is pressed', async () => {
        const s = setup();
        s.view.render(sequence(), 'BTC');
        expect(dialog(s)).toBeNull();
        control(s)!.click();
        await vi.waitFor(() => expect(dialog(s)).not.toBeNull());
        expect(dialog(s)!.querySelector('[data-field="name"]')).not.toBeNull();
    });

    // The card must say what the tab says: a number that differs between the two is a wrong answer to share.
    it.each([
        ['usd', () => [won(0), won(1), closed(2, 'sl', { ...money }), won(3)]],
        ['r', () => sequence()],
        ['percent', () => [won(0), won(1), closed(2, 'sl', { ...money }), won(3)]],
    ] as const)('shows the figures the tab shows, in %s', async (unit, trades) => {
        const s = setup();
        s.view.render(trades(), 'BTC');
        await s.unit(unit);
        expect(s.view.el.querySelector<HTMLElement>(`[data-unit="${unit}"]`)!.getAttribute('data-state')).toBe('on');
        const hero = s.section('net').querySelector('.vela-sim-hero')!.textContent!;
        const winRate = s.section('winrate').querySelector('.vela-sim-big')!.textContent!;
        const drawdown = s.section('fall').querySelector('.vela-sim-big')!.textContent!;
        expect(hero).not.toBe('');
        const svg = await preview(s);
        expect(svg).toContain(`>${hero}<`);
        expect(svg).toContain(`>${winRate}<`);
        expect(svg).toContain(drawdown);
    });

    it('names the scope on the card: all symbols, or the chart symbol', async () => {
        const s = setup();
        s.view.render(sequence().map((trade) => ({ ...trade, symbol: 'BINANCE:BTCUSDT' })), 'BINANCE:BTCUSDT');
        expect(await preview(s)).toContain('All symbols');
        s.view.setScope('symbol');
        expect(await preview(s)).toContain('>BTCUSDT<');
    });
});
