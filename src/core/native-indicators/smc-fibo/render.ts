import type { OHLCV } from '../../model/ohlcv';
import type { InputValue } from '../../model/inputs';
import type { DrawingBox, DrawingLabel, DrawingLine } from '../../model/drawings';
import { stableSeriesId } from '../../model/identity';
import { bool, num, str } from '../classics/define';
import { transp } from '../classics/shared';
import { DEFAULT_CONFIG, type EngineEvent, type Setup, type Snapshot, type SmcFiboConfig } from './types';

/**
 * The pure half of the SMC Fibo OTE indicator: settings in, engine config out; the engine's snapshot and events out as
 * drawings and alerts. The texts drawn on the chart are plain English, like the other built-in overlays'.
 */

export const SMCFIBO_TYPE = 'smcfibo';
export const SMCFIBO_TITLE = 'SMC Fibo OTE';

export const ENTRY_LEVELS = ['Level 1', 'Level 2', 'Level 3'] as const;
export const TOUCH_MODES = ['Wick', 'Close'] as const;
export const CONFLUENCE_MODES = ['OB or S/R', 'OB and S/R', 'OB only', 'S/R only', 'None'] as const;

const CONFLUENCE_BY_MODE: Record<(typeof CONFLUENCE_MODES)[number], SmcFiboConfig['confluence']> = {
    'OB or S/R': 'either',
    'OB and S/R': 'both',
    'OB only': 'ob',
    'S/R only': 'sr',
    None: 'none',
};

/** The indicator spec fixes these default inks. */
export const DEFAULT_COLORS = { bull: '#089981', bear: '#F23645', fibo: '#787B86' } as const; // palette-exempt: the indicator spec fixes these defaults

/** How far from the last close, in ATRs, order blocks are still drawn: far-away ones would stretch the price scale. */
export const DEFAULT_MAX_DISTANCE_ATR = 10;

/** Signals that still get their stop and target lines, and how far the lines run. */
const RISK_SIGNALS = 20;
const RISK_LINE_BARS = 20;

const whole = (inputs: Record<string, InputValue>, key: string, fallback: number, min: number): number => Math.max(min, Math.round(num(inputs, key, fallback)));
const nonNegative = (inputs: Record<string, InputValue>, key: string, fallback: number): number => Math.max(0, num(inputs, key, fallback));

/** The engine config the settings describe. The ATR length is not a setting. */
export function engineConfig(inputs: Record<string, InputValue>): Partial<SmcFiboConfig> {
    const d = DEFAULT_CONFIG;
    const entry = ENTRY_LEVELS.indexOf(str(inputs, 'entryLevel', 'Level 1') as (typeof ENTRY_LEVELS)[number]);
    return {
        swingLen: whole(inputs, 'swingLen', d.swingLen, 2),
        internalLen: whole(inputs, 'internalLen', d.internalLen, 1),
        levels: [num(inputs, 'lvl1', d.levels[0]), num(inputs, 'lvl2', d.levels[1]), num(inputs, 'lvl3', d.levels[2])],
        entryLevel: (entry < 0 ? 1 : entry + 1) as 1 | 2 | 3,
        touch: str(inputs, 'touchMode', 'Wick') === 'Close' ? 'close' : 'wick',
        confluence: CONFLUENCE_BY_MODE[str(inputs, 'confluence', 'OB or S/R') as (typeof CONFLUENCE_MODES)[number]] ?? d.confluence,
        toleranceAtr: nonNegative(inputs, 'toleranceAtr', d.toleranceAtr),
        minBreaks: whole(inputs, 'minBreaks', d.minBreaks, 0),
        maxBars: whole(inputs, 'maxBars', d.maxBars, 1),
        slBufferAtr: nonNegative(inputs, 'slBufferAtr', d.slBufferAtr),
        tp2Extension: nonNegative(inputs, 'tp2Extension', d.tp2Extension),
    };
}

/** The line under the active setup's label: where it stands. `bar` is the last bar the engine saw. */
export function statusText(setup: Setup, bar: number, cfg: Pick<SmcFiboConfig, 'minBreaks' | 'maxBars'>): string {
    switch (setup.state) {
        case 'waiting': return `Waiting for pullback | internal breaks ${setup.breaks}/${cfg.minBreaks}`;
        case 'inZone': return `In zone | waiting for CHoCH (${cfg.maxBars - (bar - (setup.touchBar ?? bar))} bars left)`;
        case 'signalled': return 'Signal out | waiting for a new range';
        default: return 'Setup cancelled | waiting for a new range';
    }
}

/** A price as alerts and labels print it: six significant digits, no trailing zeros. */
const price = (x: number): string => String(Number(x.toPrecision(6)));

export interface SmcFiboAlert {
    message: string;
    title: string;
    time: number;
}

/** One alert per signal: the side and its stop and targets. */
export function alertsFor(events: readonly EngineEvent[]): SmcFiboAlert[] {
    const out: SmcFiboAlert[] = [];
    for (const e of events) {
        if (e.type !== 'signal') continue;
        const s = e.signal;
        out.push({ title: SMCFIBO_TITLE, time: s.time, message: `${s.dir === 1 ? 'BUY' : 'SELL'} · SL ${price(s.sl)} · TP1 ${price(s.tp1)} · TP2 ${price(s.tp2)}` });
    }
    return out;
}

export interface SmcFiboDrawings {
    lines: DrawingLine[];
    boxes: DrawingBox[];
    labels: DrawingLabel[];
}

const id = (kind: 'line' | 'box' | 'label', key: string): string => stableSeriesId({ instanceId: SMCFIBO_TYPE, kind, title: key, ordinal: 0 });

/** Draw a snapshot over the bars it was computed from (engine bar index = position in `bars`). */
export function drawSnapshot(snap: Snapshot, bars: readonly OHLCV[], inputs: Record<string, InputValue>): SmcFiboDrawings {
    const out: SmcFiboDrawings = { lines: [], boxes: [], labels: [] };
    if (bars.length === 0) return out;
    const lastIndex = bars.length - 1;
    const lastTime = bars[lastIndex]!.time;
    const timeAt = (i: number): number => bars[Math.min(Math.max(i, 0), lastIndex)]!.time;
    const cfg = { ...DEFAULT_CONFIG, ...engineConfig(inputs) };
    const bull = str(inputs, 'bullColor', DEFAULT_COLORS.bull);
    const bear = str(inputs, 'bearColor', DEFAULT_COLORS.bear);
    const fibo = str(inputs, 'fibColor', DEFAULT_COLORS.fibo);
    const inkOf = (dir: 1 | -1): string => (dir === 1 ? bull : bear);

    const line = (key: string, x1: number, x2: number, y: number, color: string, style: DrawingLine['style'], extend: DrawingLine['extend'] = 'none'): void => {
        out.lines.push({ id: id('line', key), paneId: '', xloc: 'bar_time', x1, y1: y, x2, y2: y, extend, color, invisible: false, width: 1, style, arrowLeft: false, arrowRight: false });
    };
    const label = (key: string, x: number, y: number, text: string, style: DrawingLabel['style'], over: Partial<DrawingLabel> = {}): void => {
        out.labels.push({ id: id('label', key), paneId: '', xloc: 'bar_time', x, y, yloc: 'price', text, style, size: 'small', textAlign: 'center', fontFamily: 'default', ...over });
    };

    const s = snap.setup;
    if (bool(inputs, 'showFib', true) && s) {
        const ink = inkOf(s.dir);
        const range = Math.abs(s.extreme - s.anchor);
        const at = (ratio: number): number => s.extreme - s.dir * range * ratio;
        const x1 = timeAt(Math.min(s.anchorBar, s.extremeBar));
        // Keyed by position: the three levels are settings, and one may equal 0, 0.5, 1 or another level.
        [0, 0.5, ...cfg.levels, 1].forEach((ratio, k) => {
            line(`fib-${k}`, x1, lastTime, at(ratio), transp(fibo, 30), 'dotted', 'right');
            label(`fib-${k}`, lastTime, at(ratio), `${ratio} ${price(at(ratio))}`, 'label_right', { noFill: true, textColor: fibo });
        });
        const z1 = at(cfg.levels[0]);
        const z3 = at(cfg.levels[2]);
        out.boxes.push({
            id: id('box', 'zone'), paneId: '', xloc: 'bar_time', left: x1, top: Math.max(z1, z3), right: lastTime, bottom: Math.min(z1, z3), extend: 'right',
            bgColor: transp(ink, 88), borderWidth: 0, borderStyle: 'solid', textSize: 'auto', hAlign: 'center', vAlign: 'center', wrap: false, fontFamily: 'default', bold: false, italic: false,
        });
        // At the right edge, between level 0 and level 0.5 (which carry their own labels): a range that began long ago
        // would put a label at its first bar far off screen.
        label('status', lastTime, at(0.25), `${s.dir === 1 ? 'LONG setup' : 'SHORT setup'} · ${statusText(s, snap.bar, cfg)}`, 'label_right', {
            color: transp(ink, 80), textColor: '#ffffff',
        });
    }

    if (bool(inputs, 'showOB', true)) {
        const maxDistance = nonNegative(inputs, 'maxDistanceAtr', DEFAULT_MAX_DISTANCE_ATR) * (snap.atr ?? 0);
        const close = bars[snap.bar]?.close;
        const near = (lo: number, hi: number): boolean => {
            if (maxDistance <= 0 || close === undefined) return true;
            return (close >= lo && close <= hi ? 0 : Math.min(Math.abs(close - lo), Math.abs(close - hi))) <= maxDistance;
        };
        const seen = new Map<string, number>();
        for (const b of snap.blocks) {
            if (!near(b.bottom, b.top)) continue;
            const key = `${b.dir}-${b.bar}`;
            const n = seen.get(key) ?? 0;
            seen.set(key, n + 1);
            out.boxes.push({
                id: id('box', `block-${key}-${n}`), paneId: '', xloc: 'bar_time', left: timeAt(b.bar), top: b.top, right: lastTime, bottom: b.bottom, extend: 'right',
                bgColor: transp(inkOf(b.dir), 85), borderWidth: 0, borderStyle: 'solid', textSize: 'auto', hAlign: 'center', vAlign: 'center', wrap: false, fontFamily: 'default', bold: false, italic: false,
            });
        }
    }

    if (bool(inputs, 'showStruct', true)) {
        for (const b of snap.swingBreaks) {
            const ink = inkOf(b.dir);
            line(`brk-${b.bar}-${b.dir}`, timeAt(b.pivotBar), timeAt(b.bar), b.pivotPrice, ink, 'dashed');
            label(`brk-${b.bar}-${b.dir}`, timeAt(Math.round((b.pivotBar + b.bar) / 2)), b.pivotPrice, b.kind, b.dir === 1 ? 'label_down' : 'label_up', { noFill: true, textColor: ink });
        }
    }

    for (const g of snap.signals) {
        const ink = inkOf(g.dir);
        label(`sig-${g.bar}`, timeAt(g.bar), bars[Math.min(g.bar, lastIndex)]!.close, g.dir === 1 ? 'BUY' : 'SELL', g.dir === 1 ? 'label_up' : 'label_down', {
            yloc: g.dir === 1 ? 'belowbar' : 'abovebar', color: ink, textColor: '#ffffff',
            tooltip: `SL ${price(g.sl)}\nTP1 ${price(g.tp1)}\nTP2 ${price(g.tp2)}`,
        });
    }

    if (bool(inputs, 'showRisk', true)) {
        for (const g of snap.signals.slice(-RISK_SIGNALS)) {
            const x1 = timeAt(g.bar);
            const x2 = timeAt(g.bar + RISK_LINE_BARS);
            const levels: Array<[string, string, number, string, DrawingLine['style']]> = [
                ['sl', 'SL', g.sl, bear, 'solid'],
                ['tp1', 'TP1', g.tp1, bull, 'solid'],
                ['tp2', 'TP2', g.tp2, bull, 'dotted'],
            ];
            for (const [key, name, y, ink, style] of levels) {
                line(`risk-${key}-${g.bar}`, x1, x2, y, ink, style);
                label(`risk-${key}-${g.bar}`, x2, y, `${name} ${price(y)}`, 'label_left', { noFill: true, textColor: ink });
            }
        }
    }

    if (bool(inputs, 'showSkip', true)) {
        for (const k of snap.skips) {
            label(`skip-${k.bar}`, timeAt(k.bar), k.price, '✕', k.dir === 1 ? 'label_up' : 'label_down', {
                noFill: true, textColor: fibo,
                tooltip: `Setup cancelled: missing ${k.missing.join(' and ')}\nInternal breaks: ${k.breaks}/${cfg.minBreaks}`,
            });
        }
    }
    return out;
}
