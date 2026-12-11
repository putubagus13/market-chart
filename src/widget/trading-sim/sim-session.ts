// What the user is doing in the trade simulator, with no view attached: the order being written,
// the replay it all runs on, the lines on the chart, and every action. Views read it, call it, and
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
import { resultR, type SimTrade, type SimulationEngine, type StopMove, type TradeSide } from './sim-engine';
import { accountState as accountFigures, resolveAccount, type Account, type AccountState } from './account';
import { amountIn, cleanPrefs, defaultPrefs, quoteTicket, type TicketPrefs, type TicketQuote, type TicketWarning } from './ticket';
import type { SizeMode } from './money';
import { parseLineId, simOrderLines, type SimDraft, type SimLinesText } from './sim-lines';
import { signedR } from './sim-stats-model';
import type { PipSizes } from './pip-sizes';
import type { TradeEvidence } from './trade-evidence';
import { afterPaint, captureShot } from './trade-shot';
import { LOOKBACK_BARS, contextWindow, toCandle } from './trade-window';
import { cleanNote, parseTags } from './trade-labels';
import { buildBackup, buildDataset, parseBackup } from './trade-archive';
import { extrasOf } from './sim-storage';
import { downloadText } from './download';
import { TEXT, fmtMoney } from './sim-text';

/** Test seams: how a screenshot is taken and how the session waits for the chart to repaint. */
export interface SessionOptions {
    capture?: () => string | null;
    paint?: () => Promise<void>;
    download?: (filename: string, text: string, mime: string) => void;
}

/** A page of the panel an action asks to see. */
export type SimPage = 'order' | 'positions' | 'pending';

/** Stop distance of a new position, in average true ranges; the target sits at twice that. */
const STOP_ATR = 1;
const DEFAULT_RR = 2;
/** How far a fresh limit order starts from the price, in average true ranges. */
const LIMIT_OFFSET_ATR = 0.5;
/** Bars of history behind the cursor for the average true range. */
const ATR_BARS = 14;
/** Room kept right of a new order's bar, in bars, for its bands and tags. */
const ROOM_BARS = 28;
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

/** `level` the same distance on the other side of `entry`; a price never reaches zero. */
const mirrored = (entry: number, level: number): number => (2 * entry > level ? 2 * entry - level : entry / 2);

/** What stops an order from being placed, said in a sentence. */
const REFUSALS: Record<Exclude<TicketWarning['kind'], 'liquidation'>, MessageLike> = {
    levels: TEXT.wrongSide,
    amount: TEXT.warnAmount,
    'no-balance': TEXT.warnNoBalance,
    margin: TEXT.warnMargin,
};

const stamp = (): string => new Date().toISOString().slice(0, 10);

export class SimSession {
    private current: Vela | null = null;
    /** Whether the chart shows lines of the simulator: without any, its order lines are the host's. */
    private drew = false;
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
    private draftState: SimDraft | null = null;
    /** Trades that just closed: their lines stay until the closing screenshot is taken. */
    private closing: SimTrade[] = [];
    /** The open trade whose × was clicked once. */
    private armed: string | null = null;
    private latest: OHLCV | null = null;
    /** The newest revealed bar of each market this replay has shown, keyed by `marketKey`. */
    private readonly lastOf = new Map<string, OHLCV>();
    /** Price decimals of each market the replay has priced, from its tick size. */
    private readonly placesOf = new Map<string, number>();
    /** The newest bar the chart delivered, as the user saw it: a bar still forming differs from the provider's finished one. */
    private seenBar: OHLCV | null = null;
    private tick = 0;
    private places = 2;
    private problem: MessageLike | null = null;
    /** Orders that ended before they filled: their plan screenshot must not be saved after the fact. */
    private readonly noPlanShot = new Set<string>();
    private type: 'market' | 'limit' = 'market';
    private readonly trailing = { on: false, pct: 1 };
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
                    void this.seePrice();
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

    /** Price decimals of `symbol`, once its tick size was read. */
    decimalsOf(symbol: string): number | null {
        return this.placesOf.get(this.marketKey(symbol)) ?? null;
    }

    /** One key per market, as the history filter groups them: `binance:BTCUSDT` and `BTCUSDT` are one. */
    private marketKey(symbol: string): string {
        return this.current?.data.canonicalSymbol?.(symbol) ?? symbol;
    }

    /** Price decimals of the market the draft is on. */
    get decimals(): number {
        return this.places;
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

    /** The order being written, or null. */
    get draft(): SimDraft | null {
        return this.draftState;
    }

    /** How orders are sized: what was last used, or 1% of the active account's start balance at 10x. */
    get prefs(): TicketPrefs {
        return extrasOf(this.ctx).ticket ?? defaultPrefs(this.account());
    }

    /** Change the sizing. A value that cannot be used changes nothing. */
    setPrefs(patch: Partial<TicketPrefs>): void {
        const next = cleanPrefs({ ...this.prefs, ...patch });
        if (!next) return;
        extrasOf(this.ctx).ticket = next;
        this.problem = null;
        this.ctx.stateChanged();
        this.changed();
    }

    /** Change what the amount means. With a draft the position stays the size it is: a number never changes meaning. */
    setSizeMode(mode: SizeMode): void {
        const prefs = this.prefs;
        if (mode === prefs.mode) return;
        const draft = this.draftState;
        const quote = this.quote();
        const account = this.account();
        const { balance } = this.accountState();
        const same = draft && quote ? amountIn(mode, quote.notional, { entry: draft.entry, stop: draft.sl, leverage: prefs.leverage, feeRate: account.feeRate, balance }) : null;
        const fresh = mode === 'riskPct' ? 1 : mode === 'margin' ? account.startBalance / 10 : account.startBalance / 100;
        this.setPrefs({ mode, amount: same ?? fresh });
    }

    /** The active method's account (the "No method" one without a method). */
    private account(): Account {
        return resolveAccount(this.methods.accountOf(this.methods.activeId));
    }

    /** The active account's balance, equity and margin. */
    accountState(): AccountState {
        const id = this.methods.activeId;
        // A trade of a deleted method belongs to "No method".
        const mine = (x: { methodId?: string }): boolean => (this.methods.has(x.methodId) ? x.methodId! : null) === id;
        const { history, openTrades, pendingOrders } = this.engine;
        return accountFigures(this.account(), { closed: history.filter(mine), open: openTrades.filter(mine), pending: pendingOrders.filter(mine) }, (symbol) => this.lastBarOf(symbol)?.close);
    }

    /** What the draft would cost and pay; null without a draft. */
    quote(): TicketQuote | null {
        const d = this.draftState;
        if (!d) return null;
        const close = this.lastBarOf(d.symbol)?.close;
        const entry = d.type === 'market' && close !== undefined ? close : d.entry;
        return quoteTicket({ side: d.side, entry, sl: d.sl, tp: d.tp }, this.prefs, this.account(), this.accountState());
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

    /** Ask for the order ticket to be in front. */
    showTicket(): void {
        this.show('order');
    }

    /** The saved screenshots of a trade are not what a view may have read before. */
    onShotsChanged(cb: (id: string) => void): () => void {
        this.shotListeners.add(cb);
        return () => void this.shotListeners.delete(cb);
    }

    private changed(): void {
        this.drawLines();
        for (const cb of this.changeListeners) cb();
    }

    private show(page: SimPage): void {
        for (const cb of this.showListeners) cb(page);
    }

    private shotsChanged(id: string): void {
        for (const cb of this.shotListeners) cb(id);
    }

    // ── the chart and the replay ───────────────────────────────

    /** Follow the active chart: its bars close trades, its order lines show and move the orders. */
    bindChart(chart: Vela): void {
        if (chart === this.current) return;
        for (const off of this.chartOffs.splice(0)) off();
        this.clearLines();
        this.current = chart;
        this.armed = null;
        this.chartOffs.push(
            chart.on('bar', (bar) => this.onBar(bar)),
            chart.on('orderLine:drag', (e) => this.onLineMove(e.id, e.price, false)),
            chart.on('orderLine:drop', (e) => this.onLineMove(e.id, e.price, true)),
            chart.on('orderLine:close', (e) => this.onLineClose(e.id)),
            chart.on('market:changed', () => this.onMarketChanged()),
            chart.on('locale:changed', () => this.changed()),
        );
        this.dropForeignDraft();
        this.changed();
        void this.seePrice();
    }

    private onMarketChanged(): void {
        this.armed = null;
        this.dropForeignDraft();
        this.changed();
        void this.seePrice();
    }

    /** Read the price at the replay's cursor for a market no bar has stepped for: a replay at rest announces none. */
    private async seePrice(): Promise<void> {
        const chart = this.current;
        const cursor = replayOf(this.ctx)?.state.cursorTime;
        if (!chart || cursor == null || !this.replayActive) return;
        const { symbol = '', timeframe = '' } = chart.market;
        const key = this.marketKey(symbol);
        if (this.lastOf.has(key)) return;
        const [bars, info] = await Promise.all([barsUpTo(chart, symbol, timeframe, cursor, 1).catch(() => [] as OHLCV[]), chart.data.symbolInfo(symbol).catch(() => undefined)]);
        const last = bars[bars.length - 1];
        // A bar that stepped meanwhile is newer, and the chart or the replay may be gone.
        if (!last || this.lastOf.has(key) || chart !== this.current || replayOf(this.ctx)?.state.cursorTime !== cursor) return;
        this.lastOf.set(key, last);
        this.placesOf.set(key, priceDecimals(last.close, typeof info?.mintick === 'number' ? info.mintick : undefined));
        this.changed();
    }

    /** A draft is written against one market's price: it does not follow the chart to another. */
    private dropForeignDraft(): void {
        const d = this.draftState;
        if (!d || !this.current || this.marketKey(this.current.market.symbol ?? '') === this.marketKey(d.symbol)) return;
        this.draftState = null;
        this.problem = null;
    }

    private onBar(bar: OHLCV): void {
        const chart = this.current;
        if (!chart || !this.replayActive) return;
        this.latest = bar;
        this.seenBar = bar;
        const { symbol = '', timeframe = '' } = chart.market;
        this.lastOf.set(this.marketKey(symbol), bar);
        // A market order enters at the close: its draft follows it.
        const draft = this.draftState;
        if (draft?.type === 'market' && this.marketKey(draft.symbol) === this.marketKey(symbol)) this.draftState = { ...draft, entry: bar.close, time: bar.time };
        // The candle joins the windows first, so the bar that closes a trade is in its window.
        this.evidence.append(symbol, timeframe, toCandle(bar));
        const done = this.engine.onBar(symbol, timeframe, bar);
        for (const trade of done) {
            void this.finishTrade(trade);
            const outcome = this.ctx.i18n.t(trade.liquidated ? TEXT.liquidated : trade.outcome === 'tp' ? TEXT.outcomeTp : TEXT.outcomeSl);
            const r = this.ctx.i18n.format.price(resultR(trade), { decimals: 2 });
            this.ctx.toast(this.ctx.i18n.t(TEXT.closedToast, { symbol: trade.symbol, outcome, r }), trade.outcome === 'tp' ? 'success' : 'error');
        }
        if (this.draftState || (!done.length && this.engine.openTrades.length)) this.changed();
    }

    // ── the lines on the chart ─────────────────────────────────

    /** Set the chart's order lines to what the simulator holds now. */
    private drawLines(): void {
        const chart = this.current;
        if (!chart) return;
        const quote = this.quote();
        const sized = quote && quote.notional > 0 && !quote.warnings.some((w) => w.kind === 'levels');
        const next = simOrderLines({
            symbol: chart.market.symbol ?? '',
            sameMarket: (a, b) => this.marketKey(a) === this.marketKey(b),
            draft: this.draftState,
            draftLeverage: this.prefs.leverage,
            draftMoney: sized ? { notional: quote.notional, leverage: this.prefs.leverage, feeRate: this.account().feeRate } : null,
            pending: this.engine.pendingOrders,
            open: this.engine.openTrades,
            closing: this.closing,
            armed: this.armed,
            priceOf: (symbol) => this.lastBarOf(symbol)?.close,
            text: this.linesText(),
            money: (value, sign) => fmtMoney(this.ctx, value, sign),
            ratio: (r) => signedR(this.ctx.i18n.format, r),
        });
        if (!next.lines.length && !next.zones.length) return this.clearLines();
        this.drew = true;
        chart.orderLines.set(next);
    }

    /** Take the simulator's lines off the chart, if it has any there. */
    private clearLines(): void {
        if (!this.drew) return;
        this.drew = false;
        this.current?.orderLines.clear();
    }

    private linesText(): SimLinesText {
        const t = (message: MessageLike): string => this.ctx.i18n.t(message);
        return {
            buy: t(TEXT.buy),
            sell: t(TEXT.sell),
            long: t(TEXT.long),
            short: t(TEXT.short),
            buyLimit: t(TEXT.buyLimit),
            buyStop: t(TEXT.buyStop),
            sellLimit: t(TEXT.sellLimit),
            sellStop: t(TEXT.sellStop),
            takeProfit: t(TEXT.outcomeTp),
            stopLoss: t(TEXT.outcomeSl),
            liquidation: t(TEXT.liquidation),
            closeAgain: t(TEXT.closeAgain),
            times: (leverage) => this.ctx.i18n.t(TEXT.times, { leverage: String(leverage) }),
        };
    }

    /** A dragged line: the draft follows it as it moves; a running trade takes its stop when it is let go. */
    private onLineMove(id: string, price: number, dropped: boolean): void {
        const line = parseLineId(id);
        if (!line || line.part === 'liq') return;
        this.armed = null;
        if (line.owner === 'draft') this.setDraft(line.part === 'entry' ? { entry: price } : line.part === 'tp' ? { tp: price } : { sl: price });
        else if (dropped && line.owner === 'open' && line.part === 'sl') {
            this.moveStop(line.orderId!, price);
            this.changed(); // set again either way: a refused move puts the line back
        }
    }

    /** The × of a line: drop the draft or the waiting order at once; a running trade closes on the second click. */
    private onLineClose(id: string): void {
        const line = parseLineId(id);
        if (!line) return;
        if (line.owner === 'draft') this.cancelDraft();
        else if (line.owner === 'pending') this.cancelPendingOrder(line.orderId!);
        else if (line.owner === 'open') {
            if (this.armed === line.orderId) {
                this.armed = null;
                this.closeTrade(line.orderId!);
            } else {
                this.armed = line.orderId;
                this.changed();
            }
        }
    }

    /** A replay that seeks or ends takes its open trades and the draft with it. */
    private onReplayMoved(): void {
        const dropped = this.engine.cancelOpen();
        const waiting = this.engine.cancelAllPending(this.latest?.time ?? 0);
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
        this.armed = null;
        this.latest = null;
        this.lastOf.clear();
        this.seenBar = null;
        this.cancelDraft();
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

    /** A trade ended: stop its window at this bar, and take the closing screenshot while its lines are still drawn. */
    private async finishTrade(trade: SimTrade): Promise<void> {
        const saved = this.evidence.finish(trade.id);
        // A picture of another market would be no record of this trade.
        const onChart = this.marketKey(this.current?.market.symbol ?? '') === this.marketKey(trade.symbol);
        this.closing = [...this.closing, trade];
        this.drawLines();
        try {
            if (onChart) await this.shoot(trade.id, 'close');
            await saved;
        } finally {
            this.closing = this.closing.filter((t) => t !== trade);
            this.shotsChanged(trade.id);
            this.changed();
        }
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
        // The chart may have moved on while the bars loaded.
        if (chart !== this.current || !this.replayActive || this.marketKey(chart.market.symbol ?? '') !== this.marketKey(symbol)) return;
        const mintick = typeof info?.mintick === 'number' && info.mintick > 0 ? info.mintick : undefined;
        this.places = priceDecimals(last.close, mintick);
        this.placesOf.set(this.marketKey(symbol), this.places);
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
        this.draftState = { symbol, side, type: this.type, entry, sl, tp, time: last.time };
        // The replayed bars end at the plot's right edge: make room for the order's bands and tags.
        const view = chart.getVisibleRange();
        const right = last.time + ROOM_BARS * timeframeMs(timeframe);
        if (view && view.to < right) chart.setVisibleRange({ from: view.from + (right - view.to), to: right });
        this.problem = null;
        this.show('order');
        this.changed();
    }

    /** Choose between filling at the replay's close and waiting for a price. */
    setOrderType(type: 'market' | 'limit'): void {
        if (type === this.type) return;
        this.type = type;
        this.problem = null;
        if (this.draftState) this.setDraft({ type });
        else this.changed();
    }

    /** Set the limit price: the entry line on the chart moves to it. */
    setLimitPrice(price: number): void {
        this.setDraft({ entry: price });
    }

    /**
     * Change the draft: from the ticket, or by dragging its lines. A new side keeps the stop and target
     * distances; a price that is not a positive number is ignored; a market entry stays at the close.
     */
    setDraft(patch: Partial<Pick<SimDraft, 'side' | 'type' | 'entry' | 'sl' | 'tp'>>): void {
        const draft = this.draftState;
        if (!draft) return;
        const next = { ...draft };
        if (patch.side && patch.side !== draft.side) {
            next.side = patch.side;
            next.sl = mirrored(draft.entry, draft.sl);
            next.tp = mirrored(draft.entry, draft.tp);
        }
        for (const key of ['entry', 'sl', 'tp'] as const) {
            const value = patch[key];
            if (value !== undefined && Number.isFinite(value) && value > 0) next[key] = value;
        }
        if (patch.type) next.type = this.type = patch.type;
        const close = this.lastBarOf(next.symbol)?.close;
        if (next.type === 'market' && close !== undefined) next.entry = close;
        this.draftState = next;
        this.problem = null;
        this.changed();
    }

    /** The order form's trailing stop: on or off, and optionally its distance in percent of price. */
    setTrail(on: boolean, pct?: number): void {
        this.trailing.on = on;
        if (pct !== undefined && pct > 0 && pct < 100) this.trailing.pct = pct;
        this.changed();
    }

    /**
     * Place the draft: a market order fills at the replay's close; a limit order waits for its price.
     * True when an order was placed.
     */
    placeDraft(labels: { tags: string; note: string }): boolean {
        const chart = this.current;
        const draft = this.draftState;
        if (!chart || !draft) return false;
        const { symbol = '', timeframe = '' } = chart.market;
        const last = this.lastBarOf(draft.symbol);
        if (!last || this.marketKey(symbol) !== this.marketKey(draft.symbol)) return false;
        const limit = draft.type === 'limit';
        const pip = this.tick || 10 ** -this.places;
        if (limit && Math.abs(draft.entry - last.close) < pip / 2) {
            this.problem = TEXT.limitAtPrice;
            this.changed();
            return false;
        }
        const quote = this.quote()!;
        if (!quote.canPlace) {
            const kind = quote.warnings.find((w) => w.kind !== 'liquidation')!.kind as keyof typeof REFUSALS;
            this.problem = REFUSALS[kind];
            this.changed();
            return false;
        }
        // A market order fills at the current close.
        const order = { side: draft.side, entry: limit ? draft.entry : last.close, sl: draft.sl, tp: draft.tp };
        const tags = parseTags(labels.tags);
        const note = cleanNote(labels.note);
        const methodId = this.methods.activeId;
        const size = { notional: quote.notional, leverage: this.prefs.leverage, feeRate: this.account().feeRate };
        const full = { ...order, ...size, symbol, timeframe, openTime: last.time, pip, trailPct: this.trailing.on ? this.trailing.pct : undefined, ...(tags.length ? { tags } : {}), ...(note ? { note } : {}), ...(methodId ? { methodId } : {}) };
        const placed = limit ? this.engine.placePending(full, last.close) : this.engine.place(full);
        if (!placed) return false;
        this.replayOwner = this.methods.activeId; // trading in this replay makes it this method's
        this.recordSession();
        const seen = this.seenBar;
        this.evidence.begin(placed.id, symbol, timeframe, last.time, barsUpTo(chart, symbol, timeframe, last.time, LOOKBACK_BARS).then((b) => contextWindow(this.withSeen(b, seen), last.time)));
        this.draftState = null;
        this.problem = null;
        this.show(limit ? 'pending' : 'positions');
        this.changed(); // the order's lines are set before it is photographed
        void this.shoot(placed.id, 'open');
        return true;
    }

    cancelDraft(): void {
        this.draftState = null;
        this.problem = null;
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

    cancelPendingOrder(id: string): void {
        if (!this.engine.cancelPending(id, this.latest?.time ?? 0)) return;
        this.noPlanShot.add(id);
        void this.evidence.removeShot(id, 'open');
        void this.evidence.finish(id);
    }

    closeTrade(id: string): void {
        const open = this.engine.openTrades.find((t) => t.id === id);
        const last = open ? this.lastBarOf(open.symbol) : null;
        if (!last) return;
        const trade = this.engine.close(id, last.close, last.time);
        if (trade) void this.finishTrade(trade);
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
        this.clearLines();
        for (const off of this.chartOffs.splice(0)) off();
        for (const off of this.offs.splice(0)) off();
        this.changeListeners.clear();
        this.showListeners.clear();
        this.shotListeners.clear();
    }
}
