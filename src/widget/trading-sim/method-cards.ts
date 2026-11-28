// The simulator's Methods tab: one card per trading method with its trades, win rate and net result, a "No method"
// card for trades without one, and a form to add methods. Picking a card's Continue hands the method to the panel.
import { msg } from '../../core/i18n/message';
import type { MessageLike } from '../../core/i18n/types';
import type { WidgetContext } from '../contributions';
import { injectChromeStyles } from '../../ui/chromeStyles';
import { css } from '@luxalgo/vela-ui/css';
import { t } from '@luxalgo/vela-ui/t';
import { createButton } from '@luxalgo/vela-ui/button';
import { createInput } from '@luxalgo/vela-ui/input';
import { timeframeLabel } from '../timeframe';
import { methodSummary, tradesOfMethod, MAX_METHODS, NO_METHOD, type AddResult, type MethodBook, type SimMethod } from './methods';

export { NO_METHOD };
import type { SimTrade } from './sim-engine';
import { signedR } from './sim-stats-model';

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
    notStarted: msg('widget.sim.method.notStarted', 'Not started yet'),
    intro: msg('widget.sim.method.intro', 'Create a method for each way you trade, then backtest each one on its own.'),
    active: msg('widget.sim.method.active', 'Active'),
    cannotOpen: msg('widget.sim.method.cannotOpen', '{symbol} cannot be opened right now'),
    cannotResume: msg('widget.sim.method.cannotResume', 'Could not resume the replay at {date}'),
    allMethods: msg('widget.sim.method.all', 'All methods'),
};


const STYLE_ID = 'vela-widget-sim-methods';
const CSS = css`@layer vela.chrome {

.vela-sim-methods:where(:not([hidden])) { display: flex; flex-direction: column; gap: 10px; }
.vela-sim-method-form:where(:not([hidden])) { display: flex; gap: 6px; }
.vela-sim-method-form > :first-child { flex: 1; min-width: 0; }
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
        this.input = createInput({ size: 'sm' });
        this.input.input.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            this.add();
        });
        this.addBtn = createButton({ text: ' ', size: 'sm', variant: 'secondary', onClick: () => this.add() });
        form.append(this.input.el, this.addBtn.el);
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
        this.error.textContent = this.errorText ? tr.t(this.errorText, { max: MAX_METHODS }) : '';
        this.error.hidden = !this.errorText;
        this.intro.textContent = tr.t(METHOD_TEXT.intro);
        this.intro.hidden = this.book.methods.length > 0;

        // A replay redraws the panel on every bar: keep the rename field the user is typing in, not a fresh copy.
        const typing = this.el.ownerDocument.activeElement;
        if (this.renaming !== null && typing instanceof HTMLInputElement && this.list.contains(typing)) return;

        const cards = this.book.methods.map((m) => this.card(m));
        const unassigned = tradesOfMethod(trades, null, this.book);
        if (unassigned.length) cards.push(this.card(null));
        this.list.replaceChildren(...cards);
    }

    private add(): void {
        const r = this.book.add(this.input.input.value, Date.now());
        if (r.ok) {
            this.input.setValue('');
            this.errorText = null;
        } else this.errorText = REASON[r.reason];
        this.render(this.trades);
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
        const net = Object.assign(doc.createElement('span'), { textContent: signedR(fmt, s.netR) });
        if (s.netR > 0) net.dataset.dir = 'up';
        else if (s.netR < 0) net.dataset.dir = 'down';
        // Written as the Stats tab writes them: an unsigned win rate, a signed result in R.
        stats.append(`${tr.t(METHOD_TEXT.trades, { count: s.total })} · ${tr.t(METHOD_TEXT.winRate, { value: fmt.percent(s.winRate * 100, { decimals: 1, signed: false }) })} · `, net);

        el.append(head, stats);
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
        el.append(row);
        return el;
    }

    destroy(): void {
        this.addBtn.destroy();
        this.el.remove();
    }
}
