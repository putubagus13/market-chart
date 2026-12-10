// The order ticket: the method picker, Buy and Sell, the order settings and the draft's numbers.
// Its controls are built once, so what the user types survives a replay step.
import { createButton, type ButtonHandle } from '@luxalgo/vela-ui/button';
import { createInput } from '@luxalgo/vela-ui/input';
import { createSelect } from '@luxalgo/vela-ui/select';
import { createSwitch } from '@luxalgo/vela-ui/switch';
import { createToggleGroup, type ToggleGroupHandle } from '@luxalgo/vela-ui/toggle-group';
import type { WidgetContext } from '../contributions';
import { replayControlsOf } from '../replay/replay-controls';
import { METHOD_TEXT, NO_METHOD } from './method-cards';
import { parsePositiveNumber } from './parse-number';
import { pendingKind } from './sim-engine';
import { fmtNum, fmtPrice, grid, methodOptions, note, sideLabel } from './sim-dom';
import type { SimSession } from './sim-session';
import { TEXT, kindLabel } from './sim-text';

export class OrderView {
    readonly el: HTMLElement;
    /** The method picker, rebuilt when the methods or the active one change (a select cannot swap its options). */
    private readonly methodPick: HTMLElement;
    private methodPickSig = '';
    private formLocale = '';
    private readonly orderNeed: HTMLElement;
    private readonly needNote: HTMLElement;
    private readonly startBtn: ButtonHandle;
    private readonly orderMain: HTMLElement;
    private readonly buyBtn: ButtonHandle;
    private readonly sellBtn: ButtonHandle;
    private readonly orderForm: HTMLElement;
    private readonly typeGroup: ToggleGroupHandle;
    private readonly limitRow: HTMLElement;
    private readonly limitLabel: HTMLElement;
    private readonly limitInput: ReturnType<typeof createInput>;
    private readonly trailSwitch: ReturnType<typeof createSwitch>;
    private readonly trailLabel: HTMLElement;
    private readonly trailInput: ReturnType<typeof createInput>;
    private readonly tagsLabel: HTMLElement;
    private readonly tagsInput: ReturnType<typeof createInput>;
    private readonly noteLabel: HTMLElement;
    private readonly noteInput: ReturnType<typeof createInput>;
    private readonly orderDetails: HTMLElement;
    private readonly orderWarning: HTMLElement;
    private readonly orderActions: HTMLElement;
    private readonly placeBtn: ButtonHandle;
    private readonly cancelBtn: ButtonHandle;

    constructor(
        private readonly ctx: WidgetContext,
        private readonly session: SimSession,
    ) {
        const doc = ctx.host.ownerDocument;
        const el = (tag: string, className: string): HTMLElement => Object.assign(doc.createElement(tag), { className });
        this.el = el('div', 'vela-sim-order');

        this.methodPick = el('div', 'vela-sim-row vela-sim-method-pick');
        this.methodPick.dataset.wide = '';

        this.orderNeed = el('div', 'vela-sim-need');
        this.needNote = el('p', 'vela-sim-note');
        this.startBtn = createButton({ icon: 'replay', variant: 'secondary', text: ' ', onClick: () => replayControlsOf(this.ctx)?.armPick() });
        this.orderNeed.append(this.needNote, this.startBtn.el);

        this.orderMain = el('div', 'vela-sim-main');
        const sides = el('div', 'vela-sim-sides');
        this.buyBtn = createButton({ text: ' ', variant: 'up', onClick: () => void session.openDraft('long') });
        this.sellBtn = createButton({ text: ' ', variant: 'down', onClick: () => void session.openDraft('short') });
        sides.append(this.buyBtn.el, this.sellBtn.el);

        this.orderForm = el('div', 'vela-sim-form');
        this.typeGroup = createToggleGroup({ items: this.typeItems(), size: 'sm', fill: true, defaultValue: 'market', onValueChange: (v) => session.setOrderType(v === 'limit' ? 'limit' : 'market') });
        this.limitRow = el('div', 'vela-sim-row');
        this.limitLabel = doc.createElement('span');
        this.limitInput = createInput({ size: 'sm' });
        this.limitInput.input.inputMode = 'decimal';
        this.limitInput.input.addEventListener('change', () => this.commitLimit(this.limitInput.input.value));
        this.limitRow.append(this.limitLabel, this.limitInput.el);
        const trailRow = el('div', 'vela-sim-row');
        this.trailSwitch = createSwitch({ onCheckedChange: (on) => session.setTrail(on) });
        this.trailLabel = doc.createElement('span');
        this.trailInput = createInput({ size: 'sm' });
        this.trailInput.input.inputMode = 'decimal';
        this.trailInput.input.addEventListener('change', () => this.commitTrail(this.trailInput.input.value));
        trailRow.append(this.trailSwitch.el, this.trailLabel, this.trailInput.el, Object.assign(doc.createElement('span'), { className: 'vela-sim-unit', textContent: '%' }));
        const labelRow = (): HTMLElement => {
            const row = el('div', 'vela-sim-row');
            row.dataset.wide = '';
            return row;
        };
        const tagsRow = labelRow();
        this.tagsLabel = doc.createElement('span');
        this.tagsInput = createInput({ size: 'sm' });
        tagsRow.append(this.tagsLabel, this.tagsInput.el);
        const noteRow = labelRow();
        this.noteLabel = doc.createElement('span');
        this.noteInput = createInput({ size: 'sm' });
        noteRow.append(this.noteLabel, this.noteInput.el);
        this.orderForm.append(this.typeGroup.el, this.limitRow, trailRow, tagsRow, noteRow);

        this.orderDetails = el('div', 'vela-sim-details');
        this.orderWarning = el('p', 'vela-sim-note vela-sim-warn');
        this.orderActions = el('div', 'vela-sim-actions');
        this.placeBtn = createButton({ text: ' ', variant: 'default', onClick: () => this.placeDraft() });
        this.cancelBtn = createButton({ text: ' ', variant: 'ghost', onClick: () => session.cancelDraft() });
        this.orderActions.append(this.placeBtn.el, this.cancelBtn.el);

        this.orderMain.append(sides, this.orderForm, this.orderDetails, this.orderWarning, this.orderActions);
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
            { value: 'limit', label: tr.t(TEXT.limit) },
        ];
    }

    private commitLimit(text: string): void {
        const price = parsePositiveNumber(text);
        if (price === null) this.ctx.toast(this.ctx.i18n.t(TEXT.limitInvalid), 'error');
        else this.session.setLimitPrice(price);
        this.render();
    }

    private commitTrail(text: string): void {
        const pct = parsePositiveNumber(text);
        if (pct === null || pct >= 100) this.ctx.toast(this.ctx.i18n.t(TEXT.trailInvalid), 'error');
        else this.session.setTrail(this.session.trail.on, pct);
        this.render();
    }

    private renderOrder(): void {
        const tr = this.ctx.i18n;
        const active = this.session.replayActive;
        this.needNote.textContent = tr.t(TEXT.needReplay);
        this.startBtn.setText(tr.t(TEXT.startReplay));
        this.orderNeed.hidden = active;
        this.orderMain.hidden = !active;
        // Labels are set whether or not the form shows: a hidden control still reads in the current language.
        this.buyBtn.setText(tr.t(TEXT.buy));
        this.sellBtn.setText(tr.t(TEXT.sell));
        this.placeBtn.setText(tr.t(TEXT.place));
        this.cancelBtn.setText(tr.t(TEXT.cancel));
        // Relabel the toggle only when the language changed (a rebuilt toggle loses keyboard focus).
        if (this.formLocale !== tr.locale) {
            this.formLocale = tr.locale;
            this.typeGroup.setItems(this.typeItems());
            this.typeGroup.setValue(this.session.orderType);
        }
        this.tagsLabel.textContent = tr.t(TEXT.tags);
        this.noteLabel.textContent = tr.t(TEXT.note);
        this.tagsInput.input.setAttribute('aria-label', tr.t(TEXT.tags));
        this.noteInput.input.setAttribute('aria-label', tr.t(TEXT.note));
        this.tagsInput.input.placeholder = tr.t(TEXT.tagsHint);
        this.noteInput.input.placeholder = tr.t(TEXT.noteHint);
        this.limitLabel.textContent = tr.t(TEXT.limitPrice);
        this.trailLabel.textContent = tr.t(TEXT.trailing);
        this.trailSwitch.el.querySelector('input')?.setAttribute('aria-label', tr.t(TEXT.trailing));
        this.limitInput.input.setAttribute('aria-label', tr.t(TEXT.limitPrice));
        this.trailInput.input.setAttribute('aria-label', tr.t(TEXT.trailPct));
        this.trailInput.input.title = tr.t(TEXT.trailPct);
        if (!active) return;
        const { warning, orderType, trail, decimals, chart, lastBar: last } = this.session;
        this.orderWarning.textContent = warning ? tr.t(warning) : '';
        this.orderWarning.hidden = !warning;

        const lv = this.session.draftLevels();
        const hasDraft = !!(lv && last);
        this.orderForm.hidden = !hasDraft;
        this.orderDetails.hidden = !hasDraft;
        this.orderActions.hidden = !hasDraft;
        if (!lv || !last) return;

        this.typeGroup.setValue(orderType);
        this.limitRow.hidden = orderType !== 'limit';
        if (this.trailSwitch.checked !== trail.on) this.trailSwitch.setChecked(trail.on);
        const doc = this.ctx.host.ownerDocument;
        if (doc.activeElement !== this.limitInput.input) this.limitInput.input.value = lv.entry.toFixed(decimals);
        if (doc.activeElement !== this.trailInput.input) this.trailInput.input.value = String(trail.pct);
        this.trailInput.input.disabled = !trail.on;

        const entry = orderType === 'limit' ? lv.entry : last.close;
        const risk = Math.abs(entry - lv.sl);
        const reward = Math.abs(lv.tp - entry);
        const pip = (chart && this.session.pips.get(chart.market.symbol ?? '')) || this.session.pip || 10 ** -decimals;
        const price = (v: number): string => fmtPrice(this.ctx, v, decimals);
        this.orderDetails.replaceChildren(
            note(this.ctx, TEXT.draftHint),
            grid(this.ctx, [
                [TEXT.side, sideLabel(this.ctx, lv.side, lv.side === 'long' ? TEXT.long : TEXT.short)],
                [TEXT.kind, tr.t(orderType === 'limit' ? kindLabel(lv.side, pendingKind(lv.side, entry, last.close)) : TEXT.market)],
                [TEXT.entry, price(entry)],
                [TEXT.stop, price(lv.sl)],
                [TEXT.target, price(lv.tp)],
                [TEXT.risk, tr.t(TEXT.pips, { value: fmtNum(this.ctx, risk / pip, 1) })],
                [TEXT.reward, tr.t(TEXT.pips, { value: fmtNum(this.ctx, reward / pip, 1) })],
                [TEXT.rr, `1 : ${fmtNum(this.ctx, risk > 0 ? reward / risk : 0)}`],
            ]),
        );
    }
}
