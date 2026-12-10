// The order ticket: the side, how the order is sized, its levels, and what it would cost and pay.
// Its controls are built once, so what the user types survives a replay step.
import { createButton, type ButtonHandle } from '@luxalgo/vela-ui/button';
import { createInput } from '@luxalgo/vela-ui/input';
import { createSelect } from '@luxalgo/vela-ui/select';
import { createSlider } from '@luxalgo/vela-ui/slider';
import { createSwitch } from '@luxalgo/vela-ui/switch';
import { createToggleGroup, type ToggleGroupHandle } from '@luxalgo/vela-ui/toggle-group';
import type { MessageLike } from '../../core/i18n/types';
import type { WidgetContext } from '../contributions';
import { replayControlsOf } from '../replay/replay-controls';
import { METHOD_TEXT, NO_METHOD } from './method-cards';
import { MAX_LEVERAGE } from './money';
import { parsePositiveNumber } from './parse-number';
import { fmtNum, fmtPrice, methodOptions, signed } from './sim-dom';
import type { SimSession } from './sim-session';
import { TEXT, fmtMoney } from './sim-text';
import type { TicketQuote, TicketWarning } from './ticket';

export interface OrderViewOptions {
    /** The user asked for the active account's settings. */
    onAccount?: () => void;
}

const QUICK_LEVERAGES = [1, 5, 10, 25, 50, 100, MAX_LEVERAGE];
const NONE = '—';

type Row = 'notional' | 'margin' | 'liq' | 'target' | 'stop' | 'fees';
const ROW_TEXT: Record<Row, MessageLike> = { notional: TEXT.positionValue, margin: TEXT.margin, liq: TEXT.liqPrice, target: TEXT.atTarget, stop: TEXT.atStop, fees: TEXT.fees };

const WARNING_TEXT: Record<TicketWarning['kind'], MessageLike> = {
    levels: TEXT.wrongSide,
    amount: TEXT.warnAmount,
    'no-balance': TEXT.warnNoBalance,
    margin: TEXT.warnMargin,
    liquidation: TEXT.warnLiquidation,
};

type Input = ReturnType<typeof createInput>;

export class OrderView {
    readonly el: HTMLElement;
    /** The method picker, rebuilt when the methods or the active one change (a select cannot swap its options). */
    private readonly methodPick: HTMLElement;
    private methodPickSig = '';
    private formLocale = '';
    private warningsSig = '';
    private readonly orderNeed: HTMLElement;
    private readonly needNote: HTMLElement;
    private readonly startBtn: ButtonHandle;
    private readonly orderMain: HTMLElement;
    private readonly available: HTMLElement;
    private readonly sides: HTMLElement;
    private readonly buyBtn: ButtonHandle;
    private readonly sellBtn: ButtonHandle;
    private readonly hint: HTMLElement;
    private readonly orderForm: HTMLElement;
    private readonly typeGroup: ToggleGroupHandle;
    private readonly limitRow: HTMLElement;
    private readonly limitLabel: HTMLElement;
    private readonly limitInput: Input;
    private readonly modeLabel: HTMLElement;
    private readonly modeGroup: ToggleGroupHandle;
    private readonly amountLabel: HTMLElement;
    private readonly amountInput: Input;
    private readonly amountHint: HTMLElement;
    private readonly leverageLabel: HTMLElement;
    private readonly leverageInput: Input;
    private readonly leverageSlider: ReturnType<typeof createSlider>;
    private readonly leverageUnit: HTMLElement;
    private readonly quickLeverages: Array<[number, ButtonHandle]> = [];
    private readonly tpLabel: HTMLElement;
    private readonly tpInput: Input;
    private readonly tpHint: HTMLElement;
    private readonly slLabel: HTMLElement;
    private readonly slInput: Input;
    private readonly slHint: HTMLElement;
    private readonly trailSwitch: ReturnType<typeof createSwitch>;
    private readonly trailLabel: HTMLElement;
    private readonly trailInput: Input;
    private readonly tagsLabel: HTMLElement;
    private readonly tagsInput: Input;
    private readonly noteLabel: HTMLElement;
    private readonly noteInput: Input;
    private readonly summary: HTMLElement;
    private readonly rows = new Map<Row, { label: HTMLElement; value: HTMLElement }>();
    private readonly warnings: HTMLElement;
    private readonly orderWarning: HTMLElement;
    private readonly orderActions: HTMLElement;
    /** What stands in the way and the button, kept on screen while the ticket scrolls. */
    private readonly submit: HTMLElement;
    private readonly placeBtn: ButtonHandle;
    private readonly cancelBtn: ButtonHandle;

    constructor(
        private readonly ctx: WidgetContext,
        private readonly session: SimSession,
        private readonly opts: OrderViewOptions = {},
    ) {
        const doc = ctx.host.ownerDocument;
        const el = (tag: string, className: string): HTMLElement => Object.assign(doc.createElement(tag), { className });
        const span = (): HTMLElement => doc.createElement('span');
        const row = (...children: HTMLElement[]): HTMLElement => {
            const r = el('div', 'vela-sim-row');
            r.append(...children);
            return r;
        };
        const named = (name: string, node: HTMLElement): HTMLElement => {
            node.dataset.sim = name;
            return node;
        };
        const unit = (text: string): HTMLElement => Object.assign(el('span', 'vela-sim-unit'), { textContent: text });
        /** A number field that reports what was typed once it is committed. */
        const numberField = (name: string, commit: (text: string, input: HTMLInputElement) => void): Input => {
            const field = createInput({ size: 'sm' });
            field.input.inputMode = 'decimal';
            named(name, field.input);
            field.input.addEventListener('change', () => commit(field.input.value, field.input));
            return field;
        };
        this.el = el('div', 'vela-sim-order');

        this.methodPick = el('div', 'vela-sim-row vela-sim-method-pick');
        this.methodPick.dataset.wide = '';

        this.orderNeed = el('div', 'vela-sim-need');
        this.needNote = el('p', 'vela-sim-note');
        this.startBtn = createButton({ icon: 'replay', variant: 'secondary', text: ' ', onClick: () => replayControlsOf(this.ctx)?.armPick() });
        this.orderNeed.append(this.needNote, this.startBtn.el);

        this.orderMain = el('div', 'vela-sim-main');
        this.available = named('available', el('p', 'vela-sim-note'));
        this.sides = el('div', 'vela-sim-sides');
        const side = (value: 'long' | 'short'): ButtonHandle => {
            const button = createButton({ text: ' ', variant: value === 'long' ? 'up' : 'down', onClick: () => this.chooseSide(value) });
            named(`side-${value}`, button.el);
            return button;
        };
        this.buyBtn = side('long');
        this.sellBtn = side('short');
        this.sides.append(this.buyBtn.el, this.sellBtn.el);
        this.hint = el('p', 'vela-sim-note');

        this.orderForm = el('div', 'vela-sim-form');
        this.typeGroup = createToggleGroup({ items: this.typeItems(), size: 'sm', fill: true, defaultValue: 'market', onValueChange: (v) => session.setOrderType(v === 'limit' ? 'limit' : 'market') });
        this.limitLabel = span();
        this.limitInput = numberField('limit', (text, input) => this.commitPrice('entry', text, input, TEXT.limitInvalid));
        this.limitRow = row(this.limitLabel, this.limitInput.el);

        this.modeLabel = el('span', 'vela-sim-caption');
        this.modeGroup = createToggleGroup({
            items: this.modeItems(),
            size: 'sm',
            fill: true,
            defaultValue: session.prefs.mode,
            onValueChange: (v) => {
                if (v === 'margin' || v === 'riskPct' || v === 'riskUsd') session.setSizeMode(v);
            },
        });
        this.amountLabel = span();
        this.amountInput = numberField('amount', (text, input) => this.commitAmount(text, input));
        this.amountHint = named('amount-hint', el('div', 'vela-sim-hint'));

        this.leverageLabel = span();
        this.leverageInput = numberField('leverage-input', (text, input) => this.commitLeverage(text, input));
        this.leverageSlider = createSlider({ min: 1, max: MAX_LEVERAGE, step: 1, defaultValue: session.prefs.leverage, label: ctx.i18n.t(TEXT.leverage), onValueChange: (v) => session.setPrefs({ leverage: v }) });
        const quick = el('div', 'vela-sim-quick');
        for (const leverage of QUICK_LEVERAGES) {
            const button = createButton({ text: ' ', size: 'xs', variant: 'outline', onClick: () => session.setPrefs({ leverage }) });
            button.el.dataset.lev = String(leverage);
            quick.append(button.el);
            this.quickLeverages.push([leverage, button]);
        }

        this.leverageUnit = unit('');

        this.tpLabel = span();
        this.tpInput = numberField('tp', (text, input) => this.commitPrice('tp', text, input, TEXT.priceInvalid));
        this.tpHint = named('tp-hint', el('div', 'vela-sim-hint'));
        this.slLabel = span();
        this.slInput = numberField('sl', (text, input) => this.commitPrice('sl', text, input, TEXT.priceInvalid));
        this.slHint = named('sl-hint', el('div', 'vela-sim-hint'));

        this.trailSwitch = createSwitch({ onCheckedChange: (on) => session.setTrail(on) });
        this.trailLabel = span();
        this.trailInput = numberField('trail', (text, input) => this.commitTrail(text, input));
        const trailRow = row(this.trailSwitch.el, this.trailLabel, this.trailInput.el, unit('%'));
        const wide = (...children: HTMLElement[]): HTMLElement => {
            const r = row(...children);
            r.dataset.wide = '';
            return r;
        };
        this.tagsLabel = span();
        this.tagsInput = createInput({ size: 'sm' });
        named('tags', this.tagsInput.input);
        this.noteLabel = span();
        this.noteInput = createInput({ size: 'sm' });
        named('note', this.noteInput.input);

        this.orderForm.append(
            this.typeGroup.el,
            this.limitRow,
            this.modeLabel,
            this.modeGroup.el,
            row(this.amountLabel, this.amountInput.el),
            this.amountHint,
            row(this.leverageLabel, this.leverageInput.el, this.leverageUnit),
            this.leverageSlider.el,
            quick,
            row(this.tpLabel, this.tpInput.el),
            this.tpHint,
            row(this.slLabel, this.slInput.el),
            this.slHint,
            trailRow,
            wide(this.tagsLabel, this.tagsInput.el),
            wide(this.noteLabel, this.noteInput.el),
        );

        this.summary = el('dl', 'vela-sim-grid vela-sim-summary');
        for (const key of Object.keys(ROW_TEXT) as Row[]) {
            const label = doc.createElement('dt');
            const value = doc.createElement('dd');
            value.dataset.row = key;
            this.rows.set(key, { label, value });
            this.summary.append(label, value);
        }
        this.warnings = el('div', 'vela-sim-warnings');
        this.orderWarning = el('p', 'vela-sim-note vela-sim-warn');
        this.orderActions = el('div', 'vela-sim-actions');
        this.placeBtn = createButton({ text: ' ', variant: 'default', onClick: () => this.placeDraft() });
        named('place', this.placeBtn.el);
        this.cancelBtn = createButton({ text: ' ', variant: 'ghost', onClick: () => session.cancelDraft() });
        this.orderActions.append(this.placeBtn.el, this.cancelBtn.el);

        this.submit = el('div', 'vela-sim-submit');
        this.submit.append(this.warnings, this.orderWarning, this.orderActions);
        this.orderMain.append(this.available, this.sides, this.hint, this.orderForm, this.summary, this.submit);
        this.el.append(this.methodPick, this.orderNeed, this.orderMain);
    }

    /** Place the draft with the tags and note typed here. */
    placeDraft(): void {
        if (this.session.placeDraft({ tags: this.tagsInput.input.value, note: this.noteInput.input.value })) this.noteInput.input.value = '';
    }

    render(): void {
        this.renderMethodPick();
        this.renderOrder();
    }

    destroy(): void {
        this.leverageSlider.destroy();
        this.el.remove();
    }

    /** The "Method" picker: which method new orders join. Hidden until a method exists. */
    private renderMethodPick(): void {
        const tr = this.ctx.i18n;
        const methods = this.session.methods;
        const sig = JSON.stringify([methods.methods.map((m) => [m.id, m.name]), methods.activeId, tr.locale]);
        if (sig === this.methodPickSig) return;
        this.methodPickSig = sig;
        this.methodPick.hidden = methods.methods.length === 0;
        if (this.methodPick.hidden) {
            this.methodPick.replaceChildren();
            return;
        }
        const label = Object.assign(this.ctx.host.ownerDocument.createElement('span'), { textContent: tr.t(METHOD_TEXT.method) });
        const select = createSelect({
            options: methodOptions(this.ctx, methods),
            value: methods.activeId ?? NO_METHOD,
            size: 'sm',
            list: { host: this.ctx.host },
            onValueChange: (v) => this.session.chooseMethod(v === NO_METHOD ? null : v),
        });
        select.el.setAttribute('aria-label', tr.t(METHOD_TEXT.method));
        this.methodPick.replaceChildren(label, select.el);
    }

    private typeItems() {
        const tr = this.ctx.i18n;
        return [
            { value: 'market', label: tr.t(TEXT.market) },
            { value: 'limit', label: tr.t(TEXT.limitOrStop) },
        ];
    }

    private modeItems() {
        const tr = this.ctx.i18n;
        return [
            { value: 'margin', label: tr.t(TEXT.modeMargin) },
            { value: 'riskPct', label: tr.t(TEXT.modeRiskPct) },
            { value: 'riskUsd', label: tr.t(TEXT.modeRiskUsd) },
        ];
    }

    /** Buy or Sell: open a draft on that side, or turn the one there is to it. */
    private chooseSide(side: 'long' | 'short'): void {
        if (this.session.draft) this.session.setDraft({ side });
        else void this.session.openDraft(side);
    }

    // ── what was typed ─────────────────────────────────────────

    private refuse(message: MessageLike): void {
        this.ctx.toast(this.ctx.i18n.t(message), 'error');
    }

    private commitPrice(key: 'entry' | 'tp' | 'sl', text: string, input: HTMLInputElement, invalid: MessageLike): void {
        const price = parsePositiveNumber(text);
        if (price === null) this.refuse(invalid);
        else this.session.setDraft({ [key]: price } as { entry?: number; tp?: number; sl?: number });
        this.render();
        this.restore(input);
    }

    private commitAmount(text: string, input: HTMLInputElement): void {
        const amount = parsePositiveNumber(text);
        if (amount === null) this.refuse(TEXT.amountInvalid);
        else this.session.setPrefs({ amount });
        this.render();
        this.restore(input);
    }

    private commitLeverage(text: string, input: HTMLInputElement): void {
        const leverage = parsePositiveNumber(text);
        if (leverage === null || leverage < 1 || leverage > MAX_LEVERAGE) this.refuse(TEXT.leverageInvalid);
        else this.session.setPrefs({ leverage });
        this.render();
        this.restore(input);
    }

    private commitTrail(text: string, input: HTMLInputElement): void {
        const pct = parsePositiveNumber(text);
        if (pct === null || pct >= 100) this.refuse(TEXT.trailInvalid);
        else this.session.setTrail(this.session.trail.on, pct);
        this.render();
        this.restore(input);
    }

    /** Put the held value back in a field just committed, which may still have the focus. */
    private restore(input: HTMLInputElement): void {
        const held = this.values().get(input);
        if (held !== undefined) input.value = held;
    }

    /** What each number field shows. */
    private values(): Map<HTMLInputElement, string> {
        const { prefs, draft, decimals, trail } = this.session;
        const map = new Map<HTMLInputElement, string>([
            [this.amountInput.input, String(Math.round(prefs.amount * 100) / 100)],
            [this.leverageInput.input, String(prefs.leverage)],
            [this.trailInput.input, String(trail.pct)],
        ]);
        if (draft) {
            map.set(this.limitInput.input, draft.entry.toFixed(decimals));
            map.set(this.tpInput.input, draft.tp.toFixed(decimals));
            map.set(this.slInput.input, draft.sl.toFixed(decimals));
        }
        return map;
    }

    // ── what is shown ──────────────────────────────────────────

    private renderOrder(): void {
        const tr = this.ctx.i18n;
        const active = this.session.replayActive;
        this.needNote.textContent = tr.t(TEXT.needReplay);
        this.startBtn.setText(tr.t(TEXT.startReplay));
        this.orderNeed.hidden = active;
        this.orderMain.hidden = !active;
        this.label();
        if (!active) return;
        const { warning, orderType, trail, prefs, draft } = this.session;
        const account = this.session.accountState();
        this.available.textContent = tr.t(TEXT.available, { money: fmtMoney(this.ctx, account.available) });
        this.orderWarning.textContent = warning ? tr.t(warning) : '';
        this.orderWarning.hidden = !warning;

        for (const [button, side] of [[this.buyBtn, 'long'], [this.sellBtn, 'short']] as const) button.el.setAttribute('aria-pressed', String(draft?.side === side));
        this.sides.toggleAttribute('data-chosen', !!draft);
        this.hint.textContent = tr.t(draft ? TEXT.draftHint : TEXT.pickSide);

        const quote = this.session.quote();
        this.orderForm.hidden = !draft;
        this.summary.hidden = !draft;
        this.warnings.hidden = !quote?.warnings.length;
        this.orderActions.hidden = !draft;
        this.submit.hidden = !draft && !warning;
        if (!draft || !quote) {
            this.warningsSig = '';
            this.warnings.replaceChildren();
            return;
        }

        this.typeGroup.setValue(orderType);
        this.modeGroup.setValue(prefs.mode);
        this.limitRow.hidden = orderType !== 'limit';
        if (this.trailSwitch.checked !== trail.on) this.trailSwitch.setChecked(trail.on);
        this.trailInput.input.disabled = !trail.on;
        if (!this.leverageSlider.dragging) this.leverageSlider.setValue(prefs.leverage);
        const focused = this.ctx.host.ownerDocument.activeElement;
        for (const [input, value] of this.values()) if (input !== focused) input.value = value;

        this.renderHints(quote, account.balance);
        this.renderSummary(quote);
        this.renderWarnings(quote);
        this.placeBtn.setText(tr.t(draft.side === 'long' ? TEXT.placeBuy : TEXT.placeSell));
        this.placeBtn.setDisabled(!quote.canPlace);
    }

    /** The labels, set whether or not the form shows: a hidden control still reads in the current language. */
    private label(): void {
        const tr = this.ctx.i18n;
        this.buyBtn.setText(tr.t(TEXT.buyLong));
        this.sellBtn.setText(tr.t(TEXT.sellShort));
        this.cancelBtn.setText(tr.t(TEXT.cancel));
        this.leverageUnit.textContent = tr.t(TEXT.timesUnit);
        for (const [leverage, button] of this.quickLeverages) button.setText(tr.t(TEXT.times, { leverage: String(leverage) }));
        // Relabel the toggles only when the language changed (a rebuilt toggle loses keyboard focus).
        if (this.formLocale !== tr.locale) {
            this.formLocale = tr.locale;
            this.typeGroup.setItems(this.typeItems());
            this.typeGroup.setValue(this.session.orderType);
            this.modeGroup.setItems(this.modeItems());
            this.modeGroup.setValue(this.session.prefs.mode);
        }
        const captions: Array<[HTMLElement, MessageLike]> = [
            [this.limitLabel, TEXT.limitPrice],
            [this.modeLabel, TEXT.sizeFrom],
            [this.amountLabel, TEXT.amount],
            [this.leverageLabel, TEXT.leverage],
            [this.tpLabel, TEXT.target],
            [this.slLabel, TEXT.stop],
            [this.trailLabel, TEXT.trailing],
            [this.tagsLabel, TEXT.tags],
            [this.noteLabel, TEXT.note],
        ];
        for (const [node, message] of captions) node.textContent = tr.t(message);
        const names: Array<[Element | null | undefined, MessageLike]> = [
            [this.limitInput.input, TEXT.limitPrice],
            [this.amountInput.input, TEXT.amount],
            [this.leverageInput.input, TEXT.leverage],
            [this.leverageSlider.el.querySelector('[role="slider"]'), TEXT.leverage],
            [this.tpInput.input, TEXT.target],
            [this.slInput.input, TEXT.stop],
            [this.trailSwitch.el.querySelector('input'), TEXT.trailing],
            [this.trailInput.input, TEXT.trailPct],
            [this.tagsInput.input, TEXT.tags],
            [this.noteInput.input, TEXT.note],
        ];
        for (const [node, message] of names) node?.setAttribute('aria-label', tr.t(message));
        this.trailInput.input.title = tr.t(TEXT.trailPct);
        this.tagsInput.input.placeholder = tr.t(TEXT.tagsHint);
        this.noteInput.input.placeholder = tr.t(TEXT.noteHint);
    }

    private renderHints(quote: TicketQuote, balance: number): void {
        const tr = this.ctx.i18n;
        const { mode, amount } = this.session.prefs;
        this.amountHint.textContent =
            balance <= 0 ? '' : mode === 'riskPct' ? tr.t(TEXT.atRisk, { money: fmtMoney(this.ctx, (balance * amount) / 100) }) : tr.t(TEXT.ofBalance, { pct: fmtNum(this.ctx, (amount / balance) * 100) });
        const sound = !quote.warnings.some((w) => w.kind === 'levels');
        this.tpHint.textContent = sound ? `+${fmtNum(this.ctx, quote.targetPct)}% · ${fmtNum(this.ctx, quote.targetR)}R` : '';
        this.slHint.textContent = sound ? `−${fmtNum(this.ctx, quote.stopPct)}%` : '';
    }

    private renderSummary(quote: TicketQuote): void {
        const tr = this.ctx.i18n;
        const sized = quote.notional > 0 && !quote.warnings.some((w) => w.kind === 'levels');
        const money = (v: number, sign = false): string => (sized ? fmtMoney(this.ctx, v, sign) : NONE);
        const values: Record<Row, string> = {
            notional: money(quote.notional),
            margin: money(quote.margin),
            liq: quote.liqPrice === null ? NONE : fmtPrice(this.ctx, quote.liqPrice, this.session.decimals),
            target: money(quote.targetNet, true),
            stop: money(quote.stopNet, true),
            fees: money(quote.fees),
        };
        for (const [key, { label, value }] of this.rows) {
            label.textContent = tr.t(key === 'stop' && quote.stopLiquidates ? TEXT.atLiquidation : ROW_TEXT[key]);
            value.textContent = values[key];
            delete value.dataset.dir;
        }
        if (sized) {
            signed(this.rows.get('target')!.value, quote.targetNet);
            signed(this.rows.get('stop')!.value, quote.stopNet);
        }
    }

    /** What stands in the way, each with its one-click fix. Rebuilt only when it changes, so a button keeps focus. */
    private renderWarnings(quote: TicketQuote): void {
        const tr = this.ctx.i18n;
        const sig = JSON.stringify([quote.warnings, tr.locale]);
        if (sig === this.warningsSig) return;
        this.warningsSig = sig;
        const doc = this.ctx.host.ownerDocument;
        this.warnings.replaceChildren(
            ...quote.warnings.map((warning) => {
                const box = doc.createElement('div');
                box.className = 'vela-sim-warning';
                box.dataset.warning = warning.kind;
                box.append(Object.assign(doc.createElement('span'), { textContent: tr.t(WARNING_TEXT[warning.kind]) }));
                const fix = this.fixOf(warning);
                if (fix) {
                    const button = createButton({ text: fix.text, size: 'xs', variant: 'outline', onClick: fix.run });
                    button.el.dataset.fix = '';
                    box.append(button.el);
                }
                return box;
            }),
        );
    }

    private fixOf(warning: TicketWarning): { text: string; run: () => void } | null {
        const tr = this.ctx.i18n;
        if (warning.kind === 'no-balance') return { text: tr.t(TEXT.accountSettings), run: () => this.opts.onAccount?.() };
        if (warning.kind !== 'margin' && warning.kind !== 'liquidation') return null;
        const leverage = warning.fixLeverage;
        if (leverage !== undefined) return { text: tr.t(TEXT.useLeverage, { leverage: String(leverage) }), run: () => this.session.setPrefs({ leverage }) };
        const amount = warning.kind === 'margin' ? warning.fixAmount : undefined;
        if (amount !== undefined) return { text: tr.t(TEXT.useAmount, { money: fmtMoney(this.ctx, amount) }), run: () => this.session.setPrefs({ amount }) };
        return null;
    }
}
