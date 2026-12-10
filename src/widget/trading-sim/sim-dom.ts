// DOM pieces the simulator's views share: number formats, small elements, the card of a trade, and
// the stylesheet.
import { createInput } from '@luxalgo/vela-ui/input';
import { createSelect } from '@luxalgo/vela-ui/select';
import { css } from '@luxalgo/vela-ui/css';
import { t } from '@luxalgo/vela-ui/t';
import type { MessageLike } from '../../core/i18n/types';
import type { WidgetContext } from '../contributions';
import { priceDecimals } from '../price-decimals';
import { METHOD_TEXT, NO_METHOD } from './method-cards';
import type { MethodBook } from './methods';
import { initialStop, plannedRR, resultPips, resultR, type SimTrade, type TradeSide } from './sim-engine';
import type { SimSession } from './sim-session';
import { TEXT } from './sim-text';
import { MAX_NOTE_LENGTH, cleanNote, formatTags, parseTags } from './trade-labels';

export const SIM_STYLE_ID = 'vela-widget-sim';
export const SIM_CSS = css`@layer vela.chrome {

.vela-sim:where(:not([hidden])) { display: flex; flex-direction: column; height: 100%; min-height: 0; font-size: 12px; }
.vela-sim-history-filters:where(:not([hidden])) { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
/* A panel dragged narrower than its tabs scrolls them sideways instead of hiding the last ones. */
.vela-sim-tabs { padding: 4px 8px 0; border-bottom: 1px solid ${t.border}; overflow-x: auto; scrollbar-width: thin; }
.vela-sim-page { flex: 1; min-height: 0; overflow-y: auto; padding: 10px; }
.vela-sim-note { color: ${t.fg.muted}; line-height: 1.45; margin: 0 0 10px; }
.vela-sim-sides:where(:not([hidden])) { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 12px; }
.vela-sim-sides > * { width: 100%; justify-content: center; }
.vela-sim-sides[data-chosen] > [aria-pressed='false'] { opacity: 0.45; }
/* The order ticket: captions, the hints under its fields, quick leverages, the summary and what is in the way. */
.vela-sim-caption { color: ${t.fg.muted}; font-size: 11px; }
.vela-sim-hint:where(:not([hidden])) { margin-top: -4px; text-align: end; color: ${t.fg.muted}; font-size: 11px; font-variant-numeric: tabular-nums; unicode-bidi: isolate; }
.vela-sim-quick:where(:not([hidden])) { display: flex; gap: 3px; }
.vela-sim-quick > * { flex: 1; justify-content: center; min-width: 0; }
.vela-sim-summary { border-top: 1px dashed ${t.border}; padding-top: 8px; }
.vela-sim-warnings:where(:not([hidden])) { display: flex; flex-direction: column; gap: 6px; margin-bottom: 10px; }
/* Sticks to the foot of the page (over its padding), so the button and what stops it are seen without scrolling. */
.vela-sim-submit:where(:not([hidden])) { position: sticky; bottom: -10px; margin: 0 -10px -10px; padding: 8px 10px 10px; border-top: 1px solid ${t.border}; background: ${t.bg}; }
.vela-sim-warning:where(:not([hidden])) { display: flex; align-items: center; gap: 8px; color: ${t.danger}; line-height: 1.4; }
.vela-sim-warning > span { flex: 1; min-width: 0; }
.vela-sim-grid:where(:not([hidden])) { display: grid; grid-template-columns: 1fr auto; gap: 6px 12px; margin: 8px 0 12px; }
.vela-sim-grid dt { color: ${t.fg.muted}; }
.vela-sim-grid dd { margin: 0; text-align: end; font-variant-numeric: tabular-nums; unicode-bidi: isolate; color: ${t.fg.bright}; }
.vela-sim-actions:where(:not([hidden])) { display: flex; gap: 8px; }
.vela-sim-actions > * { flex: 1; justify-content: center; }
.vela-sim-warn { color: ${t.danger}; margin: 0 0 8px; }
.vela-sim-list { display: flex; flex-direction: column; gap: 6px; }
.vela-sim-trade:where(:not([hidden])) {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    align-items: center;
    gap: 4px 8px;
    padding: 6px 8px;
    border: 1px solid ${t.border.soft};
    border-radius: ${t.radius.sm};
}
.vela-sim-trade-title { font-weight: 600; color: ${t.fg.bright}; }
.vela-sim-trade-sub { grid-column: 1 / -1; color: ${t.fg.muted}; font-variant-numeric: tabular-nums; unicode-bidi: isolate; }
.vela-sim-num { font-variant-numeric: tabular-nums; white-space: nowrap; unicode-bidi: isolate; }
.vela-sim-num[data-dir='up'], .vela-sim-side[data-side='long'] { color: ${t.up}; }
.vela-sim-num[data-dir='down'], .vela-sim-side[data-side='short'] { color: ${t.down}; }
/* Order form: the type switch, the limit price, the trailing stop. */
.vela-sim-form:where(:not([hidden])) { display: flex; flex-direction: column; gap: 8px; margin-bottom: 10px; }
.vela-sim-row:where(:not([hidden])) { display: flex; align-items: center; gap: 8px; color: ${t.fg.muted}; }
.vela-sim-row > span { flex: 1; min-width: 0; }
.vela-sim-row .vela-input, .vela-sim-row [data-slot='input'] { max-width: 110px; }
.vela-sim-group { margin: 12px 0 6px; color: ${t.fg.muted}; font-size: 10px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; }
.vela-sim-group:first-child { margin-top: 0; }
/* Waiting orders sit above open positions: the second title keeps its gap only under a list. */
.vela-sim-positions:where(:not(:empty)) + .vela-sim-positions > .vela-sim-group:first-child { margin-top: 12px; }
.vela-sim-controls:where(:not([hidden])) { grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; color: ${t.fg.muted}; }
.vela-sim-controls .vela-input, .vela-sim-controls [data-slot='input'] { max-width: 84px; }
.vela-sim-unit { color: ${t.fg.muted}; }
.vela-sim-footer { margin-top: 10px; display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
.vela-sim-files { display: flex; flex-wrap: wrap; gap: 6px; }
.vela-sim-labels:where(:not([hidden])) { grid-column: 1 / -1; display: flex; gap: 6px; }
.vela-sim-labels > * { flex: 1; min-width: 0; }
.vela-sim-labels [data-slot='input'] { max-width: none; }
.vela-sim-shots:where(:not([hidden])) { grid-column: 1 / -1; display: flex; gap: 6px; }
.vela-sim-shot { padding: 0; border: 1px solid ${t.border.soft}; border-radius: ${t.radius.sm}; background: transparent; cursor: pointer; overflow: hidden; line-height: 0; }
.vela-sim-shot img { height: 48px; width: auto; display: block; }
.vela-sim-shots-large { display: flex; flex-wrap: wrap; gap: 12px; }
.vela-sim-shots-large figure { margin: 0; flex: 1 1 320px; min-width: 0; }
.vela-sim-shots-large img { width: 100%; height: auto; border: 1px solid ${t.border.soft}; border-radius: ${t.radius.sm}; }
.vela-sim-shots-large figcaption { margin-top: 4px; color: ${t.fg.muted}; }
.vela-sim-row[data-wide] .vela-input, .vela-sim-row[data-wide] [data-slot='input'] { max-width: none; flex: 1; }
.vela-sim-table { width: 100%; border-collapse: collapse; margin: 6px 0 10px; font-variant-numeric: tabular-nums; }
.vela-sim-table th { color: ${t.fg.muted}; font-weight: 500; text-align: end; padding: 3px 4px; }
.vela-sim-table td { text-align: end; padding: 3px 4px; border-top: 1px solid ${t.border.faint}; }
.vela-sim-table th:first-child, .vela-sim-table td:first-child { text-align: start; }
.vela-sim-table tr[data-best] td { color: ${t.accent}; font-weight: 600; }

}`;

export function fmtPrice(ctx: WidgetContext, v: number, decimals: number): string {
    return ctx.i18n.format.price(v, { decimals });
}

export function fmtNum(ctx: WidgetContext, v: number, decimals = 2): string {
    return ctx.i18n.format.price(v, { decimals });
}

/** Colour an element by the sign of a result. */
export function signed(el: HTMLElement, v: number): HTMLElement {
    if (v > 0) el.dataset.dir = 'up';
    else if (v < 0) el.dataset.dir = 'down';
    return el;
}

export function grid(ctx: WidgetContext, rows: Array<[MessageLike, string | HTMLElement]>): HTMLElement {
    const doc = ctx.host.ownerDocument;
    const dl = doc.createElement('dl');
    dl.className = 'vela-sim-grid';
    for (const [label, value] of rows) {
        const dt = doc.createElement('dt');
        dt.textContent = ctx.i18n.t(label);
        const dd = doc.createElement('dd');
        if (typeof value === 'string') dd.textContent = value;
        else dd.append(value);
        dl.append(dt, dd);
    }
    return dl;
}

export function note(ctx: WidgetContext, text: MessageLike, className = 'vela-sim-note'): HTMLElement {
    return Object.assign(ctx.host.ownerDocument.createElement('p'), { className, textContent: ctx.i18n.t(text) });
}

/** A word coloured as the long or the short side. */
export function sideLabel(ctx: WidgetContext, side: TradeSide, text: MessageLike): HTMLElement {
    const el = Object.assign(ctx.host.ownerDocument.createElement('span'), { className: 'vela-sim-side', textContent: ctx.i18n.t(text) });
    el.dataset.side = side;
    return el;
}

/** The options of a method picker: every method, then "No method". */
export function methodOptions(ctx: WidgetContext, methods: MethodBook): Array<{ value: string; label: string }> {
    return [...methods.methods.map((m) => ({ value: m.id, label: m.name })), { value: NO_METHOD, label: ctx.i18n.t(METHOD_TEXT.noMethod) }];
}

/** Tags and a note for a trade or order the engine holds; each change is saved at once. */
export function labelRow(ctx: WidgetContext, session: SimSession, id: string, tags: readonly string[] | undefined, noteText: string | undefined, methodId?: string): HTMLElement {
    const tr = ctx.i18n;
    const row = Object.assign(ctx.host.ownerDocument.createElement('div'), { className: 'vela-sim-labels' });
    const tagsInput = createInput({ size: 'sm' });
    const noteInput = createInput({ size: 'sm' });
    tagsInput.input.value = formatTags(tags);
    noteInput.input.value = noteText ?? '';
    noteInput.input.maxLength = MAX_NOTE_LENGTH;
    tagsInput.input.setAttribute('aria-label', tr.t(TEXT.tags));
    noteInput.input.setAttribute('aria-label', tr.t(TEXT.note));
    tagsInput.input.placeholder = tr.t(TEXT.tagsHint);
    noteInput.input.placeholder = tr.t(TEXT.noteHint);
    const commit = (): void => void session.engine.setLabels(id, { tags: parseTags(tagsInput.input.value), note: cleanNote(noteInput.input.value) });
    tagsInput.input.addEventListener('change', commit);
    noteInput.input.addEventListener('change', commit);
    row.append(tagsInput.el, noteInput.el);
    if (session.methods.methods.length) {
        const pick = createSelect({
            options: methodOptions(ctx, session.methods),
            value: session.methods.has(methodId) ? methodId! : NO_METHOD,
            size: 'sm',
            list: { host: ctx.host },
            onValueChange: (v) => session.moveToMethod(id, v === NO_METHOD ? null : v),
        });
        pick.el.setAttribute('aria-label', tr.t(METHOD_TEXT.method));
        row.append(pick.el);
    }
    return row;
}

/**
 * The head of a trade's card: side and market, its result in R, the action button, and its levels.
 * `valued` is the trade with the price its result is counted at (an open trade: the replay's last close).
 */
export function tradeCard(ctx: WidgetContext, session: SimSession, trade: SimTrade, valued: SimTrade, action: HTMLElement): HTMLElement {
    const doc = ctx.host.ownerDocument;
    const tr = ctx.i18n;
    const card = doc.createElement('div');
    card.className = 'vela-sim-trade';
    card.dataset.trade = trade.id;
    const title = doc.createElement('span');
    title.className = 'vela-sim-trade-title';
    title.append(sideLabel(ctx, trade.side, trade.side === 'long' ? TEXT.long : TEXT.short), ` ${trade.symbol} · ${trade.timeframe}`);
    const decimals = priceDecimals(trade.entry, trade.pip);
    const r = resultR(valued);
    const pips = resultPips(valued, session.pips.pipOf(valued));
    const rEl = signed(Object.assign(doc.createElement('span'), { className: 'vela-sim-num', textContent: `${fmtNum(ctx, r)}R` }), r);
    const sub = doc.createElement('span');
    sub.className = 'vela-sim-trade-sub';
    const outcome = trade.outcome ? ` · ${tr.t(trade.outcome === 'tp' ? TEXT.outcomeTp : trade.outcome === 'sl' ? TEXT.outcomeSl : TEXT.outcomeManual)}` : '';
    const exit = trade.exit !== undefined ? ` → ${fmtPrice(ctx, trade.exit, decimals)}` : '';
    const was = trade.sl !== initialStop(trade) ? ` (${tr.t(TEXT.slWas, { price: fmtPrice(ctx, initialStop(trade), decimals) })})` : '';
    const trail = trade.trailPct !== undefined ? ` · ${tr.t(TEXT.trailSub, { pct: String(trade.trailPct) })}` : '';
    sub.textContent =
        `${fmtPrice(ctx, trade.entry, decimals)}${exit} · ${tr.t(TEXT.pips, { value: fmtNum(ctx, pips, 1) })} · ` +
        `SL ${fmtPrice(ctx, trade.sl, decimals)}${was} · TP ${fmtPrice(ctx, trade.tp, decimals)} · 1:${fmtNum(ctx, plannedRR(trade))}${trail}${outcome}`;
    card.append(title, rEl, action, sub);
    return card;
}
