// Closed trades and orders that never filled, with their filters, screenshots and backup files.
import { createButton } from '@luxalgo/vela-ui/button';
import { createDialog } from '@luxalgo/vela-ui/dialog';
import { createSelect } from '@luxalgo/vela-ui/select';
import { createSwitch } from '@luxalgo/vela-ui/switch';
import type { MessageLike } from '../../core/i18n/types';
import type { WidgetContext } from '../contributions';
import { priceDecimals } from '../price-decimals';
import { balanceCurve, resolveAccount } from './account';
import { pickTextFile } from './download';
import { ALL, filterHistory, historySymbols, type HistoryFilter } from './history-filter';
import { METHOD_TEXT, NO_METHOD } from './method-cards';
import { tradesOfMethod } from './methods';
import { moneyFields } from './money';
import { plannedRR, resultR, type SimOrderRecord, type SimTrade } from './sim-engine';
import { cell, entryBody, fmtNum, fmtPrice, labelRow, levelsCell, marketCell, methodOptions, moneyText, note, orderTable, resultInR, tradeFacts } from './sim-dom';
import type { SimSession } from './sim-session';
import { TEXT, fmtMoney } from './sim-text';
import type { ShotPair } from './trade-archive';
import { formatTags } from './trade-labels';

/** Menu entries for market keys: the ticker alone, or the ticker and its venue when two venues share it. */
function symbolOptions(keys: readonly string[]): Array<{ value: string; label: string }> {
    const ticker = (k: string): string => k.replace(/^[^:]*:/, '');
    return keys.map((k) => {
        const shared = keys.filter((x) => ticker(x) === ticker(k)).length > 1;
        const venue = k.includes(':') ? k.slice(0, k.indexOf(':')) : '';
        return { value: k, label: shared && venue ? `${ticker(k)} · ${venue}` : ticker(k) };
    });
}

export class HistoryView {
    readonly el: HTMLElement;
    /** What is shown; for this session only. */
    private filter: HistoryFilter = { symbol: ALL, method: ALL };
    private confirmClear = false;
    private dirty = false;
    /** Saved screenshots by trade id (an empty entry: none saved), so a replay step does not re-read the store. */
    private readonly shotCache = new Map<string, ShotPair>();
    private readonly shotsLoading = new Set<string>();
    /** Bumped whenever the screenshot cache changes, so the signature sees it. */
    private shotRev = 0;
    private sig = '';
    /** The rows whose details are open, by trade or order id. */
    private readonly expanded = new Set<string>();
    private readonly off: () => void;

    /** `shown` says whether the view is on screen: screenshots are only read while it is. */
    constructor(
        private readonly ctx: WidgetContext,
        private readonly session: SimSession,
        private readonly shown: () => boolean = () => true,
    ) {
        this.el = Object.assign(ctx.host.ownerDocument.createElement('div'), { className: 'vela-sim-history' });
        this.el.addEventListener('focusout', (e) => {
            if (this.dirty && !this.el.contains(e.relatedTarget as Node | null)) setTimeout(() => this.render(), 0);
        });
        this.off = session.onShotsChanged((id) => this.forgetShots(id));
    }

    /** Narrow to one symbol and/or one method (`'all'` for every one). */
    setFilter(f: Partial<HistoryFilter>): void {
        this.filter = { ...this.filter, ...f };
        this.render();
    }

    render(): void {
        const el = this.el;
        const tr = this.ctx.i18n;
        const doc = el.ownerDocument;
        const { engine, methods, pips, evidence } = this.session;
        // Like the positions: a replay step must not rebuild the rows under the user's typing.
        const active = doc.activeElement;
        if (active instanceof HTMLInputElement && active.type !== 'checkbox' && el.contains(active)) {
            this.dirty = true;
            return;
        }
        this.dirty = false;
        // A replay step changes nothing this view shows: rebuilding its rows (and their images) each bar is waste.
        // A filter on a symbol or a method that has nothing left (removed, deleted) falls back to everything.
        const allItems = [...engine.history, ...engine.orderLog];
        const keyOf = this.symbolKey();
        const symbols = historySymbols(allItems, keyOf);
        if (this.filter.symbol !== ALL && !symbols.includes(this.filter.symbol)) this.filter = { ...this.filter, symbol: ALL };
        if (this.filter.method !== ALL && this.filter.method !== NO_METHOD && !methods.has(this.filter.method)) this.filter = { ...this.filter, method: ALL };
        // The accounts are part of what is shown: a changed start balance moves every balance.
        const methodList = [methods.accountOf(null), methods.methods.map((m) => [m.id, m.name, m.account])];
        const sig = JSON.stringify([engine.history, engine.orderLog, tr.locale, pips.toJSON(), this.confirmClear, this.session.includeShots, evidence.screenshots, this.shown(), this.shotRev, this.filter, methodList]);
        if (sig === this.sig && el.childElementCount > 0) return;
        this.sig = sig;
        el.replaceChildren();
        const something = allItems.length > 0;
        const trades = filterHistory(engine.history, this.filter, methods, keyOf).reverse();
        const records = filterHistory(engine.orderLog, this.filter, methods, keyOf).reverse();
        if (!something) {
            this.confirmClear = false;
            el.append(note(this.ctx, TEXT.noHistory));
        } else {
            const after = this.balances();
            const filters = this.filters(symbols);
            if (trades.some((t) => after.get(t.id)?.rough)) filters.append(note(this.ctx, METHOD_TEXT.estimated, 'vela-sim-estimate'));
            el.append(filters);
            if (!trades.length && !records.length) el.append(note(this.ctx, TEXT.historyNoMatch));
            else el.append(this.table(trades.map((t) => this.closedRow(t, after.get(t.id))), records.map((r) => this.recordRow(r))));
        }
        el.append(this.footer(something));
    }

    destroy(): void {
        this.off();
        this.el.remove();
    }

    /** What each closed trade did to its own method's account, and the balance it left, whatever is filtered. */
    private balances(): Map<string, ReturnType<typeof balanceCurve>[number] & { rough: boolean }> {
        const { engine, methods } = this.session;
        const out = new Map<string, ReturnType<typeof balanceCurve>[number] & { rough: boolean }>();
        for (const id of [null, ...methods.methods.map((m) => m.id)]) {
            let rough = false; // a balance after an estimate is an estimate too
            for (const point of balanceCurve(resolveAccount(methods.accountOf(id)), tradesOfMethod(engine.history, id, methods))) {
                rough ||= point.estimated;
                out.set(point.trade.id, { ...point, rough });
            }
        }
        return out;
    }

    /** One key per market: the shell's canonical `PREFIX:TICKER`, so two spellings of one market group together. */
    private symbolKey(): (symbol: string) => string {
        const data = this.session.chart?.data;
        return (symbol) => data?.canonicalSymbol?.(symbol) ?? symbol;
    }

    /** The filter row: Symbol always, Method once there are methods. */
    private filters(symbols: readonly string[]): HTMLElement {
        const tr = this.ctx.i18n;
        const row = Object.assign(this.el.ownerDocument.createElement('div'), { className: 'vela-sim-history-filters' });
        const pick = (label: MessageLike, options: Array<{ value: string; label: string }>, value: string, onChange: (v: string) => void): HTMLElement => {
            const select = createSelect({ options, value, size: 'sm', list: { host: this.ctx.host }, onValueChange: onChange });
            select.el.setAttribute('aria-label', tr.t(label));
            return select.el;
        };
        row.append(pick(TEXT.historySymbol, [{ value: ALL, label: tr.t(TEXT.historyAllSymbols) }, ...symbolOptions(symbols)], this.filter.symbol, (v) => this.setFilter({ symbol: v })));
        const methods = this.session.methods;
        if (methods.methods.length) {
            row.append(pick(METHOD_TEXT.method, [{ value: ALL, label: tr.t(METHOD_TEXT.allMethods) }, ...methodOptions(this.ctx, methods)], this.filter.method, (v) => this.setFilter({ method: v })));
        }
        return row;
    }

    private footer(something: boolean): HTMLElement {
        const doc = this.el.ownerDocument;
        const tr = this.ctx.i18n;
        const session = this.session;
        const footer = Object.assign(doc.createElement('div'), { className: 'vela-sim-footer' });
        const files = Object.assign(doc.createElement('div'), { className: 'vela-sim-files' });
        const exportBackup = createButton({ text: tr.t(TEXT.exportBackup), size: 'sm', variant: 'outline', disabled: !something, onClick: () => void session.exportBackup() });
        const exportDataset = createButton({ text: tr.t(TEXT.exportDataset), size: 'sm', variant: 'outline', disabled: !something, onClick: () => void session.exportDataset() });
        const importButton = createButton({ text: tr.t(TEXT.importBackup), size: 'sm', variant: 'outline', onClick: () => void this.pickAndImport() });
        files.append(exportBackup.el, exportDataset.el, importButton.el);
        const toggle = (label: MessageLike, checked: boolean, onChange: (on: boolean) => void): HTMLElement => {
            const row = Object.assign(doc.createElement('div'), { className: 'vela-sim-row' });
            const sw = createSwitch({ defaultChecked: checked, onCheckedChange: onChange });
            sw.el.querySelector('input')?.setAttribute('aria-label', tr.t(label));
            row.append(sw.el, Object.assign(doc.createElement('span'), { textContent: tr.t(label) }));
            return row;
        };
        footer.append(
            files,
            toggle(TEXT.includeShots, session.includeShots, (on) => (session.includeShots = on)),
            toggle(TEXT.saveShots, session.evidence.screenshots, (on) => {
                session.evidence.screenshots = on;
                this.ctx.stateChanged();
            }),
        );
        if (something) {
            footer.append(
                createButton({
                    text: tr.t(this.confirmClear ? TEXT.confirmClear : TEXT.clearAll),
                    size: 'sm',
                    variant: this.confirmClear ? 'destructive' : 'outline',
                    onClick: () => {
                        if (this.confirmClear) {
                            this.confirmClear = false;
                            session.clearHistory();
                        } else {
                            this.confirmClear = true;
                            this.render();
                        }
                    },
                }).el,
            );
        }
        return footer;
    }

    private async pickAndImport(): Promise<void> {
        const text = await pickTextFile(this.ctx.host.ownerDocument);
        if (text !== null) await this.session.importText(text);
    }

    /** The closed trades, and under their own heading the orders that never filled. */
    private table(trades: HTMLTableSectionElement[], records: HTMLTableSectionElement[]): HTMLTableElement {
        const table = orderTable(this.ctx, [TEXT.colPosition, TEXT.colResult, TEXT.colEntryExit, TEXT.colOutcome, TEXT.colLevels, TEXT.colBalance]);
        table.append(...trades);
        if (records.length) {
            const heading = table.createTBody().insertRow();
            heading.className = 'vela-sim-group-row';
            heading.append(Object.assign(this.el.ownerDocument.createElement('td'), { className: 'vela-sim-group-cell', colSpan: table.tHead!.rows[0]!.cells.length, textContent: this.ctx.i18n.t(TEXT.notFilledTitle) }));
            table.append(...records);
        }
        return table;
    }

    private closedRow(trade: SimTrade, point: (ReturnType<typeof balanceCurve>[number] & { rough: boolean }) | undefined): HTMLTableSectionElement {
        const ctx = this.ctx;
        const doc = this.el.ownerDocument;
        const decimals = priceDecimals(trade.entry, trade.pip);
        const at = (v: number): string => fmtPrice(ctx, v, decimals);
        const trail = trade.trailPct !== undefined ? ctx.i18n.t(TEXT.trailSub, { pct: String(trade.trailPct) }) : undefined;
        const cells = [
            marketCell(ctx, trade.side, trade.side === 'long' ? TEXT.long : TEXT.short, trade, moneyFields(trade)?.leverage, [trail, formatTags(trade.tags), trade.note]),
            cell(doc, 'result', point ? moneyText(ctx, point.net, point.estimated) : null, resultInR(ctx, resultR(trade))),
            cell(doc, 'entry', at(trade.entry), trade.exit === undefined ? null : at(trade.exit)),
            cell(doc, 'closed', this.closedBy(trade)),
            levelsCell(doc, at(trade.tp), at(trade.sl)),
            cell(doc, 'balance', point ? `${point.rough ? '\u2248 ' : ''}${fmtMoney(ctx, point.balance)}` : null),
        ];
        const remove = createButton({ icon: 'trash', size: 'icon-xs', variant: 'ghost', label: ctx.i18n.t(TEXT.remove), onClick: () => this.session.engine.removeFromHistory(trade.id) }).el;
        const body = entryBody(ctx, trade.id, this.expanded, cells, [remove], [
            labelRow(ctx, this.session, trade.id, trade.tags, trade.note, trade.methodId),
            this.shotStrip(trade.id),
            tradeFacts(ctx, this.session, trade, trade),
        ]);
        body.dataset.trade = trade.id;
        return body;
    }

    /** What ended a trade: its target, its stop, the user, or a liquidation (which is saved as a stop). */
    private closedBy(trade: SimTrade): string | HTMLElement | null {
        const tr = this.ctx.i18n;
        if (trade.liquidated) return Object.assign(this.el.ownerDocument.createElement('span'), { className: 'vela-sim-badge', textContent: tr.t(TEXT.liquidated) });
        if (!trade.outcome) return null;
        return tr.t(trade.outcome === 'tp' ? TEXT.outcomeTp : trade.outcome === 'sl' ? TEXT.outcomeSl : TEXT.outcomeManual);
    }

    private recordRow(record: SimOrderRecord): HTMLTableSectionElement {
        const ctx = this.ctx;
        const doc = this.el.ownerDocument;
        const tr = ctx.i18n;
        const decimals = priceDecimals(record.entry, record.pip);
        const at = (v: number): string => fmtPrice(ctx, v, decimals);
        const cells = [
            marketCell(ctx, record.side, record.side === 'long' ? TEXT.long : TEXT.short, record, moneyFields(record)?.leverage, [formatTags(record.tags), record.note]),
            cell(doc, 'result', '\u2014'),
            cell(doc, 'entry', at(record.entry)),
            cell(doc, 'closed', tr.t(record.outcome === 'cancelled' ? TEXT.outcomeCancelled : TEXT.outcomeUnfilled)),
            levelsCell(doc, at(record.tp), at(record.sl)),
            cell(doc, 'balance', '\u2014'),
        ];
        const remove = createButton({ icon: 'trash', size: 'icon-xs', variant: 'ghost', label: tr.t(TEXT.removeOrder), onClick: () => this.session.engine.removeOrderRecord(record.id) }).el;
        const rr = Object.assign(doc.createElement('div'), { className: 'vela-sim-facts', textContent: tr.t(TEXT.rrFact, { ratio: `1:${fmtNum(ctx, plannedRR(record))}` }) });
        const body = entryBody(ctx, record.id, this.expanded, cells, [remove], [labelRow(ctx, this.session, record.id, record.tags, record.note, record.methodId), rr]);
        body.dataset.record = record.id;
        return body;
    }

    private forgetShots(id: string): void {
        this.shotCache.delete(id);
        this.shotRev += 1;
    }

    /** The saved screenshots of a closed trade as thumbnails; empty until they load, absent when there are none. */
    private shotStrip(id: string): HTMLElement | null {
        const doc = this.el.ownerDocument;
        const cached = this.shotCache.get(id);
        const strip = Object.assign(doc.createElement('div'), { className: 'vela-sim-shots' });
        const fill = (pair: ShotPair): void => {
            const tr = this.ctx.i18n;
            strip.replaceChildren();
            for (const [kind, label] of [['open', TEXT.shotPlaced], ['close', TEXT.shotClosed]] as const) {
                const url = pair[kind];
                if (!url) continue;
                const button = Object.assign(doc.createElement('button'), { type: 'button', className: 'vela-sim-shot', title: tr.t(label) });
                button.append(Object.assign(doc.createElement('img'), { src: url, alt: tr.t(label) }));
                button.addEventListener('click', () => this.showShots(pair));
                strip.append(button);
            }
            strip.hidden = strip.childElementCount === 0;
        };
        if (cached) {
            if (!cached.open && !cached.close) return null;
            fill(cached);
            return strip;
        }
        // Nothing is read until the view is on screen: a hidden tab would hold every screenshot in memory for nothing.
        if (!this.shown()) return null;
        strip.hidden = true;
        if (!this.shotsLoading.has(id)) {
            this.shotsLoading.add(id);
            void this.session.evidence.read([id]).then(({ images }) => {
                this.shotsLoading.delete(id);
                this.shotCache.set(id, images[id] ?? {});
                this.shotRev += 1;
                if (this.shotsLoading.size === 0) this.render(); // once, after the last row's screenshots are in
            });
        }
        return strip;
    }

    /** Both screenshots of a trade, large and side by side. */
    private showShots(pair: ShotPair): void {
        const doc = this.el.ownerDocument;
        const tr = this.ctx.i18n;
        const body = Object.assign(doc.createElement('div'), { className: 'vela-sim-shots-large' });
        for (const [kind, label] of [['open', TEXT.shotPlaced], ['close', TEXT.shotClosed]] as const) {
            const url = pair[kind];
            if (!url) continue;
            const figure = doc.createElement('figure');
            figure.append(Object.assign(doc.createElement('img'), { src: url, alt: tr.t(label) }), Object.assign(doc.createElement('figcaption'), { textContent: tr.t(label) }));
            body.append(figure);
        }
        const dialog = createDialog({ title: tr.t(TEXT.shotsTitle), content: body, host: this.ctx.host, onOpenChange: (open) => !open && dialog.destroy() });
        dialog.show();
    }
}
