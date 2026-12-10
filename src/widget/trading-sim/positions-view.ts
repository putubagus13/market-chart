// The cards of what is live: running trades with their stop controls, or orders waiting for a price.
import { createButton } from '@luxalgo/vela-ui/button';
import { createInput } from '@luxalgo/vela-ui/input';
import { createSwitch } from '@luxalgo/vela-ui/switch';
import type { MessageLike } from '../../core/i18n/types';
import type { WidgetContext } from '../contributions';
import { priceDecimals } from '../price-decimals';
import { parsePositiveNumber } from './parse-number';
import { plannedRR, type PendingOrder, type SimTrade } from './sim-engine';
import { fmtNum, fmtPrice, labelRow, note, sideLabel, tradeCard } from './sim-dom';
import type { SimSession } from './sim-session';
import { TEXT, kindLabel } from './sim-text';

export class PositionsView {
    readonly el: HTMLElement;
    /** A render was skipped while the user typed in a card. */
    private dirty = false;

    constructor(
        private readonly ctx: WidgetContext,
        private readonly session: SimSession,
        private readonly kind: 'open' | 'pending',
    ) {
        this.el = Object.assign(ctx.host.ownerDocument.createElement('div'), { className: 'vela-sim-positions' });
        this.el.dataset.kind = kind;
        this.el.addEventListener('focusout', (e) => {
            // Focus moving between the view's own controls waits; leaving it catches up on what was skipped.
            if (this.dirty && !this.el.contains(e.relatedTarget as Node | null)) setTimeout(() => this.render(), 0);
        });
    }

    render(): void {
        // A replay step must not rebuild the cards under the user's typing (a text field; the trailing
        // switch is a click, not typing). The commit, or the focus leaving the view, renders again, and a
        // card whose trade is gone never holds the focus back.
        const active = this.el.ownerDocument.activeElement;
        const typing = active instanceof HTMLInputElement && active.type !== 'checkbox' && this.el.contains(active);
        const cardTrade = typing ? active.closest('[data-trade]')?.getAttribute('data-trade') : null;
        if (typing && (!cardTrade || this.session.engine.openTrades.some((t) => t.id === cardTrade))) {
            this.dirty = true;
            return;
        }
        this.dirty = false;
        this.el.replaceChildren();
        const { pendingOrders, openTrades } = this.session.engine;
        if (this.kind === 'pending') {
            if (pendingOrders.length) this.group(TEXT.pendingTitle, pendingOrders.map((o) => this.pendingCard(o)));
        } else if (openTrades.length) {
            this.group(TEXT.openTitle, openTrades.map((t) => this.openCard(t)));
        } else if (!pendingOrders.length) {
            this.el.append(note(this.ctx, TEXT.noPositions));
        }
    }

    destroy(): void {
        this.el.remove();
    }

    private group(title: MessageLike, cards: HTMLElement[]): void {
        const doc = this.el.ownerDocument;
        const list = Object.assign(doc.createElement('div'), { className: 'vela-sim-list' });
        list.append(...cards);
        this.el.append(Object.assign(doc.createElement('h4'), { className: 'vela-sim-group', textContent: this.ctx.i18n.t(title) }), list);
    }

    private openCard(trade: SimTrade): HTMLElement {
        const close = createButton({ text: this.ctx.i18n.t(TEXT.close), size: 'xs', variant: 'outline', onClick: () => this.session.closeTrade(trade.id) }).el;
        const card = tradeCard(this.ctx, this.session, trade, { ...trade, exit: this.session.lastBarOf(trade.symbol)?.close ?? trade.entry }, close);
        card.append(...this.stopControls(trade, priceDecimals(trade.entry, trade.pip)));
        card.append(labelRow(this.ctx, this.session, trade.id, trade.tags, trade.note, trade.methodId));
        return card;
    }

    /** The stop controls of a running trade: a stop price, break-even, and the trailing stop. */
    private stopControls(trade: SimTrade, decimals: number): HTMLElement[] {
        const doc = this.el.ownerDocument;
        const tr = this.ctx.i18n;
        const session = this.session;
        const stopRow = Object.assign(doc.createElement('div'), { className: 'vela-sim-controls' });
        const trailRow = Object.assign(doc.createElement('div'), { className: 'vela-sim-controls' });
        const slInput = createInput({ size: 'sm' });
        slInput.input.inputMode = 'decimal';
        slInput.input.value = trade.sl.toFixed(decimals);
        slInput.input.setAttribute('aria-label', tr.t(TEXT.stop));
        slInput.input.addEventListener('change', () => {
            const price = parsePositiveNumber(slInput.input.value);
            if (price === null) this.ctx.toast(tr.t(TEXT.stopInvalid), 'error');
            else session.moveStop(trade.id, price);
            this.render();
        });
        const breakeven = createButton({ text: tr.t(TEXT.toBreakeven), size: 'xs', variant: 'outline', onClick: () => session.stopToBreakeven(trade.id) });
        const trailSwitch = createSwitch({ checked: trade.trailPct !== undefined, onCheckedChange: (on) => session.setTradeTrail(trade.id, on ? (trade.trailPct ?? session.trail.pct) : null) });
        trailSwitch.el.querySelector('input')?.setAttribute('aria-label', tr.t(TEXT.trailing));
        const trailLabel = Object.assign(doc.createElement('span'), { textContent: tr.t(TEXT.trailing) });
        const trailInput = createInput({ size: 'sm' });
        trailInput.input.inputMode = 'decimal';
        trailInput.input.value = String(trade.trailPct ?? session.trail.pct);
        trailInput.input.setAttribute('aria-label', tr.t(TEXT.trailPct));
        trailInput.input.title = tr.t(TEXT.trailPct);
        trailInput.input.addEventListener('change', () => {
            const pct = parsePositiveNumber(trailInput.input.value);
            if (pct === null || pct >= 100) this.ctx.toast(tr.t(TEXT.trailInvalid), 'error');
            else session.setTradeTrail(trade.id, pct);
            this.render();
        });
        stopRow.append(slInput.el, breakeven.el);
        trailRow.append(trailSwitch.el, trailLabel, trailInput.el, Object.assign(doc.createElement('span'), { className: 'vela-sim-unit', textContent: '%' }));
        return [stopRow, trailRow];
    }

    private pendingCard(order: PendingOrder): HTMLElement {
        const doc = this.el.ownerDocument;
        const tr = this.ctx.i18n;
        const card = doc.createElement('div');
        card.className = 'vela-sim-trade';
        card.dataset.pending = order.id;
        const title = doc.createElement('span');
        title.className = 'vela-sim-trade-title';
        title.append(sideLabel(this.ctx, order.side, kindLabel(order.side, order.kind)), ` ${order.symbol} · ${order.timeframe}`);
        const decimals = priceDecimals(order.entry, order.pip);
        const price = (v: number): string => fmtPrice(this.ctx, v, decimals);
        const entry = Object.assign(doc.createElement('span'), { className: 'vela-sim-num', textContent: price(order.entry) });
        const cancel = createButton({ text: tr.t(TEXT.cancelOrder), size: 'xs', variant: 'outline', onClick: () => this.session.cancelPendingOrder(order.id) }).el;
        const sub = Object.assign(doc.createElement('span'), { className: 'vela-sim-trade-sub' });
        const trail = order.trailPct !== undefined ? ` · ${tr.t(TEXT.trailSub, { pct: String(order.trailPct) })}` : '';
        sub.textContent = `SL ${price(order.sl)} · TP ${price(order.tp)} · 1:${fmtNum(this.ctx, plannedRR(order))}${trail}`;
        card.append(title, entry, cancel, sub, labelRow(this.ctx, this.session, order.id, order.tags, order.note, order.methodId));
        return card;
    }
}
