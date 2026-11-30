import { msg } from '../../i18n/message';
import type { OHLCV } from '../../model/ohlcv';
import type { DrawingBox, DrawingLabel, DrawingLine, LabelStyle } from '../../model/drawings';
import type { LineStyle } from '../../model/series';
import { BULLISH, BEARISH, NEUTRAL } from '../../palette';
import type { ClassicIndicatorSpec, ClassicInput, ClassicOutput } from './define';
import { bool, num, str } from './define';
import { STYLE, boolInput, colorInput, floatInput, intInput, optionInput, transp } from './shared';
import { atr } from './math';
import {
    currentRange, findBreaks, findEqualLevels, findFairValueGaps, findOrderBlocks, findPivots, swingLabels, zoneBounds,
    type Dir, type StructureBreak,
} from './smc-core';

/**
 * Smart Money Concepts: market structure (BOS / CHoCH) on an internal and a swing scale, order blocks, fair value
 * gaps, equal highs and lows, the strong and weak ends of the swing range, and premium / discount zones. The
 * detection lives in smc-core.ts; this entry picks what to show and draws it.
 */

const STRUCTURE = 'Structure';
const ORDER_BLOCKS = 'Order Blocks';
const FAIR_VALUE_GAPS = 'Fair Value Gaps';
const EQUAL_LEVELS = 'Equal Highs & Lows';
const ZONES = 'Zones';

const FILTERS = ['All', 'BOS', 'CHoCH'] as const;
const MITIGATIONS = ['Close', 'Wick'] as const;
/** The most structure breaks drawn per scale, and the most equal levels and swing labels. */
const MAX_DRAWN = 100;
/** The most open fair value gaps drawn per direction. */
const FVG_SHOWN = 5;
/** The ATR that sizes the gap minimum and the equal-level tolerance. */
const ATR_LENGTH = 14;

const grouped = (group: string, input: ClassicInput): ClassicInput => ({ ...input, group });

type Line = Omit<DrawingLine, 'id' | 'paneId'> & { key: string };
type Box = Omit<DrawingBox, 'id' | 'paneId'> & { key: string };
type Label = Omit<DrawingLabel, 'id' | 'paneId'> & { key: string };

const line = (key: string, x1: number, x2: number, y: number, color: string, style: LineStyle): Line => ({
    key, xloc: 'bar_time', x1, y1: y, x2, y2: y, extend: 'none', color, invisible: false, width: 1, style, arrowLeft: false, arrowRight: false,
});
const box = (key: string, left: number, right: number, top: number, bottom: number, bgColor: string, extend: Box['extend']): Box => ({
    key, xloc: 'bar_time', left, top, right, bottom, extend, bgColor, borderWidth: 0, borderStyle: 'solid',
    textSize: 'auto', hAlign: 'center', vAlign: 'center', wrap: false, fontFamily: 'default', bold: false, italic: false,
});
const label = (key: string, x: number, y: number, text: string, color: string, style: LabelStyle, size: Label['size'] = 'small'): Label => ({
    key, xloc: 'bar_time', x, y, yloc: 'price', text, style, textColor: color, size, textAlign: 'center', fontFamily: 'default', noFill: true,
});

const smc: ClassicIndicatorSpec = {
    type: 'smc',
    title: msg('indicator.smc.title', 'Smart Money Concepts'),
    shortTitle: msg('indicator.smc.shortTitle', 'SMC'),
    overlay: true,
    inputs: [
        boolInput('showInternal', msg('indicator.smc.showInternal', 'Internal Structure'), true, STRUCTURE, msg('indicator.smc.showInternal.tooltip', 'Breaks of the short-term swings: dashed lines.')),
        grouped(STRUCTURE, optionInput('internalFilter', msg('indicator.smc.internalFilter', 'Internal Breaks'), 'All', FILTERS, msg('indicator.smc.internalFilter.tooltip', 'Which internal breaks to show: all, only breaks of structure (BOS, with the trend) or only changes of character (CHoCH, against it).'))),
        grouped(STRUCTURE, intInput('internalLength', msg('indicator.smc.internalLength', 'Internal Swing Length'), 5, 2, 50, msg('indicator.smc.internalLength.tooltip', 'Bars on each side a short-term swing high or low must stand out from.'))),
        boolInput('showSwing', msg('indicator.smc.showSwing', 'Swing Structure'), true, STRUCTURE, msg('indicator.smc.showSwing.tooltip', 'Breaks of the major swings: solid lines.')),
        grouped(STRUCTURE, optionInput('swingFilter', msg('indicator.smc.swingFilter', 'Swing Breaks'), 'All', FILTERS, msg('indicator.smc.swingFilter.tooltip', 'Which swing breaks to show: all, only BOS or only CHoCH.'))),
        grouped(STRUCTURE, intInput('swingLength', msg('indicator.smc.swingLength', 'Swing Length'), 50, 10, 200, msg('indicator.smc.swingLength.tooltip', 'Bars on each side a major swing high or low must stand out from.'))),
        boolInput('showSwingLabels', msg('indicator.smc.showSwingLabels', 'Swing Points (HH/HL/LH/LL)'), false, STRUCTURE, msg('indicator.smc.showSwingLabels.tooltip', 'Label each major swing against the previous one: higher high, lower high, higher low, lower low.')),
        boolInput('showStrongWeak', msg('indicator.smc.showStrongWeak', 'Strong/Weak High & Low'), true, STRUCTURE, msg('indicator.smc.showStrongWeak.tooltip', 'Mark the ends of the current swing range. In an up-trend the low is strong (it held) and the high weak (likely to be taken); a down-trend flips them.')),
        boolInput('showInternalOB', msg('indicator.smc.showInternalOB', 'Internal Order Blocks'), true, ORDER_BLOCKS, msg('indicator.smc.showInternalOB.tooltip', 'The last opposing candle before each internal break, while price has not traded through it.')),
        grouped(ORDER_BLOCKS, intInput('internalOBCount', msg('indicator.smc.internalOBCount', 'Internal Blocks Shown'), 5, 1, 20, msg('indicator.smc.internalOBCount.tooltip', 'How many of the latest active internal order blocks to show.'))),
        boolInput('showSwingOB', msg('indicator.smc.showSwingOB', 'Swing Order Blocks'), false, ORDER_BLOCKS, msg('indicator.smc.showSwingOB.tooltip', 'The last opposing candle before each swing break, while price has not traded through it.')),
        grouped(ORDER_BLOCKS, intInput('swingOBCount', msg('indicator.smc.swingOBCount', 'Swing Blocks Shown'), 5, 1, 20, msg('indicator.smc.swingOBCount.tooltip', 'How many of the latest active swing order blocks to show.'))),
        grouped(ORDER_BLOCKS, optionInput('obMitigation', msg('indicator.smc.obMitigation', 'Mitigation'), 'Wick', MITIGATIONS, msg('indicator.smc.obMitigation.tooltip', 'What removes a block: a wick through it, or only a close through it.'))),
        boolInput('showFVG', msg('indicator.smc.showFVG', 'Fair Value Gaps'), false, FAIR_VALUE_GAPS, msg('indicator.smc.showFVG.tooltip', 'Three-candle gaps the middle candle left open, until price fills them.')),
        grouped(FAIR_VALUE_GAPS, floatInput('fvgMinAtr', msg('indicator.smc.fvgMinAtr', 'Minimum Size (× ATR)'), 0.1, 0, 5, 0.1, msg('indicator.smc.fvgMinAtr.tooltip', 'Skip gaps narrower than this many ATRs (14).'))),
        boolInput('showEqual', msg('indicator.smc.showEqual', 'Equal Highs & Lows'), true, EQUAL_LEVELS, msg('indicator.smc.showEqual.tooltip', 'Two swing highs (EQH) or lows (EQL) in a row at nearly the same price: resting liquidity.')),
        grouped(EQUAL_LEVELS, intInput('equalLength', msg('indicator.smc.equalLength', 'Swing Length'), 3, 1, 20, msg('indicator.smc.equalLength.tooltip', 'Bars on each side the compared swings must stand out from.'))),
        grouped(EQUAL_LEVELS, floatInput('equalThreshold', msg('indicator.smc.equalThreshold', 'Threshold (× ATR)'), 0.1, 0, 1, 0.05, msg('indicator.smc.equalThreshold.tooltip', 'How close the two swings must be, in ATRs (14).'))),
        boolInput('showZones', msg('indicator.smc.showZones', 'Premium & Discount Zones'), false, ZONES, msg('indicator.smc.showZones.tooltip', 'The top quarter of the swing range (premium), its bottom quarter (discount) and the middle band (equilibrium).')),
        colorInput(BULLISH, msg('indicator.smc.bullColor', 'Bullish'), 'bullColor', msg('indicator.smc.bullColor.tooltip', 'Color of bullish breaks, blocks, gaps and lows.')),
        colorInput(BEARISH, msg('indicator.smc.bearColor', 'Bearish'), 'bearColor', msg('indicator.smc.bearColor.tooltip', 'Color of bearish breaks, blocks, gaps and highs.')),
    ],
    compute: (bars, inputs) => smcDrawings(bars, inputs),
};

function smcDrawings(bars: readonly OHLCV[], inputs: Parameters<ClassicIndicatorSpec['compute']>[1]): ClassicOutput {
    const lines: Line[] = [];
    const boxes: Box[] = [];
    const labels: Label[] = [];
    const out: ClassicOutput = { plots: [], lines, boxes, labels };
    if (bars.length === 0) return out;
    const bull = str(inputs, 'bullColor', BULLISH);
    const bear = str(inputs, 'bearColor', BEARISH);
    const ink = (dir: Dir) => (dir === 1 ? bull : bear);
    const lastTime = bars[bars.length - 1]!.time;
    const mitigation = str(inputs, 'obMitigation', 'Wick') === 'Close' ? 'close' : 'wick';
    let range: ReturnType<typeof atr> | null = null;
    const atrs = () => (range ??= atr(bars, ATR_LENGTH));

    const scale = (prefix: 'int' | 'swing', length: number, show: boolean, filter: string, showOB: boolean, obCount: number) => {
        if (!show && !showOB) return;
        const { breaks } = findBreaks(bars, findPivots(bars, length));
        if (show) {
            const shown = breaks.filter((b) => filter === 'All' || b.kind === filter).slice(-MAX_DRAWN);
            shown.forEach((b: StructureBreak, i) => {
                const key = `smc-${prefix}-${i}`;
                const color = ink(b.dir);
                const y = b.pivot.price;
                lines.push(line(key, b.pivot.time, b.time, y, color, prefix === 'int' ? 'dashed' : 'solid'));
                const mid = bars[Math.floor((b.pivot.index + b.index) / 2)]!.time;
                labels.push(label(key, mid, y, b.kind, color, b.dir === 1 ? 'label_down' : 'label_up', prefix === 'int' ? 'tiny' : 'small'));
            });
        }
        if (showOB) {
            const active = findOrderBlocks(bars, breaks, mitigation).filter((b) => b.mitigatedAt === undefined).slice(-obCount);
            active.forEach((b, i) => boxes.push(box(`smc-ob-${prefix}-${i}`, b.time, lastTime, b.top, b.bottom, transp(ink(b.dir), 80), 'right')));
        }
    };
    scale('int', num(inputs, 'internalLength', 5), bool(inputs, 'showInternal', true), str(inputs, 'internalFilter', 'All'), bool(inputs, 'showInternalOB', true), num(inputs, 'internalOBCount', 5));
    scale('swing', num(inputs, 'swingLength', 50), bool(inputs, 'showSwing', true), str(inputs, 'swingFilter', 'All'), bool(inputs, 'showSwingOB', false), num(inputs, 'swingOBCount', 5));

    if (bool(inputs, 'showFVG', false)) {
        const k = num(inputs, 'fvgMinAtr', 0.1);
        const open = findFairValueGaps(bars, atrs().map((a) => a * k)).filter((g) => g.filledAt === undefined);
        // Old gaps far from price stay open for good; the latest few per side are the ones that matter.
        const gaps = [...open.filter((g) => g.dir === 1).slice(-FVG_SHOWN), ...open.filter((g) => g.dir === -1).slice(-FVG_SHOWN)];
        gaps.forEach((g, i) => boxes.push(box(`smc-fvg-${i}`, g.time, lastTime, g.top, g.bottom, transp(ink(g.dir), 70), 'right')));
    }

    if (bool(inputs, 'showEqual', true)) {
        const k = num(inputs, 'equalThreshold', 0.1);
        const equal = findEqualLevels(findPivots(bars, num(inputs, 'equalLength', 3)), atrs().map((a) => a * k)).slice(-MAX_DRAWN);
        equal.forEach((e, i) => {
            const key = `smc-eq-${i}`;
            const color = e.kind === 'high' ? bear : bull;
            lines.push({ ...line(key, e.first.time, e.second.time, e.first.price, color, 'dotted'), y2: e.second.price });
            const mid = bars[Math.floor((e.first.index + e.second.index) / 2)]!.time;
            labels.push(label(key, mid, (e.first.price + e.second.price) / 2, e.kind === 'high' ? 'EQH' : 'EQL', color, e.kind === 'high' ? 'label_down' : 'label_up', 'tiny'));
        });
    }

    const showStrongWeak = bool(inputs, 'showStrongWeak', true);
    const showZones = bool(inputs, 'showZones', false);
    const showSwingLabels = bool(inputs, 'showSwingLabels', false);
    if (showStrongWeak || showZones || showSwingLabels) {
        const swingPivots = findPivots(bars, num(inputs, 'swingLength', 50));
        if (showSwingLabels) {
            swingLabels(swingPivots).slice(-MAX_DRAWN).forEach((s, i) => {
                const up = s.text === 'HH' || s.text === 'HL';
                labels.push(label(`smc-hl-${i}`, s.pivot.time, s.pivot.price, s.text, up ? bull : bear, s.pivot.kind === 'high' ? 'label_down' : 'label_up'));
            });
        }
        const r = currentRange(bars, swingPivots);
        if (r && showStrongWeak) {
            const down = findBreaks(bars, swingPivots).trend === -1;
            lines.push(line('smc-sw-high', r.topTime, lastTime, r.top, bear, 'solid'));
            labels.push(label('smc-sw-high', lastTime, r.top, down ? 'Strong High' : 'Weak High', bear, 'label_right'));
            lines.push(line('smc-sw-low', r.bottomTime, lastTime, r.bottom, bull, 'solid'));
            labels.push(label('smc-sw-low', lastTime, r.bottom, down ? 'Weak Low' : 'Strong Low', bull, 'label_right'));
        }
        if (r && showZones) {
            const z = zoneBounds(r);
            const zone = (name: string, text: string, [bottom, top]: [number, number], color: string) => {
                boxes.push(box(`smc-zone-${name}`, r.fromTime, lastTime, top, bottom, transp(color, 80), 'none'));
                labels.push(label(`smc-zone-${name}`, lastTime, (top + bottom) / 2, text, color, 'label_right'));
            };
            zone('premium', 'Premium', z.premium, bear);
            zone('equilibrium', 'Equilibrium', z.equilibrium, NEUTRAL);
            zone('discount', 'Discount', z.discount, bull);
        }
    }
    return out;
}

export const smcSpecs: ClassicIndicatorSpec[] = [smc];
