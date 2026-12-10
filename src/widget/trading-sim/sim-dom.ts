// DOM pieces the simulator's views share: number formats, small elements, the table of trades and
// orders, and the stylesheet.
import { createButton } from '@luxalgo/vela-ui/button';
import { dataTableDef } from '@luxalgo/vela-ui/data-table';
import { createInput } from '@luxalgo/vela-ui/input';
import { createSelect } from '@luxalgo/vela-ui/select';
import { css } from '@luxalgo/vela-ui/css';
import { t } from '@luxalgo/vela-ui/t';
import type { MessageLike } from '../../core/i18n/types';
import type { WidgetContext } from '../contributions';
import { priceDecimals } from '../price-decimals';
import { timeframeLabel } from '../timeframe';
import { METHOD_TEXT, NO_METHOD } from './method-cards';
import type { MethodBook } from './methods';
import { initialStop, plannedRR, resultPips, type SimTrade, type TradeSide } from './sim-engine';
import type { SimSession } from './sim-session';
import { TEXT, fmtMoney } from './sim-text';
import { MAX_NOTE_LENGTH, cleanNote, formatTags, parseTags } from './trade-labels';

export const SIM_STYLE_ID = 'vela-widget-sim';
export const SIM_CSS = css`@layer vela.chrome {

.vela-sim:where(:not([hidden])) { display: flex; flex-direction: column; height: 100%; min-height: 0; font-size: 12px; }
.vela-sim-history-filters:where(:not([hidden])) { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; padding: 8px 10px 4px; }
/* A panel dragged narrower than its tabs scrolls them sideways instead of hiding the last ones. */
.vela-sim-tabs { padding: 4px 8px 0; border-bottom: 1px solid ${t.border}; overflow-x: auto; scrollbar-width: thin; }
/* The two tabs share the panel's width. */
.vela-sim-tabs > * { flex: 1; }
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
/* Positions, pending orders and history: one table each, a row per trade, its details folded under it. */
.vela-sim-orders { width: 100%; border-collapse: separate; border-spacing: 0; font-variant-numeric: tabular-nums; }
.vela-sim-th { position: sticky; top: 0; z-index: ${dataTableDef.vars['head-z']}; padding: 5px 8px; border-bottom: 1px solid ${t.border}; background: ${t.bg}; color: ${t.fg.muted}; font-size: 11px; font-weight: 500; text-align: end; white-space: nowrap; }
.vela-sim-cell { padding: 4px 8px; border-bottom: 1px solid ${t.border.faint}; color: ${t.fg.bright}; text-align: end; vertical-align: middle; white-space: nowrap; }
.vela-sim-th:first-child, .vela-sim-cell:first-child { padding-inline-start: 10px; text-align: start; }
/* The buttons stay in reach when a narrow dock scrolls the table sideways. */
.vela-sim-pin { position: sticky; inset-inline-end: 0; background: ${t.bg}; padding-inline-end: 10px; }
.vela-sim-line { line-height: 16px; unicode-bidi: isolate; }
.vela-sim-under { color: ${t.fg.muted}; font-size: 11px; }
.vela-sim-tp { color: ${t.up}; font-size: inherit; }
.vela-sim-sl { color: ${t.down}; font-size: inherit; }
.vela-sim-about { max-width: 240px; overflow: hidden; text-overflow: ellipsis; }
.vela-sim-strong { font-weight: 700; }
.vela-sim-actions-cell:where(:not([hidden])) { display: flex; justify-content: flex-end; align-items: center; gap: 4px; }
.vela-sim-toggle .vela-icon { transition: transform ${t.dur.fast} ease; }
.vela-sim-toggle[aria-expanded='true'] .vela-icon { transform: rotate(180deg); }
.vela-sim-group-cell { padding: 10px 10px 4px; border-bottom: 1px solid ${t.border.faint}; color: ${t.fg.muted}; font-size: 10px; font-weight: 700; letter-spacing: 0.08em; text-align: start; text-transform: uppercase; }
.vela-sim-details-cell { border-bottom: 1px solid ${t.border.faint}; text-align: start; }
/* As wide as what is in view, whatever the table's own width. */
.vela-sim-details-body:where(:not([hidden])) { position: sticky; inset-inline-start: 0; box-sizing: border-box; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 16px; max-width: 100cqi; padding: 6px 10px 8px; color: ${t.fg.muted}; }
.vela-sim-facts:where(:not([hidden])) { display: flex; flex-wrap: wrap; gap: 4px 12px; width: 100%; font-size: 11px; }
.vela-sim-estimate { margin: 0; color: ${t.fg.muted}; font-size: 11px; }
.vela-sim-badge { padding: 0 5px; border: 1px solid ${t.danger}; border-radius: ${t.radius.sm}; color: ${t.danger}; font-size: 10px; font-weight: 700; }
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
.vela-sim-controls:where(:not([hidden])) { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; color: ${t.fg.muted}; }
.vela-sim-controls .vela-input, .vela-sim-controls [data-slot='input'] { max-width: 84px; }
.vela-sim-unit { color: ${t.fg.muted}; }
.vela-sim-footer:where(:not([hidden])) { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; margin-top: 8px; padding: 0 10px; }
.vela-sim-files { display: flex; flex-wrap: wrap; gap: 6px; }
.vela-sim-labels:where(:not([hidden])) { display: flex; flex: 1 1 320px; gap: 6px; }
.vela-sim-labels > * { flex: 1; min-width: 0; }
.vela-sim-labels [data-slot='input'] { max-width: none; }
.vela-sim-shots:where(:not([hidden])) { display: flex; gap: 6px; }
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

/** A table of trades or orders: one header per column, and an unnamed last one for the buttons. */
export function orderTable(ctx: WidgetContext, headers: readonly MessageLike[]): HTMLTableElement {
    const doc = ctx.host.ownerDocument;
    const table = Object.assign(doc.createElement('table'), { className: 'vela-sim-orders' });
    const row = table.createTHead().insertRow();
    for (const header of [...headers, null]) row.append(Object.assign(doc.createElement('th'), { scope: 'col', className: header === null ? 'vela-sim-th vela-sim-pin' : 'vela-sim-th', textContent: header === null ? '' : ctx.i18n.t(header) }));
    return table;
}

/** One cell: its figure, and what stands under it. A missing line is left out. */
export function cell(doc: Document, name: string, ...lines: Array<string | HTMLElement | null>): HTMLTableCellElement {
    const td = Object.assign(doc.createElement('td'), { className: 'vela-sim-cell' });
    td.dataset.cell = name;
    for (const line of lines) {
        if (line === null || line === '') continue;
        const el = Object.assign(doc.createElement('div'), { className: td.childElementCount ? 'vela-sim-line vela-sim-under' : 'vela-sim-line' });
        el.append(line);
        td.append(el);
    }
    return td;
}

/** The target over the stop, each in its colour. */
export function levelsCell(doc: Document, tp: string, sl: string): HTMLTableCellElement {
    const td = cell(doc, 'levels', tp, sl);
    td.firstElementChild!.classList.add('vela-sim-tp');
    td.lastElementChild!.classList.add('vela-sim-sl');
    return td;
}

/** The first cell: the side, its leverage and the market; under them, what is worth knowing at a glance. */
export function marketCell(ctx: WidgetContext, side: TradeSide, label: MessageLike, market: { symbol: string; timeframe: string }, leverage: number | undefined, extra: ReadonlyArray<string | undefined>): HTMLTableCellElement {
    const doc = ctx.host.ownerDocument;
    const chip = sideLabel(ctx, side, label);
    if (leverage !== undefined) chip.append(` ${ctx.i18n.t(TEXT.times, { leverage: String(leverage) })}`);
    const head = doc.createElement('span');
    head.append(chip, ` ${market.symbol} · ${timeframeLabel(market.timeframe, ctx.i18n)}`);
    const under = extra.filter(Boolean).join(' · ');
    const td = cell(doc, 'position', head, under || null);
    if (under) {
        const line = td.lastElementChild as HTMLElement;
        line.classList.add('vela-sim-about');
        line.title = under;
    }
    return td;
}

/**
 * One trade or order of a table: its row, and under it the details its button opens. `open` holds which are
 * open, so they stay so across renders.
 */
export function entryBody(ctx: WidgetContext, id: string, open: Set<string>, cells: HTMLTableCellElement[], actions: HTMLElement[], details: Array<HTMLElement | null>): HTMLTableSectionElement {
    const doc = ctx.host.ownerDocument;
    const body = Object.assign(doc.createElement('tbody'), { className: 'vela-sim-trade' });
    const more = Object.assign(doc.createElement('tr'), { className: 'vela-sim-details', hidden: !open.has(id) });
    const toggle = createButton({
        icon: 'chevron-down',
        size: 'icon-xs',
        variant: 'ghost',
        label: ctx.i18n.t(TEXT.details),
        onClick: () => {
            if (!open.delete(id)) open.add(id);
            more.hidden = !open.has(id);
            toggle.setAttribute('aria-expanded', String(open.has(id)));
        },
    }).el;
    toggle.classList.add('vela-sim-toggle');
    toggle.dataset.sim = 'details';
    toggle.setAttribute('aria-expanded', String(open.has(id)));
    const buttons = Object.assign(doc.createElement('div'), { className: 'vela-sim-actions-cell' });
    buttons.append(toggle, ...actions);
    const last = Object.assign(doc.createElement('td'), { className: 'vela-sim-cell vela-sim-pin' });
    last.append(buttons);
    const row = doc.createElement('tr');
    row.append(...cells, last);
    const content = Object.assign(doc.createElement('div'), { className: 'vela-sim-details-body' });
    content.append(...details.filter((d): d is HTMLElement => d !== null));
    const wide = Object.assign(doc.createElement('td'), { className: 'vela-sim-details-cell', colSpan: cells.length + 1 });
    wide.append(content);
    more.append(wide);
    body.append(row, more);
    return body;
}

/** A trade's result in R, coloured by its sign. */
export function resultInR(ctx: WidgetContext, r: number): HTMLElement {
    const text = ctx.i18n.t(METHOD_TEXT.netR, { value: fmtNum(ctx, r) });
    return signed(Object.assign(ctx.host.ownerDocument.createElement('span'), { className: 'vela-sim-num', textContent: text }), r);
}

/** What a trade nets, coloured by its sign (`\u2248` for an estimate). */
export function moneyText(ctx: WidgetContext, value: number, estimated = false): HTMLElement {
    const textContent = `${estimated ? '\u2248' : ''}${fmtMoney(ctx, value, true)}`;
    return signed(Object.assign(ctx.host.ownerDocument.createElement('span'), { className: 'vela-sim-num vela-sim-strong', textContent }), value);
}

/** The figures a row has no column for: the planned reward, the move in pips, and what became of the stop. */
export function tradeFacts(ctx: WidgetContext, session: SimSession, trade: SimTrade, valued: SimTrade): HTMLElement {
    const doc = ctx.host.ownerDocument;
    const tr = ctx.i18n;
    const facts = [tr.t(TEXT.rrFact, { ratio: `1:${fmtNum(ctx, plannedRR(trade))}` }), tr.t(TEXT.pips, { value: fmtNum(ctx, resultPips(valued, session.pips.pipOf(valued)), 1) })];
    if (trade.sl !== initialStop(trade)) facts.push(tr.t(TEXT.stopWas, { price: fmtPrice(ctx, initialStop(trade), priceDecimals(trade.entry, trade.pip)) }));
    if (trade.trailPct !== undefined) facts.push(tr.t(TEXT.trailSub, { pct: String(trade.trailPct) }));
    const el = Object.assign(doc.createElement('div'), { className: 'vela-sim-facts' });
    el.append(...facts.map((textContent) => Object.assign(doc.createElement('span'), { textContent })));
    return el;
}
