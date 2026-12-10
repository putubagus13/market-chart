// The table of what is live: running trades with their stop controls, or orders waiting for a price.
import { createButton } from '@luxalgo/vela-ui/button';
import { createInput } from '@luxalgo/vela-ui/input';
import { createSwitch } from '@luxalgo/vela-ui/switch';
import type { WidgetContext } from '../contributions';
import { priceDecimals } from '../price-decimals';
import { liquidationPrice, marginOf, moneyFields, netPnl } from './money';
import { parsePositiveNumber } from './parse-number';
import { plannedRR, resultR, type PendingOrder, type SimTrade } from './sim-engine';
import { cell, entryBody, fmtNum, fmtPrice, labelRow, levelsCell, marketCell, moneyText, note, orderTable, resultInR, tradeFacts } from './sim-dom';
import type { SimSession } from './sim-session';
import { TEXT, fmtMoney, kindLabel } from './sim-text';
import { formatTags } from './trade-labels';

export class PositionsView {
    readonly el: HTMLElement;
    /** A render was skipped while the user typed in a row's details. */
    private dirty = false;
    /** The rows whose details are open, by trade or order id. */
    private readonly expanded = new Set<string>();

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
        const pending = this.kind === 'pending';
        const rows = pending ? pendingOrders.map((o) => this.pendingRow(o)) : openTrades.map((t) => this.openRow(t));
        if (!rows.length) {
            this.el.append(note(this.ctx, pending ? TEXT.noPending : TEXT.noPositions));
            return;
        }
        const table = orderTable(
            this.ctx,
            pending
                ? [TEXT.colPosition, TEXT.limitPrice, TEXT.colLevels, TEXT.colRr, TEXT.colSize]
                : [TEXT.colPosition, TEXT.colResult, TEXT.colEntryPrice, TEXT.colLevels, TEXT.colSize, TEXT.colLiq],
        );
        table.append(...rows);
        this.el.append(table);
    }

    destroy(): void {
        this.el.remove();
    }

    private openRow(trade: SimTrade): HTMLTableSectionElement {
        const ctx = this.ctx;
        const doc = this.el.ownerDocument;
        const price = this.session.lastBarOf(trade.symbol)?.close ?? trade.entry;
        const valued = { ...trade, exit: price };
        const decimals = priceDecimals(trade.entry, trade.pip);
        const at = (v: number): string => fmtPrice(ctx, v, decimals);
        const size = moneyFields(trade);
        const net = size ? moneyText(ctx, netPnl({ side: trade.side, entry: trade.entry, ...size }, price)) : null;
        const cells = [
            marketCell(ctx, trade.side, trade.side === 'long' ? TEXT.long : TEXT.short, trade, size?.leverage, this.about(trade)),
            cell(doc, 'result', net, resultInR(ctx, resultR(valued))),
            cell(doc, 'entry', at(trade.entry), at(price)),
            levelsCell(doc, at(trade.tp), at(trade.sl)),
            this.sizeCell(trade),
            cell(doc, 'liq', size && size.leverage > 1 ? at(liquidationPrice(trade.side, trade.entry, size.leverage)) : '\u2014'),
        ];
        const close = createButton({ text: ctx.i18n.t(TEXT.close), size: 'xs', variant: 'outline', onClick: () => this.session.closeTrade(trade.id) }).el;
        const body = entryBody(ctx, trade.id, this.expanded, cells, [close], [
            ...this.stopControls(trade, decimals),
            labelRow(ctx, this.session, trade.id, trade.tags, trade.note, trade.methodId),
            tradeFacts(ctx, this.session, trade, valued),
        ]);
        body.dataset.trade = trade.id;
        return body;
    }

    /** What the first cell says under the market: the trailing stop, the tags and the note. */
    private about(entry: { trailPct?: number; tags?: string[]; note?: string }): Array<string | undefined> {
        const trail = entry.trailPct !== undefined ? this.ctx.i18n.t(TEXT.trailSub, { pct: String(entry.trailPct) }) : undefined;
        return [trail, formatTags(entry.tags), entry.note];
    }

    /** The position's value and the margin it holds. */
    private sizeCell(entry: SimTrade | PendingOrder): HTMLTableCellElement {
        const size = moneyFields(entry);
        const doc = this.el.ownerDocument;
        return size ? cell(doc, 'size', fmtMoney(this.ctx, size.notional), fmtMoney(this.ctx, marginOf(size.notional, size.leverage))) : cell(doc, 'size', '\u2014');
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

    private pendingRow(order: PendingOrder): HTMLTableSectionElement {
        const ctx = this.ctx;
        const doc = this.el.ownerDocument;
        const decimals = priceDecimals(order.entry, order.pip);
        const at = (v: number): string => fmtPrice(ctx, v, decimals);
        const cells = [
            marketCell(ctx, order.side, kindLabel(order.side, order.kind), order, moneyFields(order)?.leverage, this.about(order)),
            cell(doc, 'entry', at(order.entry)),
            levelsCell(doc, at(order.tp), at(order.sl)),
            cell(doc, 'rr', `1:${fmtNum(ctx, plannedRR(order))}`),
            this.sizeCell(order),
        ];
        const cancel = createButton({ text: ctx.i18n.t(TEXT.cancelOrder), size: 'xs', variant: 'outline', onClick: () => this.session.cancelPendingOrder(order.id) }).el;
        const body = entryBody(ctx, order.id, this.expanded, cells, [cancel], [labelRow(ctx, this.session, order.id, order.tags, order.note, order.methodId)]);
        body.dataset.pending = order.id;
        return body;
    }
}
