// What the user is doing in the trade simulator, with no view attached: the position being drawn,
// the order settings, the replay it all runs on, and every action. Views read it, call it, and
// render again when it says something changed.
import type { Vela } from '../../Vela';
import type { OHLCV } from '../../core/model/ohlcv';
import type { MessageLike } from '../../core/i18n/types';
import type { WidgetContext } from '../contributions';
import type { WorkspaceReplay } from '../../workspace/WorkspaceReplay';
import { priceDecimals } from '../price-decimals';
import { timeframeMs } from '../timeframe';
import type { MethodBook } from './methods';
import { METHOD_TEXT } from './method-cards';
import { resultR, validLevels, type SimTrade, type SimulationEngine, type StopMove, type TradeSide } from './sim-engine';
import type { PipSizes } from './pip-sizes';
import type { TradeEvidence } from './trade-evidence';
import { afterPaint, captureShot } from './trade-shot';
import { LOOKBACK_BARS, contextWindow, toCandle } from './trade-window';
import { cleanNote, parseTags } from './trade-labels';
import { buildBackup, buildDataset, parseBackup } from './trade-archive';
import { extrasOf } from './sim-storage';
import { downloadText } from './download';
import { TEXT } from './sim-text';

/** Test seams: how a screenshot is taken and how the session waits for the chart to repaint. */
export interface SessionOptions {
    capture?: () => string | null;
    paint?: () => Promise<void>;
    download?: (filename: string, text: string, mime: string) => void;
}

/** A page of the panel an action asks to see. */
export type SimPage = 'order' | 'positions';

/** Stop distance of a new position, in average true ranges; the target sits at twice that. */
const STOP_ATR = 1;
const DEFAULT_RR = 2;
/** How far a fresh limit order starts from the price, in average true ranges. */
const LIMIT_OFFSET_ATR = 0.5;
/** Bars of history behind the cursor for the average true range. */
const ATR_BARS = 14;
/** How far right of the entry the position box reaches, in bars. */
const BOX_BARS = 25;
/** How long Continue waits for the method's symbol and timeframe to load before giving up. */
const MARKET_WAIT_MS = 15_000;

function replayOf(ctx: WidgetContext): WorkspaceReplay | null {
    return (ctx as WidgetContext & { replay?: WorkspaceReplay }).replay ?? null;
}

/** Average true range over `bars` (their first bar only seeds the previous close). */
export function averageTrueRange(bars: readonly OHLCV[]): number {
    let sum = 0;
    let n = 0;
    for (let i = 1; i < bars.length; i += 1) {
        const b = bars[i]!;
        const prev = bars[i - 1]!.close;
        sum += Math.max(b.high - b.low, Math.abs(b.high - prev), Math.abs(b.low - prev));
        n += 1;
    }
    return n ? sum / n : 0;
}

/** The bars of `symbol` up to `to`, newest last, straight from its data source. */
async function barsUpTo(chart: Vela, symbol: string, timeframe: string, to: number, limit: number): Promise<OHLCV[]> {
    const r = chart.data.resolve(symbol);
    const provider = r ? chart.data.providerInstance(r.provider) : undefined;
    if (!r || !provider) return [];
    const bars = await provider.getBars(r.ticker, timeframe, { to, limit });
    return bars.filter((b) => b.time <= to);
}

/** A trade's drawing: on which chart (drawing ids are per chart) and where its box sits in time. */
interface DrawingRef {
    chart: Vela;
    id: string;
    entryTime: number;
    endTime: number;
}

interface Draft {
    drawingId: string;
    entryTime: number;
}

/** The levels a position drawing shows: entry, stop, target, and the side they make. */
export interface DraftLevels {
    entry: number;
    sl: number;
    tp: number;
    side: TradeSide;
}

function levelsOf(chart: Vela, id: string): DraftLevels | null {
    const d = chart.drawings.all().find((x) => x.id === id);
    const [e, s, tg] = d?.anchors ?? [];
    if (!e || !s || !tg) return null;
    return { entry: e.price, sl: s.price, tp: tg.price, side: tg.price >= e.price ? 'long' : 'short' };
}

const stamp = (): string => new Date().toISOString().slice(0, 10);

export class SimSession {
    private current: Vela | null = null;
    private chartOffs: Array<() => void> = [];
    private readonly offs: Array<() => void> = [];
    private readonly changeListeners = new Set<() => void>();
    private readonly showListeners = new Set<(page: SimPage) => void>();
    private readonly shotListeners = new Set<(id: string) => void>();
    /** The method the running replay records into: the one it was started for, or the last one that traded in it. */
    private replayOwner: string | null = null;
    /** Counts Continue requests, so a newer one (or closing the panel) cancels an older one still waiting. */
    private continueSeq = 0;
    private cancelWait: (() => void) | null = null;
    private draft: Draft | null = null;
    /** The drawing of each open trade. */
    private readonly drawingOf = new Map<string, DrawingRef>();
    private latest: OHLCV | null = null;
    /** The newest revealed bar of each market this replay has shown, keyed by `marketKey`. */
    private readonly lastOf = new Map<string, OHLCV>();
    /** The newest bar the chart delivered, as the user saw it: a bar still forming differs from the provider's finished one. */
    private seenBar: OHLCV | null = null;
    private tick = 0;
    private places = 2;
    private problem: MessageLike | null = null;
    /** Orders that ended before they filled: their plan screenshot must not be saved after the fact. */
    private readonly noPlanShot = new Set<string>();
    private type: 'market' | 'limit' = 'market';
    private readonly trailing = { on: false, pct: 1 };
    /** Set while a stop is written to the chart, so the resulting edit event is not read back as the user's. */
    private syncing = false;
    /** Whether an exported backup carries the screenshots. */
    includeShots = true;

    constructor(
        private readonly ctx: WidgetContext,
        readonly engine: SimulationEngine,
        readonly pips: PipSizes,
        readonly evidence: TradeEvidence,
        readonly methods: MethodBook,
        private readonly opts: SessionOptions = {},
    ) {
        this.offs.push(
            methods.subscribe(() => {
                this.ctx.stateChanged();
                this.changed();
            }),
            engine.subscribe(() => {
                this.ctx.stateChanged();
                this.syncStopDrawings();
                this.changed();
            }),
            pips.subscribe(() => {
                this.ctx.stateChanged();
                this.changed();
            }),
            engine.onRemove((ids) => {
                for (const id of ids) {
                    this.shotsChanged(id);
                    void this.evidence.remove(id);
                }
            }),
            engine.onFill((trade) => {
                const ref = this.drawingOf.get(trade.id);
                if (ref) ref.chart.drawings.lock(ref.id, false); // a running trade's stop can be dragged
                const price = this.ctx.i18n.format.price(trade.entry, { decimals: priceDecimals(trade.entry, trade.pip) });
                this.ctx.toast(this.ctx.i18n.t(TEXT.filledToast, { symbol: trade.symbol, price }), 'info');
            }),
        );
        const replay = replayOf(ctx);
        if (replay) {
            this.offs.push(
                replay.on('replay:start', () => {
                    this.replayOwner = this.methods.activeId;
                    this.recordSession();
                    this.onReplayMoved();
                }),
                replay.on('replay:end', () => {
                    this.replayOwner = null;
                    this.onReplayMoved();
                }),
                replay.on('replay:step', () => {
                    this.recordSession();
                    this.changed();
                }),
            );
        }
    }

    // ── what a view reads ──────────────────────────────────────

    get chart(): Vela | null {
        return this.current;
    }

    get replayActive(): boolean {
        return replayOf(this.ctx)?.state.active ?? false;
    }

    /** The last bar the replay showed, of whatever market the chart was on. */
    get lastBar(): OHLCV | null {
        return this.latest;
    }

    /** The last bar the replay showed of `symbol`: its positions are valued, moved and closed at this price. */
    lastBarOf(symbol: string): OHLCV | null {
        return this.lastOf.get(this.marketKey(symbol)) ?? null;
    }

    /** One key per market, as the history filter groups them: `binance:BTCUSDT` and `BTCUSDT` are one. */
    private marketKey(symbol: string): string {
        return this.current?.data.canonicalSymbol?.(symbol) ?? symbol;
    }

    /** Price decimals of the market the draft is on. */
    get decimals(): number {
        return this.places;
    }

    /** Tick size of the market the draft is on; 0 before a first draft. */
    get pip(): number {
        return this.tick;
    }

    get orderType(): 'market' | 'limit' {
        return this.type;
    }

    get trail(): Readonly<{ on: boolean; pct: number }> {
        return this.trailing;
    }

    /** Why the draft could not be placed, if it could not. */
    get warning(): MessageLike | null {
        return this.problem;
    }

    draftLevels(): DraftLevels | null {
        return this.current && this.draft ? levelsOf(this.current, this.draft.drawingId) : null;
    }

    // ── notices ────────────────────────────────────────────────

    /** Anything a view shows may have changed. */
    subscribe(cb: () => void): () => void {
        this.changeListeners.add(cb);
        return () => void this.changeListeners.delete(cb);
    }

    /** An action wants its page in front. */
    onShow(cb: (page: SimPage) => void): () => void {
        this.showListeners.add(cb);
        return () => void this.showListeners.delete(cb);
    }

    /** The saved screenshots of a trade are not what a view may have read before. */
    onShotsChanged(cb: (id: string) => void): () => void {
        this.shotListeners.add(cb);
        return () => void this.shotListeners.delete(cb);
    }

    private changed(): void {
        for (const cb of this.changeListeners) cb();
    }

    private show(page: SimPage): void {
        for (const cb of this.showListeners) cb(page);
    }

    private shotsChanged(id: string): void {
        for (const cb of this.shotListeners) cb(id);
    }

    // ── the chart and the replay ───────────────────────────────

    /** Follow the active chart: its bars close trades, its drawings carry the draft. */
    bindChart(chart: Vela): void {
        if (chart === this.current) return;
        for (const off of this.chartOffs.splice(0)) off();
        this.current = chart;
        this.chartOffs.push(
            chart.on('bar', (bar) => this.onBar(bar)),
            chart.on('drawing:edited', (e) => {
                if (e.id === this.draft?.drawingId) this.changed();
                else this.reconcileDrawing(chart, e.id);
            }),
            chart.on('drawing:removed', (e) => {
                if (e.id === this.draft?.drawingId) {
                    this.draft = null;
                    this.changed();
                }
                // A trade whose drawing was deleted keeps running without one.
                for (const [tradeId, ref] of this.drawingOf) if (ref.chart === chart && ref.id === e.id) this.drawingOf.delete(tradeId);
            }),
            chart.on('market:changed', () => this.changed()),
            chart.on('locale:changed', () => this.changed()),
        );
        this.changed();
    }

    private onBar(bar: OHLCV): void {
        const chart = this.current;
        if (!chart || !this.replayActive) return;
        this.latest = bar;
        this.seenBar = bar;
        const { symbol = '', timeframe = '' } = chart.market;
        this.lastOf.set(this.marketKey(symbol), bar);
        // The candle joins the windows first, so the bar that closes a trade is in its window.
        this.evidence.append(symbol, timeframe, toCandle(bar));
        const done = this.engine.onBar(symbol, timeframe, bar);
        for (const trade of done) {
            const ref = this.drawingOf.get(trade.id);
            this.drawingOf.delete(trade.id);
            void this.finishTrade(trade, ref);
            const outcome = this.ctx.i18n.t(trade.outcome === 'tp' ? TEXT.outcomeTp : TEXT.outcomeSl);
            const r = this.ctx.i18n.format.price(resultR(trade), { decimals: 2 });
            this.ctx.toast(this.ctx.i18n.t(TEXT.closedToast, { symbol: trade.symbol, outcome, r }), trade.outcome === 'tp' ? 'success' : 'error');
        }
        if (!done.length && this.engine.openTrades.length) this.changed();
    }

    /** A replay that seeks or ends takes its open trades and the draft with it. */
    private onReplayMoved(): void {
        const dropped = this.engine.cancelOpen();
        const waiting = this.engine.cancelAllPending(this.latest?.time ?? 0);
        for (const t of [...dropped, ...waiting]) this.dropDrawing(this.drawingOf.get(t.id));
        // A trade the replay cancelled has no result, so nothing of it is kept; an order that never
        // filled keeps its candles but not the plan's screenshot.
        for (const t of dropped) {
            this.evidence.discard(t.id);
            void this.evidence.remove(t.id);
        }
        for (const o of waiting) {
            this.noPlanShot.add(o.id);
            void this.evidence.removeShot(o.id, 'open');
            void this.evidence.finish(o.id);
        }
        this.drawingOf.clear();
        this.cancelDraft();
        this.latest = null;
        this.lastOf.clear();
        this.seenBar = null;
        const count = dropped.length + waiting.length;
        if (count) this.ctx.toast(this.ctx.i18n.t(TEXT.cancelledToast, { count }), 'info');
        this.changed();
    }

    // ── evidence ───────────────────────────────────────────────

    /** `bars` with the one at the seen bar's time replaced by what the replay showed (never the provider's later-finished version). */
    private withSeen(bars: OHLCV[], seen: OHLCV | null): OHLCV[] {
        const last = bars[bars.length - 1];
        return seen && last && last.time === seen.time ? [...bars.slice(0, -1), seen] : bars;
    }

    /** A screenshot of the chart as it is now; null when the renderer cannot make one. */
    private capture(): string | null {
        if (this.opts.capture) return this.opts.capture();
        try {
            return captureShot(this.current?.renderer.screenshotCanvas() ?? null, this.ctx.host.ownerDocument);
        } catch {
            return null;
        }
    }

    private paint(): Promise<void> {
        if (this.opts.paint) return this.opts.paint();
        const win = this.ctx.host.ownerDocument.defaultView;
        return win ? afterPaint(win) : Promise.resolve();
    }

    /** Save a screenshot of the chart once it has repainted. A failure never reaches the trade. */
    private async shoot(id: string, kind: 'open' | 'close'): Promise<void> {
        try {
            await this.paint();
            if (kind === 'open' && this.noPlanShot.has(id)) return;
            await this.evidence.saveShot(id, kind, this.capture());
        } catch {
            // best effort: a trade does not depend on its picture
        }
    }

    /**
     * A trade ended: stop its window at this bar, take the closing screenshot while its plan is still
     * drawn, then remove the drawing.
     */
    private async finishTrade(trade: SimTrade, ref: DrawingRef | undefined): Promise<void> {
        const saved = this.evidence.finish(trade.id);
        // A picture of another market would be no record of this trade.
        const onChart = this.marketKey(this.current?.market.symbol ?? '') === this.marketKey(trade.symbol);
        try {
            if (onChart) await this.shoot(trade.id, 'close');
            await saved;
        } finally {
            this.dropDrawing(ref);
            this.shotsChanged(trade.id);
            this.changed();
        }
    }

    private dropDrawing(ref: DrawingRef | undefined): void {
        if (!ref) return;
        ref.chart.drawings.lock(ref.id, false);
        ref.chart.drawings.remove(ref.id);
    }

    // ── placing an order ───────────────────────────────────────

    /** Buy or Sell: a position at the replay's close, its stop one average range away, its target twice that. */
    async openDraft(side: TradeSide): Promise<void> {
        const chart = this.current;
        const replay = replayOf(this.ctx);
        const cursor = replay?.state.cursorTime;
        if (!chart || !replay || cursor == null) return;
        replay.pause();
        this.cancelDraft();
        const { symbol = '', timeframe = '' } = chart.market;
        const bars = this.withSeen(await barsUpTo(chart, symbol, timeframe, cursor, ATR_BARS + 1).catch(() => [] as OHLCV[]), this.seenBar);
        const last = bars[bars.length - 1] ?? this.lastBarOf(symbol);
        if (!last) {
            this.ctx.toast(this.ctx.i18n.t(TEXT.noPrice), 'error');
            return;
        }
        this.latest = last;
        this.lastOf.set(this.marketKey(symbol), last);
        const info = await chart.data.symbolInfo(symbol).catch(() => undefined);
        const mintick = typeof info?.mintick === 'number' && info.mintick > 0 ? info.mintick : undefined;
        this.places = priceDecimals(last.close, mintick);
        // The trade keeps the tick size; a user pip size applies only where results are read.
        this.tick = mintick ?? 10 ** -this.places;
        const atr = averageTrueRange(bars) || last.close * 0.01;
        const d = side === 'long' ? 1 : -1;
        // A fresh limit order starts half a range on the favorable side of the price (a buy below, a
        // sell above), so placing it without typing a price waits for a pullback instead of being
        // refused for sitting on the current price.
        const entry = this.type === 'limit' ? last.close - d * atr * LIMIT_OFFSET_ATR : last.close;
        const sl = entry - d * atr * STOP_ATR;
        const tp = entry + d * atr * STOP_ATR * DEFAULT_RR;
        const end = last.time + BOX_BARS * timeframeMs(timeframe);
        const drawing = chart.drawings.add('position', {
            anchors: [
                { time: last.time, price: entry },
                { time: end, price: sl },
                { time: end, price: tp },
            ],
        });
        if (!drawing) return;
        // The replayed bars end at the plot's right edge: make room so every handle is in reach.
        const view = chart.getVisibleRange();
        const right = end + 3 * timeframeMs(timeframe);
        if (view && view.to < right) chart.setVisibleRange({ from: view.from + (right - view.to), to: right });
        this.draft = { drawingId: drawing.id, entryTime: last.time };
        this.problem = null;
        this.show('order');
        this.changed();
    }

    /** Choose between filling at the replay's close and waiting for a price. */
    setOrderType(type: 'market' | 'limit'): void {
        if (type === this.type) return;
        this.type = type;
        // A market order enters at the close: bring the entry handle back to it.
        if (type === 'market' && this.latest) this.moveEntry(this.latest.close);
        this.problem = null;
        this.changed();
    }

    /** Set the limit price: the entry line on the chart moves to it. */
    setLimitPrice(price: number): void {
        if (!Number.isFinite(price) || price <= 0) return;
        this.moveEntry(price);
        this.problem = null;
        this.changed();
    }

    /** The order form's trailing stop: on or off, and optionally its distance in percent of price. */
    setTrail(on: boolean, pct?: number): void {
        this.trailing.on = on;
        if (pct !== undefined && pct > 0 && pct < 100) this.trailing.pct = pct;
        this.changed();
    }

    private moveEntry(price: number): void {
        const chart = this.current;
        const draft = this.draft;
        const d = chart && draft ? chart.drawings.all().find((x) => x.id === draft.drawingId) : null;
        const [entry, ...rest] = d?.anchors ?? [];
        if (!chart || !draft || !entry) return;
        chart.drawings.update(draft.drawingId, { anchors: [{ ...entry, price }, ...rest] });
    }

    /**
     * Place the draft: a market order fills at the replay's close; a limit order waits for its price.
     * True when an order was placed.
     */
    placeDraft(labels: { tags: string; note: string }): boolean {
        const chart = this.current;
        const draft = this.draft;
        const last = this.latest;
        if (!chart || !draft || !last) return false;
        const lv = levelsOf(chart, draft.drawingId);
        if (!lv) return false;
        const limit = this.type === 'limit';
        const pip = this.tick || 10 ** -this.places;
        if (limit && Math.abs(lv.entry - last.close) < pip / 2) {
            this.problem = TEXT.limitAtPrice;
            this.changed();
            return false;
        }
        // A market order fills at the current close, wherever the entry handle was dragged.
        const order = { side: lv.side, entry: limit ? lv.entry : last.close, sl: lv.sl, tp: lv.tp };
        if (!validLevels(order)) {
            this.problem = TEXT.wrongSide;
            this.changed();
            return false;
        }
        const { symbol = '', timeframe = '' } = chart.market;
        const tags = parseTags(labels.tags);
        const note = cleanNote(labels.note);
        const methodId = this.methods.activeId;
        const full = { ...order, symbol, timeframe, openTime: last.time, pip, trailPct: this.trailing.on ? this.trailing.pct : undefined, ...(tags.length ? { tags } : {}), ...(note ? { note } : {}), ...(methodId ? { methodId } : {}) };
        const placed = limit ? this.engine.placePending(full, last.close) : this.engine.place(full);
        if (!placed) return false;
        this.replayOwner = this.methods.activeId; // trading in this replay makes it this method's
        this.recordSession();
        const seen = this.seenBar;
        this.evidence.begin(placed.id, symbol, timeframe, last.time, barsUpTo(chart, symbol, timeframe, last.time, LOOKBACK_BARS).then((b) => contextWindow(this.withSeen(b, seen), last.time)));
        void this.shoot(placed.id, 'open');
        const d = chart.drawings.all().find((x) => x.id === draft.drawingId);
        if (d && d.anchors[0] && Math.abs(d.anchors[0].price - order.entry) > 0) {
            chart.drawings.update(draft.drawingId, { anchors: [{ ...d.anchors[0], price: order.entry }, ...d.anchors.slice(1)] });
        }
        // A pending order is final (cancel to change it); a running trade keeps its stop draggable.
        chart.drawings.lock(draft.drawingId, limit);
        const [entryAnchor, endAnchor] = chart.drawings.all().find((x) => x.id === draft.drawingId)?.anchors ?? [];
        if (entryAnchor && endAnchor) this.drawingOf.set(placed.id, { chart, id: draft.drawingId, entryTime: entryAnchor.time, endTime: endAnchor.time });
        this.draft = null;
        this.problem = null;
        this.show('positions');
        this.changed();
        return true;
    }

    cancelDraft(): void {
        const id = this.draft?.drawingId;
        this.draft = null;
        this.problem = null;
        if (id && this.current) this.current.drawings.remove(id);
        this.changed();
    }

    // ── trades and orders ──────────────────────────────────────

    /** Tighten a running trade's stop; the reason is shown when it is refused. */
    moveStop(id: string, sl: number): StopMove {
        const trade = this.engine.openTrades.find((t) => t.id === id);
        const last = trade ? this.lastBarOf(trade.symbol) : null;
        if (!last) return 'unknown';
        const result = this.engine.moveStop(id, sl, last.close);
        if (result === 'loosens') this.ctx.toast(this.ctx.i18n.t(TEXT.stopLoosens), 'error');
        else if (result === 'past-price') this.ctx.toast(this.ctx.i18n.t(TEXT.stopPastPrice), 'error');
        return result;
    }

    stopToBreakeven(id: string): StopMove {
        const trade = this.engine.openTrades.find((t) => t.id === id);
        return trade ? this.moveStop(id, trade.entry) : 'unknown';
    }

    /** Trail a running trade's stop by `pct` percent of price, or stop trailing with null. */
    setTradeTrail(id: string, pct: number | null): boolean {
        const ok = this.engine.setTrail(id, pct);
        if (!ok && pct !== null) this.ctx.toast(this.ctx.i18n.t(TEXT.trailInvalid), 'error');
        return ok;
    }

    /** Draw each running trade's stop where the trade holds it (a trail, a typed value, or break-even moved it). */
    private syncStopDrawings(): void {
        for (const t of this.engine.openTrades) {
            const ref = this.drawingOf.get(t.id);
            const d = ref?.chart.drawings.all().find((x) => x.id === ref.id);
            const [entry, stop, target] = d?.anchors ?? [];
            if (!ref || !entry || !stop || !target || (stop.price === t.sl && stop.time === ref.endTime)) continue;
            this.syncing = true;
            try {
                ref.chart.drawings.update(ref.id, { anchors: [entry, { time: ref.endTime, price: t.sl }, target] });
            } finally {
                this.syncing = false;
            }
        }
    }

    /**
     * The user edited a running trade's drawing: only the stop is theirs to move, and only by the stop
     * rule. Moving the entry or the target, or the whole box, is not a stop edit: every anchor goes
     * back, times included, and the stop stays where the trade holds it.
     */
    private reconcileDrawing(chart: Vela, drawingId: string): void {
        if (this.syncing) return;
        const found = [...this.drawingOf].find(([, r]) => r.chart === chart && r.id === drawingId);
        const trade = this.engine.openTrades.find((t) => t.id === found?.[0]);
        const ref = found?.[1];
        const d = chart.drawings.all().find((x) => x.id === drawingId);
        const [entry, stop, target] = d?.anchors ?? [];
        if (!trade || !ref || !entry || !stop || !target) return;
        const boxMoved = entry.price !== trade.entry || entry.time !== ref.entryTime || target.price !== trade.tp || target.time !== ref.endTime;
        this.syncing = true;
        try {
            if (!boxMoved && stop.price !== trade.sl) this.moveStop(trade.id, stop.price);
            const sl = (this.engine.openTrades.find((t) => t.id === trade.id) ?? trade).sl;
            if (boxMoved || stop.price !== sl || stop.time !== ref.endTime) {
                chart.drawings.update(drawingId, {
                    anchors: [
                        { time: ref.entryTime, price: trade.entry },
                        { time: ref.endTime, price: sl },
                        { time: ref.endTime, price: trade.tp },
                    ],
                });
            }
        } finally {
            this.syncing = false;
        }
    }

    cancelPendingOrder(id: string): void {
        if (!this.engine.cancelPending(id, this.latest?.time ?? 0)) return;
        this.dropDrawing(this.drawingOf.get(id));
        this.drawingOf.delete(id);
        this.noPlanShot.add(id);
        void this.evidence.removeShot(id, 'open');
        void this.evidence.finish(id);
    }

    closeTrade(id: string): void {
        const open = this.engine.openTrades.find((t) => t.id === id);
        const last = open ? this.lastBarOf(open.symbol) : null;
        if (!last) return;
        const trade = this.engine.close(id, last.close, last.time);
        if (trade) {
            const ref = this.drawingOf.get(id);
            this.drawingOf.delete(id);
            void this.finishTrade(trade, ref);
        }
    }

    /** Delete every closed trade and every order that never filled. */
    clearHistory(): void {
        // The copy of what an earlier release saved goes with the records it copies.
        delete extrasOf(this.ctx).original;
        this.engine.clearHistory();
        this.ctx.stateChanged();
    }

    // ── methods ────────────────────────────────────────────────

    /** Make `methodId` the method new orders join (`null` for none). */
    chooseMethod(methodId: string | null): void {
        this.methods.setActive(methodId);
    }

    /** Put a trade or order under another method (`null` for none). */
    moveToMethod(id: string, methodId: string | null): void {
        this.engine.setMethod(id, methodId);
    }

    /**
     * A card's Continue: the method becomes active and the order form opens. When the method has a saved session,
     * the chart goes back to its symbol and timeframe and the bar replay starts again at its last bar. A symbol no
     * source serves today, or a replay that will not start, is reported; the method stays active either way. A newer
     * Continue, or closing the panel, cancels one still waiting for its market.
     */
    async continueMethod(methodId: string | null): Promise<void> {
        const seq = ++this.continueSeq;
        this.cancelWait?.();
        const current = (): boolean => seq === this.continueSeq;
        const tr = this.ctx.i18n;
        this.methods.setActive(methodId);
        this.show('order');
        this.changed();
        const session = methodId ? this.methods.methods.find((m) => m.id === methodId)?.session : undefined;
        const chart = this.current;
        const replay = replayOf(this.ctx);
        if (!session || !chart || !replay) return;
        const shown = session.symbol.replace(/^[^:]*:/, '');
        // Checked before anything stops: a symbol that cannot be opened must not cost the running replay its trades.
        if (chart.data.resolve(session.symbol) === null) {
            this.ctx.toast(tr.t(METHOD_TEXT.cannotOpen, { symbol: shown }), 'error');
            return;
        }
        const shows = (): boolean => chart.market.symbol === session.symbol && chart.market.timeframe === session.timeframe;
        // Already replaying this method where it stands: continuing means carrying on, open trades and all.
        if (replay.state.active && shows() && this.replayOwner === methodId) return;
        // A replay survives a market switch, so the old one is ended first: the new one starts on the method's bars.
        if (replay.state.active) replay.stop();
        if (!shows()) {
            const loaded = new Promise<boolean>((resolve) => {
                let off = (): void => {};
                const finish = (ok: boolean): void => {
                    clearTimeout(timer);
                    off();
                    if (this.cancelWait === cancel) this.cancelWait = null;
                    resolve(ok);
                };
                const cancel = (): void => finish(false);
                const timer = setTimeout(cancel, MARKET_WAIT_MS);
                off = chart.on('load:end', () => {
                    if (shows()) finish(true);
                });
                this.cancelWait = cancel;
            });
            if (chart.market.symbol !== session.symbol) this.ctx.setSymbol(session.symbol);
            if (chart.market.timeframe !== session.timeframe) this.ctx.setTimeframe(session.timeframe);
            const ok = await loaded;
            if (!current()) return; // a newer Continue, or the panel closed
            if (!ok) {
                this.ctx.toast(tr.t(METHOD_TEXT.cannotOpen, { symbol: shown }), 'error');
                return;
            }
        }
        // The replay API does not reject when it cannot honour a start: it simply does not start. Read its state.
        let started = false;
        try {
            await replay.start({ from: session.cursorTime });
            started = replay.state.active && replay.state.cursorTime != null;
        } catch {
            started = false;
        }
        if (!current()) return;
        if (!started) this.ctx.toast(tr.t(METHOD_TEXT.cannotResume, { date: tr.format.timeStamp(session.cursorTime) }), 'error');
    }

    /** Remember where the active method's replay stands (its symbol, timeframe and bar), so Continue can return there. */
    private recordSession(): void {
        const id = this.methods.activeId;
        const chart = this.current;
        const replay = replayOf(this.ctx);
        const cursorTime = replay?.state.cursorTime;
        // Only into the method this replay belongs to: switching methods mid-replay must not move one method's
        // position into another's session.
        if (!id || id !== this.replayOwner || !chart || !replay?.state.active || cursorTime == null) return;
        const { symbol = '', timeframe = '' } = chart.market;
        if (symbol && timeframe) this.methods.recordSession(id, { symbol, timeframe, cursorTime });
    }

    // ── files ──────────────────────────────────────────────────

    private download(filename: string, text: string, mime: string): void {
        if (this.opts.download) this.opts.download(filename, text, mime);
        else downloadText(this.ctx.host.ownerDocument, filename, text, mime);
    }

    /** Everything in the history, the order log, and the pip sizes as one file that imports back unchanged. */
    async exportBackup(): Promise<void> {
        const { history, orderLog } = this.engine;
        const data = await this.evidence.read([...history, ...orderLog].map((x) => x.id));
        const backup = buildBackup({ trades: history, orders: orderLog, pipSizes: this.pips.toJSON(), windows: data.windows, images: data.images, includeImages: this.includeShots, now: Date.now(), methods: this.methods.methods, account: this.methods.accountOf(null) });
        this.download(`vela-trades-${stamp()}.json`, JSON.stringify(backup), 'application/json');
    }

    /** One JSON object per line, for a notebook or a training script. */
    async exportDataset(): Promise<void> {
        const { history, orderLog } = this.engine;
        const data = await this.evidence.read([...history, ...orderLog].map((x) => x.id));
        this.download(`vela-dataset-${stamp()}.jsonl`, buildDataset({ trades: history, orders: orderLog, windows: data.windows }), 'application/x-ndjson');
    }

    /** Merge a backup file into the history. A file that cannot be used changes nothing. */
    async importText(text: string): Promise<void> {
        const tr = this.ctx.i18n;
        const parsed = parseBackup(text);
        if (!parsed.ok) {
            this.ctx.toast(tr.t(parsed.reason === 'json' ? TEXT.importJson : parsed.reason === 'format' ? TEXT.importFormat : TEXT.importVersion), 'error');
            return;
        }
        const { backup } = parsed;
        this.methods.importMethods(backup.methods ?? []); // before the trades, so their methods exist when they land
        if (backup.account && !Object.keys(this.methods.accountOf(null)).length) this.methods.restoreDefaultAccount(backup.account);
        const held = (): Set<string> => new Set([...this.engine.history, ...this.engine.orderLog].map((x) => x.id));
        const before = held();
        const counts = this.engine.importRecords({ trades: backup.trades, orders: backup.orders });
        const after = held();
        const added = [...after].filter((id) => !before.has(id));
        const only = <T,>(map: Record<string, T>): Record<string, T> => Object.fromEntries(added.filter((id) => Object.prototype.hasOwnProperty.call(map, id)).map((id) => [id, map[id]!]));
        await this.evidence.write({ windows: only(backup.windows), images: only(backup.images) });
        for (const id of added) this.shotsChanged(id);
        for (const [symbol, pip] of Object.entries(backup.pipSizes)) if (this.pips.get(symbol) === undefined) this.pips.set(symbol, pip);
        this.ctx.toast(tr.t(TEXT.importDone, { added: counts.addedTrades + counts.addedOrders, present: counts.present, invalid: parsed.invalid }), 'info');
        if (parsed.droppedMedia) this.ctx.toast(tr.t(TEXT.importMedia, { count: parsed.droppedMedia }), 'info');
        this.changed();
    }

    destroy(): void {
        this.continueSeq += 1; // a Continue still waiting for its market stops here
        this.cancelWait?.();
        for (const off of this.chartOffs.splice(0)) off();
        for (const off of this.offs.splice(0)) off();
        this.changeListeners.clear();
        this.showListeners.clear();
        this.shotListeners.clear();
    }
}
