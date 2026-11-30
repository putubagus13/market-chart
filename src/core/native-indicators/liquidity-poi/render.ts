import type { OHLCV } from '../../model/ohlcv';
import type { InputValue } from '../../model/inputs';
import type { DrawingBox, DrawingLabel, DrawingLine } from '../../model/drawings';
import { stableSeriesId } from '../../model/identity';
import { NEUTRAL } from '../../palette';
import { bool, num, str } from '../classics/define';
import { transp } from '../classics/shared';
import { DEFAULT_CONFIG, type Bias, type Candle, type EngineEvent, type EngineSnapshot, type LiquidityPOIConfig, type POI } from './engine';

/**
 * The pure half of the Liquidity POI Score indicator: chart bars in, engine config from the
 * inputs, and the engine's snapshot and events out as drawings and alerts.
 */

export const LPOI_TYPE = 'lpoi';
export const LPOI_TITLE = 'Liquidity POI Score';

/** The level ranks the line filter offers, lowest first (engine ranks 1, 2, 3). */
export const LEVEL_RANKS = ['Minor', 'Period', 'Major'] as const;

/** London and New York, in UTC hours [start, end). */
const KILLZONES_UTC: Array<[number, number]> = [
    [7, 10],
    [12, 15],
];
const BROKEN_GRAY = '#808080';

/** The indicator's own default inks, fixed by its spec so its zones and levels read the same everywhere it is drawn. */
/** How far from the last close, in ATRs, untaken levels and POIs are still drawn. */
export const DEFAULT_MAX_DISTANCE_ATR = 10;

export const DEFAULT_COLORS = { bull: '#22c55e', bear: '#ef4444', bsl: '#FFD33F', ssl: '#38bdf8' } as const; // palette-exempt: the indicator spec fixes these defaults

/** The chart's closed bars as engine candles: the last bar is still forming, so it never goes in. */
export function toCandles(bars: readonly OHLCV[]): Candle[] {
    const n = Math.max(0, bars.length - 1);
    const out = new Array<Candle>(n);
    for (let i = 0; i < n; i++) out[i] = toCandle(bars[i]!);
    return out;
}

export function toCandle(b: OHLCV): Candle {
    return { time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, ...(b.volume != null ? { volume: b.volume } : {}) };
}

const int = (inputs: Record<string, InputValue>, key: string, fallback: number, min: number): number =>
    Math.max(min, Math.round(num(inputs, key, fallback)));
const nonNegative = (inputs: Record<string, InputValue>, key: string, fallback: number): number => Math.max(0, num(inputs, key, fallback));

/** The engine config the inputs describe. `htfBiasAt` is passed only when higher-timeframe bars are loaded. */
export function engineConfig(inputs: Record<string, InputValue>, htfBiasAt?: (time: number) => Bias): Partial<LiquidityPOIConfig> {
    const d = DEFAULT_CONFIG;
    return {
        swingLen: int(inputs, 'swingLen', d.swingLen, 2),
        internalLen: int(inputs, 'internalLen', d.internalLen, 1),
        atrLen: int(inputs, 'atrLen', d.atrLen, 1),
        eqTolAtr: nonNegative(inputs, 'eqTolAtr', d.eqTolAtr),
        minSweepPenAtr: nonNegative(inputs, 'minSweepPenAtr', d.minSweepPenAtr),
        sweepRetestBars: int(inputs, 'sweepRetestBars', d.sweepRetestBars, 1),
        usePeriodLevels: bool(inputs, 'usePeriodLevels', d.usePeriodLevels),
        dispRangeAtr: nonNegative(inputs, 'dispRangeAtr', d.dispRangeAtr),
        dispBodyRatio: nonNegative(inputs, 'dispBodyRatio', d.dispBodyRatio),
        bosWindowBars: int(inputs, 'bosWindowBars', d.bosWindowBars, 1),
        minFvgAtr: nonNegative(inputs, 'minFvgAtr', d.minFvgAtr),
        maxZoneAge: int(inputs, 'maxZoneAge', d.maxZoneAge, 1),
        scoreThreshold: Math.min(100, nonNegative(inputs, 'scoreThreshold', d.scoreThreshold)),
        obUseBody: bool(inputs, 'obUseBody', d.obUseBody),
        killzonesUtc: bool(inputs, 'useKillzones', true) ? KILLZONES_UTC.map(([s, e]) => [s, e] as [number, number]) : [],
        ...(htfBiasAt ? { htfBiasAt } : {}),
    };
}

/** The label at a POI's right edge: `B 72 · OB+FVG · SSL sweep`. */
export function poiLabelText(p: POI): string {
    const sweep = p.sweptRank ? (p.dir === 1 ? ' · SSL sweep' : ' · BSL sweep') : '';
    return `${p.tier} ${p.score} · OB${p.hasFvg ? '+FVG' : ''}${sweep}`;
}

/**
 * The score, factor by factor, as the POI label's tooltip: a title, what the POI is, one
 * `factor<TAB>points/max` row per factor (the chart lays those out as a table with meters),
 * and where it stands.
 */
export function poiTooltip(p: POI): string {
    const b = p.breakdown;
    const state = p.state.charAt(0).toUpperCase() + p.state.slice(1);
    return [
        `Score ${p.score} · Tier ${p.tier}`,
        `${p.dir === 1 ? 'Bullish' : 'Bearish'} OB${p.hasFvg ? ' + FVG' : ''} · ${p.breakLayer} ${p.breakType}`,
        '',
        `Liquidity sweep\t${b.sweep}/20`,
        `Displacement\t${b.displacement}/15`,
        `Structure\t${b.structure}/15`,
        `Fair value gap\t${b.fvg}/10`,
        `Premium/discount\t${b.premiumDiscount}/10`,
        `HTF bias\t${b.htf}/10`,
        `Freshness\t${b.freshness}/5`,
        `Inducement\t${b.inducement}/5`,
        `Room to target\t${b.room}/5`,
        `Killzone\t${b.session}/5`,
        '',
        `${state} · ${p.rr !== undefined ? `${p.rr.toFixed(1)}R to target` : 'no target'}`,
    ].join('\n');
}

/** A price as alerts print it: six significant digits, no trailing zeros. */
const price = (x: number): string => String(Number(x.toPrecision(6)));

export interface LpoiAlert {
    message: string;
    title: string;
    time: number;
}

/**
 * The alerts a batch of live events raises: a tier A POI forming, a POI at or above the
 * threshold tapped for the first time, and a major (rank 3) liquidity sweep.
 */
export function alertsFor(events: readonly EngineEvent[], snap: EngineSnapshot, bars: readonly OHLCV[], threshold: number): LpoiAlert[] {
    const out: LpoiAlert[] = [];
    for (const e of events) {
        const time = bars[e.bar]?.time;
        if (time === undefined) continue;
        if (e.type === 'poi_created' && e.poi.tier === 'A') {
            const dir = e.poi.dir === 1 ? 'bullish' : 'bearish';
            out.push({ title: LPOI_TITLE, time, message: `Tier A ${dir} POI · score ${e.poi.score} · ${price(e.poi.bottom)}–${price(e.poi.top)}` });
        } else if (e.type === 'poi_tapped' && e.poi.score >= threshold) {
            out.push({ title: LPOI_TITLE, time, message: `POI tapped · ${e.poi.tier} ${e.poi.score} · ${e.poi.dir === 1 ? 'bullish' : 'bearish'}` });
        } else if (e.type === 'sweep' && e.sweep.rank === 3) {
            const kind = snap.levels.find((l) => l.id === e.sweep.levelId)?.kind;
            const side = e.sweep.side === 1 ? 'BSL' : 'SSL';
            out.push({ title: LPOI_TITLE, time, message: `${side} swept${kind ? ` · ${kind}` : ''} @ ${price(e.sweep.levelPrice)}` });
        }
    }
    return out;
}

export interface LpoiDrawings {
    lines: DrawingLine[];
    boxes: DrawingBox[];
    labels: DrawingLabel[];
}

const id = (kind: 'line' | 'box' | 'label', key: string): string => stableSeriesId({ instanceId: LPOI_TYPE, kind, title: key, ordinal: 0 });

/** Draw a snapshot over the bars it was computed from (engine bar index = position in `bars`). */
export function drawSnapshot(snap: EngineSnapshot, bars: readonly OHLCV[], inputs: Record<string, InputValue>): LpoiDrawings {
    const out: LpoiDrawings = { lines: [], boxes: [], labels: [] };
    const last = bars[bars.length - 1];
    if (!last) return out;
    const lastTime = last.time;
    const timeAt = (i: number | undefined): number | undefined => (i === undefined ? undefined : bars[i]?.time);
    const bull = str(inputs, 'bullColor', DEFAULT_COLORS.bull);
    const bear = str(inputs, 'bearColor', DEFAULT_COLORS.bear);
    const bsl = str(inputs, 'bslColor', DEFAULT_COLORS.bsl);
    const ssl = str(inputs, 'sslColor', DEFAULT_COLORS.ssl);
    const rankIdx = LEVEL_RANKS.indexOf(str(inputs, 'minLevelRank', 'Minor') as (typeof LEVEL_RANKS)[number]);
    const minRank = (rankIdx < 0 ? 0 : rankIdx) + 1;
    // Untaken liquidity and POIs far from price would widen the autoscale until the candles flatten:
    // draw only those within the set distance of the last closed price (0 draws them all).
    const maxDistance = Math.max(0, num(inputs, 'maxDistanceAtr', DEFAULT_MAX_DISTANCE_ATR)) * snap.atr;
    const close = bars[snap.bar]?.close;
    const near = (lo: number, hi: number): boolean => {
        if (maxDistance <= 0 || close === undefined) return true;
        const distance = close >= lo && close <= hi ? 0 : Math.min(Math.abs(close - lo), Math.abs(close - hi));
        return distance <= maxDistance;
    };

    if (bool(inputs, 'showLevels', true)) {
        for (const l of snap.levels) {
            if (l.state === 'expired' || l.rank < minRank) continue;
            const x1 = timeAt(l.originBar);
            const resolved = l.state === 'swept' || l.state === 'broken';
            // A resolved level ends where price reached it, so it never widens the scale.
            if (!resolved && !near(l.price, l.price)) continue;
            const x2 = resolved ? timeAt(l.resolvedBar) : lastTime;
            if (x1 === undefined || x2 === undefined) continue;
            const ink = l.side === 1 ? bsl : ssl;
            out.lines.push({
                id: id('line', `lpoi-lvl-${l.id}`),
                paneId: '',
                xloc: 'bar_time',
                x1,
                y1: l.price,
                x2,
                y2: l.price,
                extend: 'none',
                color: l.state === 'broken' ? transp(BROKEN_GRAY, 60) : transp(ink, l.rank === 3 ? 0 : 40),
                invisible: false,
                width: l.rank === 3 ? 2 : 1,
                style: l.state === 'swept' ? 'dashed' : l.state === 'broken' ? 'dotted' : 'solid',
                arrowLeft: false,
                arrowRight: false,
            });
        }
    }

    if (bool(inputs, 'showSweeps', false)) {
        for (const s of snap.sweeps) {
            const x = timeAt(s.bar);
            if (s.rank < minRank || x === undefined) continue;
            out.labels.push({
                id: id('label', `lpoi-swp-${s.levelId}-${s.bar}`),
                paneId: '',
                xloc: 'bar_time',
                x,
                y: s.extreme,
                yloc: 'price',
                text: '',
                style: s.side === 1 ? 'triangledown' : 'triangleup',
                color: s.side === 1 ? bsl : ssl,
                size: 'tiny',
                textAlign: 'center',
                tooltip: `${s.side === 1 ? 'BSL' : 'SSL'} sweep (${s.kind}) @ ${price(s.levelPrice)}`,
                fontFamily: 'default',
            });
        }
    }

    if (bool(inputs, 'showEquilibrium', false) && snap.dealingRange && bars.length > 1) {
        const y = snap.dealingRange.equilibrium;
        out.lines.push({
            id: id('line', 'lpoi-equilibrium'),
            paneId: '',
            xloc: 'bar_time',
            x1: bars[0]!.time,
            y1: y,
            x2: lastTime,
            y2: y,
            extend: 'both',
            color: transp(NEUTRAL, 40),
            invisible: false,
            width: 1,
            style: 'dotted',
            arrowLeft: false,
            arrowRight: false,
        });
    }

    const keepMitigated = bool(inputs, 'showMitigated', true);
    for (const p of snap.pois) {
        if (!p.visible || (!keepMitigated && p.state === 'mitigated') || !near(p.bottom, p.top)) continue;
        const left = timeAt(p.obBar);
        if (left === undefined) continue;
        const ink = p.dir === 1 ? bull : bear;
        const key = `lpoi-poi-${p.id}`;
        out.boxes.push({
            id: id('box', key),
            paneId: '',
            xloc: 'bar_time',
            left,
            top: p.top,
            right: lastTime,
            bottom: p.bottom,
            extend: 'none',
            bgColor: transp(ink, p.tier === 'A' ? 70 : 85),
            borderColor: transp(ink, 30),
            borderWidth: 1,
            borderStyle: p.state === 'mitigated' ? 'dashed' : 'solid',
            textSize: 'auto',
            hAlign: 'center',
            vAlign: 'center',
            wrap: false,
            fontFamily: 'default',
            bold: false,
            italic: false,
        });
        out.labels.push({
            id: id('label', key),
            paneId: '',
            xloc: 'bar_time',
            x: lastTime,
            y: (p.top + p.bottom) / 2,
            yloc: 'price',
            text: poiLabelText(p),
            // Points at the zone's right edge and reads leftward, inside the chart rather than into the price scale.
            style: 'label_right',
            color: transp(ink, 20),
            textColor: '#ffffff',
            size: 'small',
            textAlign: 'center',
            tooltip: poiTooltip(p),
            fontFamily: 'default',
        });
    }
    return out;
}
