import { msg } from '../../i18n/message';
import type { InputSchema, InputValue } from '../../model/inputs';
import type { OHLCV } from '../../model/ohlcv';
import type { Unsubscribe } from '../../util/types';
import { timeframeToMs } from '../../../data/timeframe';
import type { NativeIndicator, NativeIndicatorContext, NativeIndicatorDescriptor } from '../NativeIndicator';
import { registerNativeIndicator } from '../NativeIndicator';
import { localizeInput, type InputLabels } from '../localize';
import { bool, num } from '../classics/define';
import { CLASSIC_INPUT_LABELS } from '../classics/labels';
import { STYLE, boolInput, colorInput, floatInput, intInput, optionInput } from '../classics/shared';
import type { ClassicInput } from '../classics/define';
import { LiquidityPOIEngine, createHtfBias, DEFAULT_CONFIG, type Bias, type EngineEvent, type EngineSnapshot } from './engine';
import { DEFAULT_COLORS, DEFAULT_MAX_DISTANCE_ATR, LEVEL_RANKS, LPOI_TYPE, alertsFor, drawSnapshot, engineConfig, toCandle } from './render';

/**
 * Liquidity POI Score: liquidity (equal highs/lows, swings, previous day and week highs/lows),
 * its sweeps, and the order blocks a displacement leaves behind, each scored 0–100 for
 * confluence. The engine is incremental and sees closed bars only: the chart's last bar is
 * still forming, so it goes in once the next bar opens. A tick never re-runs the history.
 */

const STRUCTURE = 'Structure';
const LIQUIDITY = 'Liquidity';
const POI_GROUP = 'POI';
const CONTEXT = 'Context';

/** Higher-timeframe bars fetched before the chart's first bar, so the higher-timeframe trend is warm by then. */
const HTF_WARMUP_BARS = 60;

/** Inputs that change what the engine computes: changing one starts it over. The rest only restyle. */
const LOGIC_KEYS = [
    'swingLen', 'internalLen', 'atrLen', 'eqTolAtr', 'minSweepPenAtr', 'sweepRetestBars', 'usePeriodLevels',
    'dispRangeAtr', 'dispBodyRatio', 'bosWindowBars', 'minFvgAtr', 'maxZoneAge', 'scoreThreshold', 'obUseBody',
    'useHtf', 'htfTimeframe', 'useKillzones',
] as const;

const LABELS: InputLabels = {
    groups: {
        ...CLASSIC_INPUT_LABELS.groups,
        Liquidity: msg('indicator.group.liquidity', 'Liquidity'),
        POI: msg('indicator.group.poi', 'POI'),
        Context: msg('indicator.group.context', 'Context'),
    },
    options: {
        Minor: msg('indicator.option.minor', 'Minor'),
        Period: msg('indicator.option.period', 'Period'),
        Major: msg('indicator.option.major', 'Major'),
    },
};

const grouped = (group: string, input: ClassicInput): ClassicInput => ({ ...input, group });
const d = DEFAULT_CONFIG;

const INPUTS: ClassicInput[] = [
    grouped(STRUCTURE, intInput('swingLen', msg('indicator.lpoi.swingLen', 'Swing Length'), d.swingLen, 5, 500, msg('indicator.lpoi.swingLen.tooltip', 'Bars on each side a major swing high or low must stand out from. Major swings set the swing structure and the dealing range.'))),
    grouped(STRUCTURE, intInput('internalLen', msg('indicator.lpoi.internalLen', 'Internal Length'), d.internalLen, 2, 50, msg('indicator.lpoi.internalLen.tooltip', 'Bars on each side a short-term swing high or low must stand out from.'))),
    grouped(STRUCTURE, intInput('atrLen', msg('indicator.lpoi.atrLen', 'ATR Length'), d.atrLen, 1, 500, msg('indicator.lpoi.atrLen.tooltip', 'The ATR that sizes every tolerance and minimum given in ATRs.'))),
    grouped(LIQUIDITY, floatInput('eqTolAtr', msg('indicator.lpoi.eqTolAtr', 'Equal Highs/Lows Tolerance (× ATR)'), d.eqTolAtr, 0, 5, 0.05, msg('indicator.lpoi.eqTolAtr.tooltip', 'Swings this close, in ATRs, pool into one equal-highs or equal-lows level.'))),
    grouped(LIQUIDITY, floatInput('minSweepPenAtr', msg('indicator.lpoi.minSweepPenAtr', 'Minimum Sweep Wick (× ATR)'), d.minSweepPenAtr, 0, 5, 0.05, msg('indicator.lpoi.minSweepPenAtr.tooltip', 'How far a wick must reach past a level, in ATRs, to count as a sweep.'))),
    grouped(LIQUIDITY, intInput('sweepRetestBars', msg('indicator.lpoi.sweepRetestBars', 'Sweep Retest Bars'), d.sweepRetestBars, 1, 50, msg('indicator.lpoi.sweepRetestBars.tooltip', 'Bars a close past a level has to come back. Back in time, it was a sweep; otherwise the level broke.'))),
    boolInput('usePeriodLevels', msg('indicator.lpoi.usePeriodLevels', 'Previous Day & Week Highs/Lows'), d.usePeriodLevels, LIQUIDITY, msg('indicator.lpoi.usePeriodLevels.tooltip', "Add the previous day's and week's highs and lows (UTC) as liquidity.")),
    boolInput('showLevels', msg('indicator.lpoi.showLevels', 'Show Liquidity Lines'), true, LIQUIDITY, msg('indicator.lpoi.showLevels.tooltip', 'Draw the liquidity levels: buy-side above highs, sell-side below lows. Solid while untaken, dashed once swept, dotted gray once broken.')),
    grouped(LIQUIDITY, optionInput('minLevelRank', msg('indicator.lpoi.minLevelRank', 'Minimum Level Rank'), 'Minor', LEVEL_RANKS, msg('indicator.lpoi.minLevelRank.tooltip', 'The lowest rank of level drawn: minor (internal swings), period (previous day) or major (swings, equal highs/lows, previous week).'))),
    boolInput('showSweeps', msg('indicator.lpoi.showSweeps', 'Sweep Markers'), false, LIQUIDITY, msg('indicator.lpoi.showSweeps.tooltip', 'Mark each sweep at the wick that took the level.')),
    grouped(POI_GROUP, floatInput('dispRangeAtr', msg('indicator.lpoi.dispRangeAtr', 'Displacement Range (× ATR)'), d.dispRangeAtr, 0.5, 10, 0.1, msg('indicator.lpoi.dispRangeAtr.tooltip', "A displacement candle's range, in ATRs, at least."))),
    grouped(POI_GROUP, floatInput('dispBodyRatio', msg('indicator.lpoi.dispBodyRatio', 'Displacement Body Ratio'), d.dispBodyRatio, 0.1, 1, 0.05, msg('indicator.lpoi.dispBodyRatio.tooltip', "A displacement candle's body as a share of its range, at least."))),
    grouped(POI_GROUP, intInput('bosWindowBars', msg('indicator.lpoi.bosWindowBars', 'Leg Window (Bars)'), d.bosWindowBars, 3, 100, msg('indicator.lpoi.bosWindowBars.tooltip', 'Bars back from a structure break to look for the start of the leg and its order block.'))),
    grouped(POI_GROUP, floatInput('minFvgAtr', msg('indicator.lpoi.minFvgAtr', 'Minimum FVG (× ATR)'), d.minFvgAtr, 0, 5, 0.05, msg('indicator.lpoi.minFvgAtr.tooltip', 'Skip fair value gaps narrower than this many ATRs.'))),
    grouped(POI_GROUP, intInput('maxZoneAge', msg('indicator.lpoi.maxZoneAge', 'POI Max Age (Bars)'), d.maxZoneAge, 20, 5000, msg('indicator.lpoi.maxZoneAge.tooltip', 'Bars after which a POI price never came back to expires.'))),
    grouped(POI_GROUP, intInput('scoreThreshold', msg('indicator.lpoi.scoreThreshold', 'Score Threshold'), d.scoreThreshold, 0, 100, msg('indicator.lpoi.scoreThreshold.tooltip', 'POIs scoring below this stay hidden. Tier A starts at 80, tier B at the threshold.'))),
    boolInput('obUseBody', msg('indicator.lpoi.obUseBody', 'Order Block = Body Only'), d.obUseBody, POI_GROUP, msg('indicator.lpoi.obUseBody.tooltip', "Draw the zone over the order-block candle's body instead of its full range.")),
    boolInput('useHtf', msg('indicator.lpoi.useHtf', 'Higher-Timeframe Bias'), true, CONTEXT, msg('indicator.lpoi.useHtf.tooltip', 'Score POIs that agree with the higher-timeframe swing trend. Without it, the chart-timeframe swing trend scores at half weight.')),
    { key: 'htfTimeframe', title: msg('indicator.lpoi.htfTimeframe', 'Higher Timeframe'), type: 'timeframe', defval: '240', group: CONTEXT, tooltip: msg('indicator.lpoi.htfTimeframe.tooltip', "Must be above the chart's timeframe; otherwise the bias is left out.") },
    boolInput('useKillzones', msg('indicator.lpoi.useKillzones', 'Weight Killzones'), true, CONTEXT, msg('indicator.lpoi.useKillzones.tooltip', 'Score a displacement inside the London (07–10 UTC) or New York (12–15 UTC) killzone.')),
    boolInput('alerts', msg('indicator.lpoi.alerts', 'Alerts'), true, CONTEXT, msg('indicator.lpoi.alerts.tooltip', 'Alert when a tier A POI forms, when price first taps a POI at or above the threshold, and when major liquidity is swept. Live data only.')),
    colorInput(DEFAULT_COLORS.bull, msg('indicator.lpoi.bullColor', 'Bullish'), 'bullColor', msg('indicator.lpoi.bullColor.tooltip', 'Color of bullish POIs.')),
    colorInput(DEFAULT_COLORS.bear, msg('indicator.lpoi.bearColor', 'Bearish'), 'bearColor', msg('indicator.lpoi.bearColor.tooltip', 'Color of bearish POIs.')),
    colorInput(DEFAULT_COLORS.bsl, msg('indicator.lpoi.bslColor', 'Buy-Side Liquidity'), 'bslColor', msg('indicator.lpoi.bslColor.tooltip', 'Color of the liquidity resting above highs.')),
    colorInput(DEFAULT_COLORS.ssl, msg('indicator.lpoi.sslColor', 'Sell-Side Liquidity'), 'sslColor', msg('indicator.lpoi.sslColor.tooltip', 'Color of the liquidity resting below lows.')),
    boolInput('showMitigated', msg('indicator.lpoi.showMitigated', 'Keep Mitigated POIs'), true, STYLE, msg('indicator.lpoi.showMitigated.tooltip', 'Keep POIs price has traded into past their midpoint, with a dashed border.')),
    boolInput('showEquilibrium', msg('indicator.lpoi.showEquilibrium', 'Equilibrium Line'), false, STYLE, msg('indicator.lpoi.showEquilibrium.tooltip', 'A thin line at the middle of the swing dealing range.')),
    grouped(STYLE, floatInput('maxDistanceAtr', msg('indicator.lpoi.maxDistanceAtr', 'Max Distance from Price (× ATR)'), DEFAULT_MAX_DISTANCE_ATR, 0, 1000, 1, msg('indicator.lpoi.maxDistanceAtr.tooltip', 'Draw untaken liquidity and POIs only within this many ATRs of the last close, so far-away ones do not squeeze the chart. 0 draws them all.'))),
];

/** Whether two bars are the same bar with the same prices (a price style re-derives them all). */
const sameBar = (a: OHLCV | undefined, b: OHLCV | null): boolean =>
    !!a && !!b && a.time === b.time && a.open === b.open && a.high === b.high && a.low === b.low && a.close === b.close;

/** Merge a live higher-timeframe bar into its ascending cache (replace the same open time, append a newer one). */
function mergeLiveBar(bars: OHLCV[], incoming: OHLCV): void {
    const last = bars[bars.length - 1];
    if (last && last.time === incoming.time) bars[bars.length - 1] = incoming;
    else if (!last || incoming.time > last.time) bars.push(incoming);
}

class LiquidityPoiIndicator implements NativeIndicator {
    /** Null until start() — a pre-start setInputs only records. */
    private ctx: NativeIndicatorContext | null = null;
    private inputs: Record<string, InputValue> = {};
    private suspended = false;
    private engine: LiquidityPOIEngine | null = null;
    private snapshot: EngineSnapshot | null = null;
    /** How many of the chart's bars the engine has seen, and copies of the first and last of them. */
    private fed = 0;
    private firstFed: OHLCV | null = null;
    private lastFed: OHLCV | null = null;
    /** Bumped by every teardown: a higher-timeframe fetch from before it lands nowhere. */
    private generation = 0;
    private htf: { timeframe: string; ms: number; bars: OHLCV[]; dirty: boolean; bias: (time: number) => Bias } | null = null;
    private htfLoading = false;
    private htfUnsub: Unsubscribe | null = null;

    start(ctx: NativeIndicatorContext, inputs: Record<string, InputValue>): void {
        this.ctx = ctx;
        this.inputs = inputs;
        this.suspended = false;
        this.begin(true);
    }

    onBars(): void {
        if (!this.ctx || this.suspended || this.htfLoading) return;
        this.sync(false);
    }

    onViewport(): void {}

    setInputs(inputs: Record<string, InputValue>): void {
        const prev = this.inputs;
        this.inputs = inputs;
        if (!this.ctx || this.suspended) return;
        if (LOGIC_KEYS.some((k) => prev[k] !== inputs[k])) this.begin(false);
        else if (!this.htfLoading) this.sync(true);
    }

    suspend(): void {
        this.suspended = true;
        this.teardown();
    }

    resume(): void {
        this.suspended = false;
        if (this.ctx) this.begin(false);
    }

    stop(): void {
        this.suspended = true;
        this.teardown();
        this.ctx = null;
    }

    private teardown(): void {
        this.generation++;
        this.htfUnsub?.();
        this.htfUnsub = null;
        this.htf = null;
        this.htfLoading = false;
        this.engine = null;
        this.snapshot = null;
        this.fed = 0;
        this.firstFed = null;
        this.lastFed = null;
    }

    /** The higher timeframe to load, or null when the bias is off or the timeframe is not above the chart's. */
    private htfTimeframe(ctx: NativeIndicatorContext): string | null {
        if (!bool(this.inputs, 'useHtf', true)) return null;
        const raw = this.inputs.htfTimeframe;
        const tf = typeof raw === 'string' ? raw.trim() : '240';
        if (tf === '' || timeframeToMs(tf) <= timeframeToMs(ctx.timeframe)) return null;
        return tf;
    }

    /** Start the engine over: load the higher timeframe first when it is wanted. */
    private begin(fresh: boolean): void {
        const ctx = this.ctx!;
        this.teardown();
        const tf = this.htfTimeframe(ctx);
        const bars = ctx.bars();
        if (!tf || !ctx.fetchSeries || bars.length === 0) {
            this.sync(true);
            ctx.setStatus('idle');
            return;
        }
        // A new market's first output: mount the legend row now, with nothing of the last market on it.
        if (fresh) ctx.emit({});
        const generation = this.generation;
        const ms = timeframeToMs(tf);
        const from = bars[0]!.time - HTF_WARMUP_BARS * ms;
        const to = bars[bars.length - 1]!.time + ms;
        this.htfLoading = true;
        ctx.setStatus('loading');
        let request: Promise<OHLCV[]>;
        try {
            request = ctx.fetchSeries(ctx.symbol, tf, { from, to, limit: Math.ceil((to - from) / ms) + 1 });
        } catch {
            request = Promise.resolve([]);
        }
        void request
            .catch((): OHLCV[] => [])
            .then((htfBars) => {
                if (generation !== this.generation || !this.ctx || this.suspended) return;
                this.htfLoading = false;
                if (htfBars.length > 0) {
                    this.htf = { timeframe: tf, ms, bars: [...htfBars], dirty: true, bias: () => 0 };
                    if (this.ctx.live && this.ctx.subscribeSeries) {
                        this.htfUnsub = this.ctx.subscribeSeries(this.ctx.symbol, tf, (bar) => {
                            if (!this.htf) return;
                            mergeLiveBar(this.htf.bars, bar);
                            this.htf.dirty = true;
                        });
                    }
                }
                this.sync(true);
                this.ctx.setStatus('idle');
            });
    }

    /**
     * Bring the engine up to the chart's closed bars and redraw. Closed bars appended since the
     * last call go in one by one; anything else (history landing in front, re-derived bars, a
     * shorter history) starts the engine over. A tick on the forming bar changes nothing.
     */
    private sync(redraw: boolean): void {
        const ctx = this.ctx;
        if (!ctx) return;
        const bars = ctx.bars();
        const closed = Math.max(0, bars.length - 1);
        const restart =
            !this.engine || closed < this.fed || (this.fed > 0 && (!sameBar(bars[0], this.firstFed) || !sameBar(bars[this.fed - 1], this.lastFed)));
        if (this.htf?.dirty) {
            this.htf.bias = createHtfBias(this.htf.bars.map(toCandle), this.htf.ms, timeframeToMs(ctx.timeframe));
            this.htf.dirty = false;
        }
        if (restart) {
            const htf = this.htf;
            this.engine = new LiquidityPOIEngine(engineConfig(this.inputs, htf ? (time) => htf.bias(time) : undefined));
            this.fed = 0;
        }
        const engine = this.engine!;
        if (!restart && closed === this.fed && !redraw) return;
        // Only bars that close while the chart streams are news; a history run announces nothing.
        const announce = ctx.live && !restart && bool(this.inputs, 'alerts', true);
        const events: EngineEvent[] = [];
        for (let i = this.fed; i < closed; i++) {
            const ev = engine.update(toCandle(bars[i]!));
            if (announce) events.push(...ev);
        }
        this.fed = closed;
        this.firstFed = closed > 0 ? { ...bars[0]! } : null;
        this.lastFed = closed > 0 ? { ...bars[closed - 1]! } : null;
        this.snapshot = engine.snapshot();
        ctx.emit(drawSnapshot(this.snapshot, bars, this.inputs));
        if (events.length > 0 && ctx.alert) {
            for (const a of alertsFor(events, this.snapshot, bars, num(this.inputs, 'scoreThreshold', DEFAULT_CONFIG.scoreThreshold))) ctx.alert(a);
        }
    }
}

let schema: InputSchema[] | null = null;

/** Descriptor for the built-in Liquidity POI Score. Beta: its score weights are not calibrated yet. */
export const lpoiDescriptor: NativeIndicatorDescriptor = {
    type: LPOI_TYPE,
    title: msg('indicator.lpoi.title', 'Liquidity POI Score'),
    shortTitle: msg('indicator.lpoi.shortTitle', 'LPOI'),
    paneHint: 'price',
    overlay: true,
    beta: true,
    // Swings, ATR and every level depend on the bars before them: compute once over the whole history.
    waitsForHistory: true,
    inputsSchema: (): InputSchema[] => (schema ??= INPUTS.map((i) => localizeInput(i, LABELS))),
    defaultInputs: (): Record<string, InputValue> => Object.fromEntries(INPUTS.map((i) => [i.key, i.defval])),
    create: () => new LiquidityPoiIndicator(),
};

/** Register the built-in Liquidity POI Score native indicator (idempotent). Called by the composition root. */
export function registerLiquidityPoi(): void {
    registerNativeIndicator(lpoiDescriptor);
}
