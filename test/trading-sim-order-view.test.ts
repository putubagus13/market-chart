// @vitest-environment jsdom
// The order ticket on a session with no panel around it: what it shows of the draft, and what
// typing and clicking in it do.
import { afterEach, describe, expect, it } from 'vitest';
import { maxLeverageForStop } from '../src/widget/trading-sim/money';
import { OrderView } from '../src/widget/trading-sim/order-view';
import { fmtMoney } from '../src/widget/trading-sim/sim-text';
import { setupSession, flush, nextBar, LAST_CLOSE } from './support/sim-harness';

function mount() {
    const t = setupSession();
    const asked: string[] = [];
    const view = new OrderView(t.ctx, t.session, { onAccount: (field) => asked.push(field) });
    t.host.append(view.el);
    t.session.subscribe(() => view.render());
    view.render();
    const el = <T extends HTMLElement = HTMLElement>(selector: string): T => t.host.querySelector<T>(selector)!;
    const field = (name: string): HTMLInputElement => el<HTMLInputElement>(`[data-sim="${name}"]`);
    const row = (name: string): string => el(`[data-row="${name}"]`).textContent!;
    const click = (selector: string): void => el<HTMLButtonElement>(selector).click();
    const type = (name: string, text: string): void => {
        field(name).value = text;
        field(name).dispatchEvent(new Event('change'));
    };
    const pick = async (label: string): Promise<void> => {
        [...t.host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label)!.click();
        await flush();
    };
    const money = (v: number): string => fmtMoney(t.ctx, v);
    const place = (): HTMLButtonElement => el<HTMLButtonElement>('[data-sim="place"]');
    return { ...t, view, asked, el, field, row, click, type, pick, money, place };
}

describe('the order ticket', () => {
    afterEach(() => document.body.replaceChildren());

    it('shows what the order costs and pays, net of fees', async () => {
        const t = mount();
        await t.session.openDraft('long');
        const q = t.session.quote()!;
        expect(t.row('notional')).toContain(t.money(q.notional));
        expect(t.row('margin')).toContain(t.money(q.margin));
        expect(t.row('stop')).toContain(t.money(Math.abs(q.stopNet)));
        expect(t.row('target')).toContain(t.money(q.targetNet));
        expect(t.row('fees')).toContain(t.money(q.fees));
        expect(t.row('liq')).toContain(t.ctx.i18n.format.price(q.liqPrice!, { decimals: 2 }));
        expect(t.el('[data-sim="available"]').textContent).toContain('$10,000.00');
        t.session.setPrefs({ leverage: 1 });
        expect(t.row('liq')).toContain('—');
    });

    it('opens a draft with Buy, and turns it over with Sell', async () => {
        const t = mount();
        t.click('[data-sim="side-long"]');
        await flush();
        expect(t.session.draft!.side).toBe('long');
        const { sl, tp } = t.session.draft!;
        t.click('[data-sim="side-short"]');
        await flush();
        expect(t.session.draft!.side).toBe('short');
        expect(t.session.draft!.sl).toBeCloseTo(2 * LAST_CLOSE - sl, 9);
        expect(t.session.draft!.tp).toBeCloseTo(2 * LAST_CLOSE - tp, 9);
        expect([t.el('[data-sim="side-long"]').getAttribute('aria-pressed'), t.el('[data-sim="side-short"]').getAttribute('aria-pressed')]).toEqual(['false', 'true']);
        expect(t.place().textContent).toBe('Place sell order');
    });

    it('shows the stop and target distances in percent and R', async () => {
        const t = mount();
        await t.session.openDraft('long');
        t.type('sl', '99.9');
        t.type('tp', '105.9');
        expect(t.field('sl').value).toBe('99.90');
        expect(t.el('[data-sim="sl-hint"]').textContent).toBe('−1.96%');
        expect(t.el('[data-sim="tp-hint"]').textContent).toBe('+3.93% · 2.00R');
    });

    it('sizes by margin or risk, keeping the position when the mode changes', async () => {
        const t = mount();
        await t.session.openDraft('long');
        expect(t.field('amount').value).toBe('100');
        expect(t.el('[data-sim="amount-hint"]').textContent).toBe('= 1.00% of balance');
        const { notional } = t.session.quote()!;
        await t.pick('Margin $');
        expect(t.session.prefs.mode).toBe('margin');
        expect(t.session.quote()!.notional).toBeCloseTo(notional, 0);
        await t.pick('Risk %');
        expect(t.session.prefs).toMatchObject({ mode: 'riskPct', amount: 1 });
        expect(t.el('[data-sim="amount-hint"]').textContent).toBe('= $100.00 at risk');
    });

    it('takes the leverage from the field, a quick value, or refuses it', async () => {
        const t = mount();
        await t.session.openDraft('long');
        t.type('leverage-input', '33');
        expect(t.session.prefs.leverage).toBe(33);
        t.click('[data-lev="100"]');
        expect(t.session.prefs.leverage).toBe(100);
        expect(t.field('leverage-input').value).toBe('100');
        t.type('leverage-input', '151');
        expect(t.session.prefs.leverage).toBe(100);
        expect(t.field('leverage-input').value).toBe('100');
        expect(t.toasts[t.toasts.length - 1]![1]).toBe('error');
    });

    it('fixes a stop beyond the liquidation price in one click', async () => {
        const t = mount();
        await t.session.openDraft('long');
        t.session.setPrefs({ leverage: 150 });
        t.click('[data-warning="liquidation"] button[data-fix]');
        const d = t.session.draft!;
        expect(t.session.prefs.leverage).toBe(maxLeverageForStop(d.side, d.entry, d.sl));
        expect(t.host.querySelector('[data-warning="liquidation"]')).toBeNull();
    });

    it('offers the leverage that fits when the margin does not, and holds the order back', async () => {
        const t = mount();
        await t.session.openDraft('long');
        t.session.setPrefs({ amount: 500, leverage: 1 });
        expect(t.place().disabled).toBe(true);
        t.click('[data-warning="margin"] button[data-fix]');
        expect(t.session.prefs.leverage).toBeGreaterThan(1);
        expect(t.host.querySelector('[data-warning="margin"]')).toBeNull();
        expect(t.place().disabled).toBe(false);
    });

    it('keeps the previous amount when the text is not a number', async () => {
        const t = mount();
        await t.session.openDraft('long');
        t.type('amount', '1,5');
        expect(t.session.prefs.amount).toBe(100);
        expect(t.field('amount').value).toBe('100');
        expect(t.toasts[t.toasts.length - 1]![1]).toBe('error');
        t.type('sl', 'abc');
        expect(t.field('sl').value).toBe(t.session.draft!.sl.toFixed(2));
        expect(t.toasts[t.toasts.length - 1]![1]).toBe('error');
    });

    /** A trade that was stopped out; saved before sizes existed unless `size` is given. */
    const lost = (id: string, size: object = {}) => ({ id, symbol: 'BTCUSDT', timeframe: '60', side: 'long' as const, entry: 100, sl: 98, tp: 104, openTime: 1, pip: 0.01, mfe: 0, mae: 2, closeTime: 2, exit: 98, outcome: 'sl' as const, ...size });

    it('blames the assumed risk when older trades used up the balance, since no start balance would bring it back', async () => {
        const t = mount();
        // 100 losses of 1R without a size, each at the default 1% of the start balance: nothing is left, however large it is.
        t.engine.importRecords({ trades: Array.from({ length: 100 }, (_, i) => lost(`o${i}`)), orders: [] });
        t.session.methods.setAccount(null, { startBalance: 1_000_000 });
        await t.session.openDraft('long');
        expect(t.place().disabled).toBe(true);
        expect(t.el('[data-warning="no-balance"]').textContent).toContain('Lower the risk assumed for older trades');
        t.click('[data-warning="no-balance"] button[data-fix]');
        expect(t.asked).toEqual(['estimateRisk']);
        // An order placed some other way is refused with the same reason.
        expect(t.session.placeDraft({ tags: '', note: '' })).toBe(false);
        expect(t.el('.vela-sim-warn').textContent).toContain('Lower the risk assumed for older trades');
        // Doing what it says lets the order through.
        t.session.methods.setAccount(null, { estimateRisk: 10 });
        expect(t.host.querySelector('[data-warning="no-balance"]')).toBeNull();
        expect(t.place().disabled).toBe(false);
    });

    it('asks for a higher start balance when trades with a size used it up', async () => {
        const t = mount();
        t.session.methods.setAccount(null, { startBalance: 100 });
        t.engine.importRecords({ trades: [lost('o1', { notional: 10_000, leverage: 100, feeRate: 0.05 })], orders: [] });
        await t.session.openDraft('long');
        expect(t.place().disabled).toBe(true);
        expect(t.el('[data-warning="no-balance"]').textContent).toContain('Raise its start balance');
        t.click('[data-warning="no-balance"] button[data-fix]');
        expect(t.asked).toEqual(['startBalance']);
    });

    it('keeps a typed stop while the replay steps', async () => {
        const t = mount();
        await t.session.openDraft('long');
        t.field('sl').focus();
        t.field('sl').value = '99.12';
        t.emitChart('bar', nextBar(1, 101, 103, 102));
        expect(t.field('sl').value).toBe('99.12');
    });

    it('places the order and clears the note', async () => {
        const t = mount();
        await t.session.openDraft('long');
        t.field('note').value = 'why';
        t.click('[data-sim="place"]');
        expect(t.engine.openTrades).toHaveLength(1);
        expect(t.engine.openTrades[0]!.note).toBe('why');
        expect(t.field('note').value).toBe('');
    });
});
