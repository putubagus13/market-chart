// The simulator's Methods tab: one card per trading method with its trades, win rate and net result, a "No method"
// card for trades without one, and a form to add methods. Each card is also a demo account, with its balance and
// its settings. Picking a card's Continue hands the method to the panel.
import { msg } from '../../core/i18n/message';
import type { MessageLike } from '../../core/i18n/types';
import type { WidgetContext } from '../contributions';
import { injectChromeStyles } from '../../ui/chromeStyles';
import { css } from '@luxalgo/vela-ui/css';
import { t } from '@luxalgo/vela-ui/t';
import { createButton } from '@luxalgo/vela-ui/button';
import { createInput } from '@luxalgo/vela-ui/input';
import { balanceCurve, cleanAccountSettings, resolveAccount, type AccountSettings } from './account';
import { timeframeLabel } from '../timeframe';
import { methodSummary, tradesOfMethod, MAX_METHODS, NO_METHOD, type AddResult, type MethodBook, type SimMethod } from './methods';

export { NO_METHOD };
import type { SimTrade } from './sim-engine';
import { signedR } from './sim-stats-model';
import { fmtMoney } from './sim-text';

export const METHOD_TEXT = {
    tabMethods: msg('widget.sim.tab.methods', 'Methods'),
    addMethod: msg('widget.sim.method.add', 'Add method'),
    methodName: msg('widget.sim.method.name', 'Method name'),
    methodHint: msg('widget.sim.method.hint', 'e.g. S&R, Breakout'),
    methodEmpty: msg('widget.sim.method.empty', 'Name the method first'),
    methodDuplicate: msg('widget.sim.method.duplicate', 'A method with that name already exists'),
    methodFull: msg('widget.sim.method.full', 'You can keep up to {max} methods'),
    noMethod: msg('widget.sim.method.none', 'No method'),
    method: msg('widget.sim.method', 'Method'),
    continue: msg('widget.sim.method.continue', 'Continue'),
    rename: msg('widget.sim.method.rename', 'Rename'),
    deleteMethod: msg('widget.sim.method.delete', 'Delete method'),
    confirmDelete: msg('widget.sim.method.confirmDelete', 'Click again: its trades move to No method'),
    trades: msg('widget.sim.method.trades', '{count, plural, one {# trade} other {# trades}}'),
    winRate: msg('widget.sim.method.winRate', 'Win rate {value}'),
    netR: msg('widget.sim.method.netR', '{value}R'),
    notStarted: msg('widget.sim.method.notStarted', 'Not started yet'),
    intro: msg('widget.sim.method.intro', 'Create a method for each way you trade, then backtest each one on its own.'),
    active: msg('widget.sim.method.active', 'Active'),
    cannotOpen: msg('widget.sim.method.cannotOpen', '{symbol} cannot be opened right now'),
    cannotResume: msg('widget.sim.method.cannotResume', 'Could not resume the replay at {date}'),
    allMethods: msg('widget.sim.method.all', 'All methods'),
    account: msg('widget.sim.account.title', 'Account'),
    startBalance: msg('widget.sim.account.startBalance', 'Start balance, $'),
    feeRate: msg('widget.sim.account.feeRate', 'Fee per side, %'),
    estimateRisk: msg('widget.sim.account.estimateRisk', 'Risk assumed for older trades, $'),
    balance: msg('widget.sim.account.balance', 'Balance {money}'),
    estimated: msg('widget.sim.account.estimated', '≈ includes estimates for trades saved without a size'),
    balanceInvalid: msg('widget.sim.account.balanceInvalid', 'A start balance must be a positive number'),
    feeInvalid: msg('widget.sim.account.feeInvalid', 'A fee must be between 0 and 1 percent'),
    riskInvalid: msg('widget.sim.account.riskInvalid', 'An assumed risk must be a positive number'),
};

/** The account settings a card edits, in the order it shows them. */
const ACCOUNT_FIELDS: ReadonlyArray<{ key: keyof AccountSettings; label: MessageLike; invalid: MessageLike }> = [
    { key: 'startBalance', label: METHOD_TEXT.startBalance, invalid: METHOD_TEXT.balanceInvalid },
    { key: 'feeRate', label: METHOD_TEXT.feeRate, invalid: METHOD_TEXT.feeInvalid },
    { key: 'estimateRisk', label: METHOD_TEXT.estimateRisk, invalid: METHOD_TEXT.riskInvalid },
];

/** The setting typed in `text` (a plain decimal with a dot), or undefined when it cannot be used. */
function typedSetting(key: keyof AccountSettings, text: string): number | undefined {
    const t = text.trim();
    return /^\d*\.?\d+$/.test(t) ? cleanAccountSettings({ [key]: Number(t) })[key] : undefined;
}


const STYLE_ID = 'vela-widget-sim-methods';
const CSS = css`@layer vela.chrome {

.vela-sim-methods:where(:not([hidden])) { display: flex; flex-direction: column; gap: 10px; }
.vela-sim-method-form:where(:not([hidden])) { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px; }
.vela-sim-method-start:where(:not([hidden])) {
    grid-column: 1 / -1; display: grid; grid-template-columns: minmax(0, 1fr) 120px; align-items: center; gap: 6px;
    color: ${t.fg.muted}; font-size: 12px;
}
.vela-sim-method-error { margin: 0; color: ${t.down}; font-size: 12px; }
.vela-sim-method-list:where(:not([hidden])) { display: flex; flex-direction: column; gap: 8px; }
.vela-sim-method-card:where(:not([hidden])) {
    display: grid; gap: 4px; padding: 10px 12px;
    border: 1px solid ${t.border}; border-radius: ${t.radius.md}; border-inline-start-width: 3px;
}
.vela-sim-method-card[data-active] { border-inline-start-color: ${t.accent}; background: ${t.hover}; }
.vela-sim-method-head:where(:not([hidden])) { display: flex; align-items: center; gap: 8px; min-width: 0; }
.vela-sim-method-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: ${t.fg.bright}; font-weight: 600; }
.vela-sim-method-badge { color: ${t.accent}; font-size: 11px; font-weight: 600; }
.vela-sim-method-stats, .vela-sim-method-session { color: ${t.fg.muted}; font-size: 12px; font-variant-numeric: tabular-nums; }
.vela-sim-method-stats [data-dir='up'] { color: ${t.up}; }
.vela-sim-method-stats [data-dir='down'] { color: ${t.down}; }
.vela-sim-method-actions:where(:not([hidden])) { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px; }
.vela-sim-method-intro { margin: 0; color: ${t.fg.muted}; font-size: 12px; }
.vela-sim-method-balance { color: ${t.fg.bright}; font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; }
.vela-sim-method-footnote { margin: 0; color: ${t.fg.muted}; font-size: 11px; }
.vela-sim-account > summary { cursor: pointer; color: ${t.fg.muted}; font-size: 12px; }
.vela-sim-account-fields:where(:not([hidden])) {
    display: grid; grid-template-columns: minmax(0, 1fr) 120px; align-items: center; gap: 6px; margin-top: 6px;
    color: ${t.fg.muted}; font-size: 12px;
}
.vela-sim-account-fields > label { display: contents; }

}`;

export interface MethodCardActions {
    /** Continue backtesting with a method (`null` = no method). */
    onContinue(methodId: string | null): void;
    /** Delete a method; its trades are the panel's to move to "No method". */
    onDelete(methodId: string): void;
}

const REASON: Record<Exclude<AddResult, { ok: true }>['reason'], MessageLike> = {
    empty: METHOD_TEXT.methodEmpty,
    duplicate: METHOD_TEXT.methodDuplicate,
    full: METHOD_TEXT.methodFull,
};

export class MethodCards {
    readonly el: HTMLElement;
    private readonly input: ReturnType<typeof createInput>;
    private readonly addBtn: ReturnType<typeof createButton>;
    private readonly startLabel: HTMLElement;
    private readonly startInput: ReturnType<typeof createInput>;
    /** The cards whose Account section is open: the cards are redrawn often, the section stays as left. */
    private readonly openAccounts = new Set<string>();
    private readonly error: HTMLElement;
    private readonly intro: HTMLElement;
    private readonly list: HTMLElement;
    private trades: readonly SimTrade[] = [];
    private confirmDelete: string | null = null;
    private renaming: string | null = null;
    /** Focus the rename field once, when it opens; later redraws must not pull focus back to it. */
    private focusRename = false;
    private errorText: MessageLike | null = null;

    constructor(
        private readonly ctx: WidgetContext,
        private readonly book: MethodBook,
        private readonly actions: MethodCardActions,
    ) {
        injectChromeStyles(STYLE_ID, CSS);
        const doc = ctx.host.ownerDocument;
        const div = (className: string): HTMLElement => Object.assign(doc.createElement('div'), { className });
        this.el = div('vela-sim-methods');
        const form = div('vela-sim-method-form');
        this.input = createInput({ size: 'sm', fill: true });
        this.startInput = createInput({ size: 'sm' });
        this.startInput.input.inputMode = 'decimal';
        this.startInput.input.dataset.add = 'startBalance';
        this.startInput.setValue(String(resolveAccount().startBalance));
        for (const field of [this.input, this.startInput]) {
            field.input.addEventListener('keydown', (e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                this.add();
            });
        }
        this.addBtn = createButton({ text: ' ', size: 'sm', variant: 'secondary', onClick: () => this.add() });
        const start = Object.assign(doc.createElement('label'), { className: 'vela-sim-method-start' });
        this.startLabel = doc.createElement('span');
        start.append(this.startLabel, this.startInput.el);
        form.append(this.input.el, this.addBtn.el, start);
        this.error = Object.assign(doc.createElement('p'), { className: 'vela-sim-method-error' });
        this.error.setAttribute('role', 'alert');
        this.intro = Object.assign(doc.createElement('p'), { className: 'vela-sim-method-intro' });
        this.list = div('vela-sim-method-list');
        this.el.append(form, this.error, this.intro, this.list);
    }

    render(trades: readonly SimTrade[]): void {
        this.trades = trades;
        const tr = this.ctx.i18n;
        this.input.input.setAttribute('aria-label', tr.t(METHOD_TEXT.methodName));
        this.input.input.placeholder = tr.t(METHOD_TEXT.methodHint);
        this.addBtn.setText(tr.t(METHOD_TEXT.addMethod));
        this.startLabel.textContent = tr.t(METHOD_TEXT.startBalance);
        this.startInput.input.setAttribute('aria-label', tr.t(METHOD_TEXT.startBalance));
        this.error.textContent = this.errorText ? tr.t(this.errorText, { max: MAX_METHODS }) : '';
        this.error.hidden = !this.errorText;
        this.intro.textContent = tr.t(METHOD_TEXT.intro);
        this.intro.hidden = this.book.methods.length > 0;

        // A replay redraws the panel on every bar: keep the field the user is typing in, not a fresh copy. The
        // figures of the cards still follow.
        const typing = this.el.ownerDocument.activeElement;
        if (typing instanceof HTMLInputElement && this.list.contains(typing) && (this.renaming !== null || typing.dataset.account)) {
            for (const card of this.list.children) this.showAccount(card as HTMLElement);
            return;
        }

        this.list.replaceChildren(...this.book.methods.map((m) => this.card(m)), this.card(null));
    }

    /** Show a method's account settings (`null` = "No method"), with the named field ready to change. */
    openAccount(methodId: string | null, setting: keyof AccountSettings): void {
        const key = methodId ?? NO_METHOD;
        this.openAccounts.add(key);
        this.render(this.trades);
        const card = [...this.list.children].find((c) => (c as HTMLElement).dataset.method === key);
        if (!card) return;
        card.querySelector('details')!.open = true;
        const field = card.querySelector<HTMLInputElement>(`[data-account="${setting}"]`)!;
        // The tab may only now be coming into view, and a hidden field takes no focus: the tabs show their page in
        // microtasks, so wait for the next task.
        setTimeout(() => {
            field.scrollIntoView?.({ block: 'nearest' });
            field.focus();
        }, 0);
    }

    private add(): void {
        const startBalance = typedSetting('startBalance', this.startInput.input.value);
        if (startBalance === undefined) {
            this.errorText = METHOD_TEXT.balanceInvalid;
            this.render(this.trades);
            return;
        }
        const r = this.book.add(this.input.input.value, Date.now());
        if (r.ok) {
            this.book.setAccount(r.method.id, { startBalance });
            this.input.setValue('');
            this.startInput.setValue(String(resolveAccount().startBalance));
            this.errorText = null;
        } else this.errorText = REASON[r.reason];
        this.render(this.trades);
    }

    /** Take what was typed into an account field. Empty goes back to the default, except for the start balance. */
    private commitAccount(methodId: string | null, key: keyof AccountSettings, invalid: MessageLike, input: HTMLInputElement): void {
        const empty = input.value.trim() === '';
        const value = typedSetting(key, input.value);
        if (value === undefined && !(empty && key !== 'startBalance')) {
            this.ctx.toast(this.ctx.i18n.t(invalid), 'error');
            input.value = this.shown(methodId)[key];
            return;
        }
        this.book.setAccount(methodId, { [key]: value });
        this.render(this.trades);
        if (empty) input.value = this.shown(methodId)[key];
    }

    /** What each account field of a card shows. */
    private shown(methodId: string | null): Record<keyof AccountSettings, string> {
        const set = this.book.accountOf(methodId);
        const account = resolveAccount(set);
        return {
            startBalance: String(account.startBalance),
            feeRate: String(account.feeRate),
            estimateRisk: set.estimateRisk === undefined ? '' : String(set.estimateRisk),
        };
    }

    /** A card's balance and account fields. A field being typed in keeps its text. */
    private showAccount(card: HTMLElement): void {
        const id = card.dataset.method === NO_METHOD ? null : card.dataset.method!;
        const tr = this.ctx.i18n;
        const account = resolveAccount(this.book.accountOf(id));
        const curve = balanceCurve(account, tradesOfMethod(this.trades, id, this.book));
        const balance = curve[curve.length - 1]?.balance ?? account.startBalance;
        const estimated = curve.some((point) => point.estimated);
        card.querySelector('[data-balance]')!.textContent = tr.t(METHOD_TEXT.balance, { money: `${estimated ? '\u2248 ' : ''}${fmtMoney(this.ctx, balance)}` });
        card.querySelector<HTMLElement>('.vela-sim-method-footnote')!.hidden = !estimated;
        const values = this.shown(id);
        const focused = card.ownerDocument.activeElement;
        for (const input of card.querySelectorAll<HTMLInputElement>('input[data-account]')) {
            const key = input.dataset.account as keyof AccountSettings;
            if (input !== focused) input.value = values[key];
            if (key === 'estimateRisk') input.placeholder = String(account.startBalance / 100);
        }
    }

    private accountSection(methodId: string | null): HTMLElement {
        const doc = this.ctx.host.ownerDocument;
        const tr = this.ctx.i18n;
        const key = methodId ?? NO_METHOD;
        const section = Object.assign(doc.createElement('details'), { className: 'vela-sim-account', open: this.openAccounts.has(key) });
        section.addEventListener('toggle', () => void (section.open ? this.openAccounts.add(key) : this.openAccounts.delete(key)));
        const fields = Object.assign(doc.createElement('div'), { className: 'vela-sim-account-fields' });
        for (const { key: setting, label, invalid } of ACCOUNT_FIELDS) {
            const field = createInput({ size: 'sm' });
            field.input.inputMode = 'decimal';
            field.input.dataset.account = setting;
            field.input.setAttribute('aria-label', tr.t(label));
            field.input.addEventListener('change', () => this.commitAccount(methodId, setting, invalid, field.input));
            const named = doc.createElement('label');
            named.append(Object.assign(doc.createElement('span'), { textContent: tr.t(label) }), field.el);
            fields.append(named);
        }
        section.append(Object.assign(doc.createElement('summary'), { textContent: tr.t(METHOD_TEXT.account) }), fields);
        return section;
    }

    /** One method's card; `null` is the "No method" card. */
    private card(method: SimMethod | null): HTMLElement {
        const doc = this.ctx.host.ownerDocument;
        const tr = this.ctx.i18n;
        const fmt = tr.format;
        const id = method?.id ?? null;
        const el = Object.assign(doc.createElement('div'), { className: 'vela-sim-method-card' });
        el.dataset.method = id ?? NO_METHOD;
        const active = this.book.activeId === id;
        if (active) {
            el.dataset.active = '';
            el.setAttribute('aria-current', 'true');
        }

        const head = Object.assign(doc.createElement('div'), { className: 'vela-sim-method-head' });
        if (method && this.renaming === method.id) {
            const input = createInput({ size: 'sm' });
            input.input.value = method.name;
            input.input.setAttribute('aria-label', tr.t(METHOD_TEXT.methodName));
            input.input.addEventListener('keydown', (e) => {
                if (e.key === 'Escape') {
                    this.renaming = null;
                    this.render(this.trades);
                }
                if (e.key !== 'Enter') return;
                e.preventDefault();
                const r = this.book.rename(method.id, input.input.value);
                this.errorText = r.ok ? null : REASON[r.reason];
                if (r.ok) this.renaming = null;
                this.render(this.trades);
            });
            head.append(input.el);
            if (this.focusRename) {
                this.focusRename = false;
                queueMicrotask(() => input.input.focus());
            }
        } else {
            const name = Object.assign(doc.createElement('span'), { className: 'vela-sim-method-name', textContent: method ? method.name : tr.t(METHOD_TEXT.noMethod) });
            head.append(name);
        }
        if (active) head.append(Object.assign(doc.createElement('span'), { className: 'vela-sim-method-badge', textContent: tr.t(METHOD_TEXT.active) }));

        const s = methodSummary(tradesOfMethod(this.trades, id, this.book));
        const stats = Object.assign(doc.createElement('div'), { className: 'vela-sim-method-stats' });
        const net = Object.assign(doc.createElement('span'), { textContent: tr.t(METHOD_TEXT.netR, { value: signedR(fmt, s.netR).slice(0, -1) }) });
        if (s.netR > 0) net.dataset.dir = 'up';
        else if (s.netR < 0) net.dataset.dir = 'down';
        // Written as the Stats tab writes them: an unsigned win rate, a signed result in R.
        stats.append(`${tr.t(METHOD_TEXT.trades, { count: s.total })} · ${tr.t(METHOD_TEXT.winRate, { value: fmt.percent(s.winRate * 100, { decimals: 1, signed: false }) })} · `, net);

        const balance = Object.assign(doc.createElement('div'), { className: 'vela-sim-method-balance' });
        balance.dataset.balance = '';
        const footnote = Object.assign(doc.createElement('p'), { className: 'vela-sim-method-footnote', textContent: tr.t(METHOD_TEXT.estimated) });
        el.append(head, stats, balance, footnote);
        if (method) {
            const session = method.session;
            const where = session ? `${session.symbol.replace(/^[^:]*:/, '')} · ${timeframeLabel(session.timeframe, tr)} · ${fmt.timeStamp(session.cursorTime)}` : tr.t(METHOD_TEXT.notStarted);
            el.append(Object.assign(doc.createElement('div'), { className: 'vela-sim-method-session', textContent: where }));
        }

        const row = Object.assign(doc.createElement('div'), { className: 'vela-sim-method-actions' });
        row.append(createButton({ text: tr.t(METHOD_TEXT.continue), size: 'xs', variant: 'secondary', onClick: () => this.actions.onContinue(id) }).el);
        if (method) {
            row.append(
                createButton({
                    text: tr.t(METHOD_TEXT.rename),
                    size: 'xs',
                    variant: 'ghost',
                    onClick: () => {
                        this.renaming = method.id;
                        this.focusRename = true;
                        this.confirmDelete = null;
                        this.render(this.trades);
                    },
                }).el,
            );
            const confirming = this.confirmDelete === method.id;
            row.append(
                createButton({
                    text: tr.t(confirming ? METHOD_TEXT.confirmDelete : METHOD_TEXT.deleteMethod),
                    size: 'xs',
                    variant: confirming ? 'destructive' : 'ghost',
                    onClick: () => {
                        if (confirming) {
                            this.confirmDelete = null;
                            this.actions.onDelete(method.id);
                        } else {
                            this.confirmDelete = method.id;
                            this.render(this.trades);
                        }
                    },
                }).el,
            );
        }
        el.append(row, this.accountSection(id));
        this.showAccount(el);
        return el;
    }

    destroy(): void {
        this.addBtn.destroy();
        this.el.remove();
    }
}
