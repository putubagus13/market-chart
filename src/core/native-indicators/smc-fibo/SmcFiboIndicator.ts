import { msg } from '../../i18n/message';
import type { InputSchema, InputValue } from '../../model/inputs';
import type { OHLCV } from '../../model/ohlcv';
import type { NativeIndicator, NativeIndicatorContext, NativeIndicatorDescriptor } from '../NativeIndicator';
import { registerNativeIndicator } from '../NativeIndicator';
import { localizeInput, type InputLabels } from '../localize';
import { sameBar } from '../bars';
import { bool, type ClassicInput } from '../classics/define';
import { CLASSIC_INPUT_LABELS } from '../classics/labels';
import { boolInput, colorInput, floatInput, intInput, optionInput } from '../classics/shared';
import { SmcFiboEngine } from './engine';
import type { EngineEvent } from './types';
import { CONFLUENCE_MODES, DEFAULT_COLORS, DEFAULT_MAX_DISTANCE_ATR, ENTRY_LEVELS, SMCFIBO_TYPE, TOUCH_MODES, alertsFor, drawSnapshot, engineConfig } from './render';
import { DEFAULT_CONFIG } from './types';

/**
 * SMC Fibo OTE: the Fibonacci range of the latest swing, a pullback into its entry zone with enough internal structure
 * and a confluence, and a BUY/SELL on an internal change of character. The engine is incremental and sees closed bars
 * only: the chart's last bar is still forming, so it goes in once the next bar opens. A tick never re-runs the history.
 */

const STRUCTURE = 'Structure';
const FIBONACCI = 'Fibonacci';
const ENTRY = 'Entry';
const RISK = 'Risk';
const DISPLAY = 'Display';

/** Inputs that change what the engine computes: changing one starts it over. The rest only restyle. */
const LOGIC_KEYS = [
    'swingLen', 'internalLen', 'lvl1', 'lvl2', 'lvl3', 'entryLevel', 'touchMode', 'confluence',
    'toleranceAtr', 'minBreaks', 'maxBars', 'slBufferAtr', 'tp2Extension',
] as const;

const LABELS: InputLabels = {
    groups: {
        ...CLASSIC_INPUT_LABELS.groups,
        Fibonacci: msg('indicator.group.fibonacci', 'Fibonacci'),
        Entry: msg('indicator.group.entry', 'Entry'),
        Risk: msg('indicator.group.risk', 'Risk'),
        Display: msg('indicator.group.display', 'Display'),
    },
    options: {
        ...CLASSIC_INPUT_LABELS.options,
        'Level 1': msg('indicator.option.level1', 'Level 1'),
        'Level 2': msg('indicator.option.level2', 'Level 2'),
        'Level 3': msg('indicator.option.level3', 'Level 3'),
        'OB or S/R': msg('indicator.option.obOrSr', 'OB or S/R'),
        'OB and S/R': msg('indicator.option.obAndSr', 'OB and S/R'),
        'OB only': msg('indicator.option.obOnly', 'OB only'),
        'S/R only': msg('indicator.option.srOnly', 'S/R only'),
        None: msg('indicator.option.none', 'None'),
    },
};

const grouped = (group: string, input: ClassicInput): ClassicInput => ({ ...input, group });
const d = DEFAULT_CONFIG;

const INPUTS: ClassicInput[] = [
    grouped(STRUCTURE, intInput('swingLen', msg('indicator.smcfibo.swingLen', 'Swing Length'), d.swingLen, 5, 500, msg('indicator.smcfibo.swingLen.tooltip', 'Bars on each side a major swing high or low must stand out from. Major swings set the range the Fibonacci is drawn on.'))),
    grouped(STRUCTURE, intInput('internalLen', msg('indicator.smcfibo.internalLen', 'Internal Length'), d.internalLen, 2, 50, msg('indicator.smcfibo.internalLen.tooltip', 'Bars on each side a short-term swing high or low must stand out from. They set the internal breaks and the CHoCH that confirms an entry.'))),
    grouped(FIBONACCI, floatInput('lvl1', msg('indicator.smcfibo.lvl1', 'Level 1'), d.levels[0], 0, 1, 0.001, msg('indicator.smcfibo.lvl1.tooltip', "Fibonacci levels measured from the range's far end (0) towards its strong end (1). The zone between level 1 and level 3 is where entries are looked for."))),
    grouped(FIBONACCI, floatInput('lvl2', msg('indicator.smcfibo.lvl2', 'Level 2'), d.levels[1], 0, 1, 0.001)),
    grouped(FIBONACCI, floatInput('lvl3', msg('indicator.smcfibo.lvl3', 'Level 3'), d.levels[2], 0, 1, 0.001)),
    grouped(FIBONACCI, optionInput('entryLevel', msg('indicator.smcfibo.entryLevel', 'Level to Touch'), 'Level 1', ENTRY_LEVELS, msg('indicator.smcfibo.entryLevel.tooltip', 'The level price has to reach before the setup is checked.'))),
    grouped(FIBONACCI, optionInput('touchMode', msg('indicator.smcfibo.touchMode', 'Touch Counts On'), 'Wick', TOUCH_MODES, msg('indicator.smcfibo.touchMode.tooltip', 'A wick reaching the level counts, or only a close beyond it. A close gives fewer signals.'))),
    grouped(ENTRY, optionInput('confluence', msg('indicator.smcfibo.confluence', 'Confluence in the Zone'), 'OB or S/R', CONFLUENCE_MODES, msg('indicator.smcfibo.confluence.tooltip', 'What has to sit in the zone between level 1 and level 3: an order block, a support/resistance level (the latest swing highs and lows), both, either, or nothing.'))),
    grouped(ENTRY, floatInput('toleranceAtr', msg('indicator.smcfibo.toleranceAtr', 'Zone Tolerance (× ATR)'), d.toleranceAtr, 0, 5, 0.05, msg('indicator.smcfibo.toleranceAtr.tooltip', 'How far an order block or level may sit from the zone, in ATRs, and still count.'))),
    grouped(ENTRY, intInput('minBreaks', msg('indicator.smcfibo.minBreaks', 'Minimum Internal Breaks'), d.minBreaks, 0, 20, msg('indicator.smcfibo.minBreaks.tooltip', 'Internal structure breaks against the trend the pullback must show before the zone is touched. 2 is roughly a zig-zag ABC; 1 is enough for one break.'))),
    grouped(ENTRY, intInput('maxBars', msg('indicator.smcfibo.maxBars', 'CHoCH Window (Bars)'), d.maxBars, 1, 500, msg('indicator.smcfibo.maxBars.tooltip', 'Bars after the touch the internal CHoCH may take to confirm. After that the setup expires.'))),
    grouped(RISK, floatInput('slBufferAtr', msg('indicator.smcfibo.slBufferAtr', 'Stop Buffer (× ATR)'), d.slBufferAtr, 0, 5, 0.05, msg('indicator.smcfibo.slBufferAtr.tooltip', 'Distance beyond the furthest price since the touch where the stop goes, in ATRs.'))),
    grouped(RISK, floatInput('tp2Extension', msg('indicator.smcfibo.tp2Extension', 'TP2 Extension'), d.tp2Extension, 0, 5, 0.01, msg('indicator.smcfibo.tp2Extension.tooltip', "How far beyond the range's far end the second target sits, as a share of the range. TP1 is the far end itself."))),
    boolInput('showFib', msg('indicator.smcfibo.showFib', 'Fibonacci & Zone'), true, DISPLAY, msg('indicator.smcfibo.showFib.tooltip', 'Draw the active range, its levels, the entry zone and where the setup stands.')),
    boolInput('showOB', msg('indicator.smcfibo.showOB', 'Order Blocks'), true, DISPLAY, msg('indicator.smcfibo.showOB.tooltip', 'Draw the order blocks the structure breaks leave behind, until price closes through them.')),
    grouped(DISPLAY, floatInput('maxDistanceAtr', msg('indicator.smcfibo.maxDistanceAtr', 'Max Distance from Price (× ATR)'), DEFAULT_MAX_DISTANCE_ATR, 0, 1000, 1, msg('indicator.smcfibo.maxDistanceAtr.tooltip', 'Draw order blocks only within this many ATRs of the last close, so far-away ones do not squeeze the chart. 0 draws them all.'))),
    boolInput('showStruct', msg('indicator.smcfibo.showStruct', 'Swing BOS/CHoCH Labels'), true, DISPLAY, msg('indicator.smcfibo.showStruct.tooltip', 'Mark each swing break of structure and change of character.')),
    boolInput('showRisk', msg('indicator.smcfibo.showRisk', 'SL/TP Levels'), true, DISPLAY, msg('indicator.smcfibo.showRisk.tooltip', 'Draw the stop and both targets for the latest signals.')),
    boolInput('showSkip', msg('indicator.smcfibo.showSkip', 'Mark Skipped Setups'), true, DISPLAY, msg('indicator.smcfibo.showSkip.tooltip', 'Put a cross where the zone was touched but a condition was missing.')),
    boolInput('alerts', msg('indicator.smcfibo.alerts', 'Alerts'), true, DISPLAY, msg('indicator.smcfibo.alerts.tooltip', 'Alert when a BUY or SELL signal appears, with its stop and targets. Live data only.')),
    colorInput(DEFAULT_COLORS.bull, msg('indicator.smcfibo.bullColor', 'Bullish'), 'bullColor', msg('indicator.smcfibo.bullColor.tooltip', 'Color of long setups, buy signals and bullish blocks.')),
    colorInput(DEFAULT_COLORS.bear, msg('indicator.smcfibo.bearColor', 'Bearish'), 'bearColor', msg('indicator.smcfibo.bearColor.tooltip', 'Color of short setups, sell signals and bearish blocks.')),
    colorInput(DEFAULT_COLORS.fibo, msg('indicator.smcfibo.fibColor', 'Fibonacci'), 'fibColor', msg('indicator.smcfibo.fibColor.tooltip', 'Color of the Fibonacci lines and labels.')),
];

class SmcFiboIndicator implements NativeIndicator {
    /** Null until start() — a pre-start setInputs only records. */
    private ctx: NativeIndicatorContext | null = null;
    private inputs: Record<string, InputValue> = {};
    private suspended = false;
    private engine: SmcFiboEngine | null = null;
    /** How many of the chart's bars the engine has seen, and copies of the first and last of them. */
    private fed = 0;
    private firstFed: OHLCV | null = null;
    private lastFed: OHLCV | null = null;

    start(ctx: NativeIndicatorContext, inputs: Record<string, InputValue>): void {
        this.ctx = ctx;
        this.inputs = inputs;
        this.suspended = false;
        this.begin();
    }

    onBars(): void {
        if (!this.ctx || this.suspended) return;
        this.sync(false);
    }

    onViewport(): void {}

    setInputs(inputs: Record<string, InputValue>): void {
        const prev = this.inputs;
        this.inputs = inputs;
        if (!this.ctx || this.suspended) return;
        if (LOGIC_KEYS.some((k) => prev[k] !== inputs[k])) this.begin();
        else this.sync(true);
    }

    suspend(): void {
        this.suspended = true;
        this.teardown();
    }

    resume(): void {
        this.suspended = false;
        if (this.ctx) this.begin();
    }

    stop(): void {
        this.suspended = true;
        this.teardown();
        this.ctx = null;
    }

    private teardown(): void {
        this.engine = null;
        this.fed = 0;
        this.firstFed = null;
        this.lastFed = null;
    }

    /** Start the engine over the chart's closed bars. */
    private begin(): void {
        this.teardown();
        this.sync(true);
        this.ctx!.setStatus('idle');
    }

    /**
     * Bring the engine up to the chart's closed bars and redraw. Closed bars appended since the last call go in one by
     * one; anything else (history landing in front, re-derived bars, a shorter history) starts the engine over. A tick
     * on the forming bar changes nothing.
     */
    private sync(redraw: boolean): void {
        const ctx = this.ctx;
        if (!ctx) return;
        const bars = ctx.bars();
        const closed = Math.max(0, bars.length - 1);
        const restart =
            !this.engine || closed < this.fed || (this.fed > 0 && (!sameBar(bars[0], this.firstFed) || !sameBar(bars[this.fed - 1], this.lastFed)));
        if (restart) {
            this.engine = new SmcFiboEngine(engineConfig(this.inputs));
            this.fed = 0;
        }
        const engine = this.engine!;
        if (!restart && closed === this.fed && !redraw) return;
        // Only bars that close while the chart streams are news; a history run announces nothing.
        const announce = ctx.live && !restart && bool(this.inputs, 'alerts', true);
        const events: EngineEvent[] = [];
        for (let i = this.fed; i < closed; i++) {
            const ev = engine.update(bars[i]!);
            if (announce) events.push(...ev);
        }
        this.fed = closed;
        this.firstFed = closed > 0 ? { ...bars[0]! } : null;
        this.lastFed = closed > 0 ? { ...bars[closed - 1]! } : null;
        ctx.emit(drawSnapshot(engine.snapshot(), bars, this.inputs));
        if (events.length > 0 && ctx.alert) for (const a of alertsFor(events)) ctx.alert(a);
    }
}

let schema: InputSchema[] | null = null;

/** Descriptor for the built-in SMC Fibo OTE. Beta: the rules are new and not tuned on any market yet. */
export const smcFiboDescriptor: NativeIndicatorDescriptor = {
    type: SMCFIBO_TYPE,
    title: msg('indicator.smcfibo.title', 'SMC Fibo OTE'),
    shortTitle: msg('indicator.smcfibo.shortTitle', 'SMC Fibo'),
    paneHint: 'price',
    overlay: true,
    beta: true,
    // Swings, ATR and every level depend on the bars before them: compute once over the whole history.
    waitsForHistory: true,
    inputsSchema: (): InputSchema[] => (schema ??= INPUTS.map((i) => localizeInput(i, LABELS))),
    defaultInputs: (): Record<string, InputValue> => Object.fromEntries(INPUTS.map((i) => [i.key, i.defval])),
    create: () => new SmcFiboIndicator(),
};

/** Register the built-in SMC Fibo OTE native indicator (idempotent). Called by the composition root. */
export function registerSmcFibo(): void {
    registerNativeIndicator(smcFiboDescriptor);
}
