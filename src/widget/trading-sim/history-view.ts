// Closed trades and orders that never filled, with their filters, screenshots and backup files.
import { createButton } from '@luxalgo/vela-ui/button';
import { createDialog } from '@luxalgo/vela-ui/dialog';
import { createSelect } from '@luxalgo/vela-ui/select';
import { createSwitch } from '@luxalgo/vela-ui/switch';
import type { MessageLike } from '../../core/i18n/types';
import type { WidgetContext } from '../contributions';
import { priceDecimals } from '../price-decimals';
import { pickTextFile } from './download';
import { ALL, filterHistory, historySymbols, type HistoryFilter } from './history-filter';
import { METHOD_TEXT, NO_METHOD } from './method-cards';
import { plannedRR, type SimOrderRecord, type SimTrade } from './sim-engine';
import { fmtNum, fmtPrice, labelRow, methodOptions, note, sideLabel, tradeCard } from './sim-dom';
import type { SimSession } from './sim-session';
import { TEXT } from './sim-text';
import type { ShotPair } from './trade-archive';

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
        // Like the positions: a replay step must not rebuild the cards under the user's typing.
        const active = doc.activeElement;
        if (active instanceof HTMLInputElement && active.type !== 'checkbox' && el.contains(active)) {
            this.dirty = true;
            return;
        }
        this.dirty = false;
        // A replay step changes nothing this view shows: rebuilding its cards (and their images) each bar is waste.
        // A filter on a symbol or a method that has nothing left (removed, deleted) falls back to everything.
        const allItems = [...engine.history, ...engine.orderLog];
        const keyOf = this.symbolKey();
        const symbols = historySymbols(allItems, keyOf);
        if (this.filter.symbol !== ALL && !symbols.includes(this.filter.symbol)) this.filter = { ...this.filter, symbol: ALL };
        if (this.filter.method !== ALL && this.filter.method !== NO_METHOD && !methods.has(this.filter.method)) this.filter = { ...this.filter, method: ALL };
        const methodList = methods.methods.map((m) => [m.id, m.name]);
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
            el.append(this.filters(symbols));
            if (!trades.length && !records.length) el.append(note(this.ctx, TEXT.historyNoMatch));
            const group = (title: MessageLike | null, cards: HTMLElement[]): void => {
                if (title) el.append(Object.assign(doc.createElement('h4'), { className: 'vela-sim-group', textContent: tr.t(title) }));
                const list = Object.assign(doc.createElement('div'), { className: 'vela-sim-list' });
                list.append(...cards);
                el.append(list);
            };
            if (trades.length) group(null, trades.map((t) => this.closedCard(t)));
            if (records.length) group(TEXT.notFilledTitle, records.map((r) => this.recordCard(r)));
        }
        el.append(this.footer(something));
    }

    destroy(): void {
        this.off();
        this.el.remove();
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

    private closedCard(trade: SimTrade): HTMLElement {
        const remove = createButton({ icon: 'trash', size: 'icon-xs', variant: 'ghost', label: this.ctx.i18n.t(TEXT.remove), onClick: () => this.session.engine.removeFromHistory(trade.id) }).el;
        const card = tradeCard(this.ctx, this.session, trade, trade, remove);
        card.append(labelRow(this.ctx, this.session, trade.id, trade.tags, trade.note, trade.methodId));
        const strip = this.shotStrip(trade.id);
        if (strip) card.append(strip);
        return card;
    }

    private recordCard(record: SimOrderRecord): HTMLElement {
        const doc = this.el.ownerDocument;
        const tr = this.ctx.i18n;
        const card = doc.createElement('div');
        card.className = 'vela-sim-trade';
        card.dataset.record = record.id;
        const title = doc.createElement('span');
        title.className = 'vela-sim-trade-title';
        title.append(sideLabel(this.ctx, record.side, record.side === 'long' ? TEXT.long : TEXT.short), ` ${record.symbol} · ${record.timeframe}`);
        const decimals = priceDecimals(record.entry, record.pip);
        const price = (v: number): string => fmtPrice(this.ctx, v, decimals);
        const entry = Object.assign(doc.createElement('span'), { className: 'vela-sim-num', textContent: price(record.entry) });
        const remove = createButton({ icon: 'trash', size: 'icon-xs', variant: 'ghost', label: tr.t(TEXT.removeOrder), onClick: () => this.session.engine.removeOrderRecord(record.id) }).el;
        const sub = Object.assign(doc.createElement('span'), { className: 'vela-sim-trade-sub' });
        sub.textContent = `SL ${price(record.sl)} · TP ${price(record.tp)} · 1:${fmtNum(this.ctx, plannedRR(record))} · ${tr.t(record.outcome === 'cancelled' ? TEXT.outcomeCancelled : TEXT.outcomeUnfilled)}`;
        card.append(title, entry, remove, sub, labelRow(this.ctx, this.session, record.id, record.tags, record.note, record.methodId));
        return card;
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
                if (this.shotsLoading.size === 0) this.render(); // once, after the last card's screenshots are in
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
