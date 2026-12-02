import type { OHLCV } from '../../model/ohlcv';
import { pivotAt } from '../classics/smc-core';
import { DEFAULT_CONFIG, type BarFlags, type Block, type Dir, type EngineEvent, type Setup, type Signal, type Skip, type SmcFiboConfig, type Snapshot, type SwingBreak } from './types';

/**
 * The SMC Fibo OTE engine: one closed candle per `update`, structure first and then the setup machine, in the order
 * the design spec gives. Pure: no chart, no clock.
 */

/** How far back an extreme scan reaches. */
const MAX_LOOKBACK = 2_000;
const MAX_SR = 30;
const MAX_BLOCKS = 40;
const MAX_HISTORY = 100;

/**
 * The lowest low (`findLow`) or the highest high from `fromBar` to the last bar, with the other side of that
 * candle. A tie goes to the most recent bar.
 */
export function extremeSince(bars: readonly OHLCV[], fromBar: number, findLow: boolean): { price: number; other: number; bar: number } {
    const last = bars.length - 1;
    const start = Math.max(0, Math.min(fromBar, last), last - MAX_LOOKBACK);
    let best = last;
    for (let i = last - 1; i >= start; i--) {
        const better = findLow ? bars[i]!.low < bars[best]!.low : bars[i]!.high > bars[best]!.high;
        if (better) best = i;
    }
    const b = bars[best]!;
    return findLow ? { price: b.low, other: b.high, bar: best } : { price: b.high, other: b.low, bar: best };
}

/**
 * Whether an order block of the setup's direction overlaps the zone and/or an S/R level lies in it, per `mode`. The zone
 * may be given in either order; `tolerance` (price units) widens it on both sides.
 */
export function hasConfluence(
    mode: SmcFiboConfig['confluence'],
    dir: Dir,
    zone: readonly [number, number],
    tolerance: number,
    blocks: readonly Block[],
    sr: readonly number[],
): boolean {
    const top = Math.max(zone[0], zone[1]) + tolerance;
    const bottom = Math.min(zone[0], zone[1]) - tolerance;
    const ob = blocks.some((b) => b.dir === dir && b.top >= bottom && b.bottom <= top);
    const level = sr.some((p) => p >= bottom && p <= top);
    switch (mode) {
        case 'both': return ob && level;
        case 'ob': return ob;
        case 'sr': return level;
        case 'none': return true;
        default: return ob || level;
    }
}

/**
 * The setup machine for one bar (spec step 6); mutates `s`. A new extreme redraws the range in any state; a close past
 * the strong end cancels; `waiting` counts breaks against the pullback and checks a touch; `inZone` widens the sweep and
 * waits for an internal CHoCH inside `maxBars`. `signalled` and `cancelled` rest until the next extreme.
 */
export function advanceSetup(
    s: Setup,
    bar: { index: number; time: number; high: number; low: number; close: number },
    flags: BarFlags,
    ctx: { atr: number; cfg: SmcFiboConfig; confluence(a: number, b: number): boolean },
): EngineEvent[] {
    const { cfg } = ctx;
    const d = s.dir;
    const events: EngineEvent[] = [];
    if (d === 1 ? bar.high > s.extreme : bar.low < s.extreme) {
        s.extreme = d === 1 ? bar.high : bar.low;
        s.extremeBar = bar.index;
        s.state = 'waiting';
        s.breaks = 0;
        delete s.touchBar;
        delete s.sweep;
        return events;
    }
    if (s.state !== 'cancelled' && (d === 1 ? bar.close < s.anchor : bar.close > s.anchor)) {
        s.state = 'cancelled';
        return events;
    }
    const range = Math.abs(s.extreme - s.anchor);
    const at = (level: number): number => s.extreme - d * range * level;
    if (s.state === 'waiting') {
        if (d === 1 ? flags.inBearBreak : flags.inBullBreak) s.breaks += 1;
        const probe = cfg.touch === 'close' ? bar.close : d === 1 ? bar.low : bar.high;
        const entry = at(cfg.levels[cfg.entryLevel - 1]!);
        if (d === 1 ? probe <= entry : probe >= entry) {
            const structure = s.breaks >= cfg.minBreaks;
            const confluence = ctx.confluence(at(cfg.levels[0]), at(cfg.levels[2]));
            const sweep = d === 1 ? bar.low : bar.high;
            s.touchBar = bar.index;
            s.sweep = sweep;
            if (structure && confluence) {
                s.state = 'inZone';
            } else {
                s.state = 'cancelled';
                const missing: Skip['missing'] = [];
                if (!structure) missing.push('structure');
                if (!confluence) missing.push('confluence');
                events.push({ type: 'skip', skip: { bar: bar.index, time: bar.time, dir: d, price: sweep, missing, breaks: s.breaks } });
            }
        }
    } else if (s.state === 'inZone') {
        s.sweep = d === 1 ? Math.min(s.sweep!, bar.low) : Math.max(s.sweep!, bar.high);
        const choch = d === 1 ? flags.inBullChoch : flags.inBearChoch;
        const since = bar.index - s.touchBar!;
        if (choch && since <= cfg.maxBars) {
            s.state = 'signalled';
            events.push({
                type: 'signal',
                signal: {
                    bar: bar.index,
                    time: bar.time,
                    dir: d,
                    sl: s.sweep - d * cfg.slBufferAtr * ctx.atr,
                    tp1: s.extreme,
                    tp2: s.extreme + d * range * cfg.tp2Extension,
                },
            });
        } else if (since > cfg.maxBars) {
            s.state = 'cancelled';
        }
    }
    return events;
}

/** The latest pivot of one kind and side, and whether a close has broken it. */
interface Level {
    price: number;
    bar: number;
    done: boolean;
}

const push = <T>(list: T[], item: T, max: number): void => {
    list.push(item);
    if (list.length > max) list.shift();
};

export class SmcFiboEngine {
    readonly cfg: SmcFiboConfig;
    private readonly c: OHLCV[] = [];
    private atr: number | undefined;
    private trSum = 0;
    private trCount = 0;

    private swHi: Level | null = null;
    private swLo: Level | null = null;
    private inHi: Level | null = null;
    private inLo: Level | null = null;
    private swingTrend: 0 | 1 | -1 = 0;
    private internalTrend: 0 | 1 | -1 = 0;

    private readonly sr: number[] = [];
    private readonly blocks: Block[] = [];
    private readonly swingBreaks: SwingBreak[] = [];
    private readonly signals: Signal[] = [];
    private readonly skips: Skip[] = [];
    private setup: Setup | null = null;

    constructor(config: Partial<SmcFiboConfig> = {}) {
        this.cfg = { ...DEFAULT_CONFIG, ...config };
    }

    /** Feed the next closed candle; returns what happened on it. */
    update(bar: OHLCV): EngineEvent[] {
        const i = this.c.length;
        this.c.push(bar);
        this.updateAtr(bar, i);
        this.detectPivots(i);
        this.mitigateBlocks(bar.close);
        const broke = this.swingStructure(i, bar.close);
        const flags = this.internalStructure(bar.close);
        // A swing break starts a new range this bar; the machine waits for the ATR the tolerances are measured in.
        const atr = this.atr;
        if (!this.setup || broke || atr === undefined) return [];
        const setup = this.setup;
        const events = advanceSetup(setup, { index: i, time: bar.time, high: bar.high, low: bar.low, close: bar.close }, flags, {
            atr,
            cfg: this.cfg,
            confluence: (a, b) => hasConfluence(this.cfg.confluence, setup.dir, [a, b], this.cfg.toleranceAtr * atr, this.blocks, this.sr),
        });
        for (const e of events) {
            if (e.type === 'signal') push(this.signals, e.signal, MAX_HISTORY);
            else push(this.skips, e.skip, MAX_HISTORY);
        }
        return events;
    }

    snapshot(): Snapshot {
        return {
            bar: this.c.length - 1,
            atr: this.atr,
            setup: this.setup ? { ...this.setup } : null,
            signals: [...this.signals],
            skips: [...this.skips],
            swingBreaks: [...this.swingBreaks],
            blocks: this.blocks.map((b) => ({ ...b })),
        };
    }

    /** Wilder's ATR, seeded with the mean of the first `atrLen` true ranges. */
    private updateAtr(bar: OHLCV, i: number): void {
        const prev = i > 0 ? this.c[i - 1]!.close : undefined;
        const tr = prev === undefined ? bar.high - bar.low : Math.max(bar.high - bar.low, Math.abs(bar.high - prev), Math.abs(bar.low - prev));
        const n = Math.max(1, Math.floor(this.cfg.atrLen));
        if (this.atr === undefined) {
            this.trSum += tr;
            this.trCount += 1;
            if (this.trCount >= n) this.atr = this.trSum / n;
        } else {
            this.atr = (this.atr * (n - 1) + tr) / n;
        }
    }

    /** A pivot is known `length` bars after its own bar: test the bar that just became old enough. */
    private detectPivots(i: number): void {
        const swing = Math.max(1, Math.floor(this.cfg.swingLen));
        const internal = Math.max(1, Math.floor(this.cfg.internalLen));
        const sw = pivotAt(this.c, i - swing, swing);
        if (sw.high) {
            this.swHi = { price: this.c[i - swing]!.high, bar: i - swing, done: false };
            push(this.sr, this.swHi.price, MAX_SR);
        }
        if (sw.low) {
            this.swLo = { price: this.c[i - swing]!.low, bar: i - swing, done: false };
            push(this.sr, this.swLo.price, MAX_SR);
        }
        const inn = pivotAt(this.c, i - internal, internal);
        if (inn.high) this.inHi = { price: this.c[i - internal]!.high, bar: i - internal, done: false };
        if (inn.low) this.inLo = { price: this.c[i - internal]!.low, bar: i - internal, done: false };
    }

    private mitigateBlocks(close: number): void {
        for (let k = this.blocks.length - 1; k >= 0; k--) {
            const b = this.blocks[k]!;
            if (b.dir === 1 ? close < b.bottom : close > b.top) this.blocks.splice(k, 1);
        }
    }

    /** The candle with the lowest low (bullish) or highest high (bearish) since `fromBar`, as a block. */
    private addBlock(fromBar: number, dir: Dir): void {
        const e = extremeSince(this.c, fromBar, dir === 1);
        push(this.blocks, { dir, bar: e.bar, top: dir === 1 ? e.other : e.price, bottom: dir === 1 ? e.price : e.other }, MAX_BLOCKS);
    }

    /** A close beyond the latest unbroken swing pivot: a new range, replacing any setup. Returns whether one broke. */
    private swingStructure(i: number, close: number): boolean {
        let broke = false;
        if (this.swHi && !this.swHi.done && close > this.swHi.price) {
            broke = true;
            this.swHi.done = true;
            this.openRange(1, this.swHi, i, this.swingTrend === -1 ? 'CHoCH' : 'BOS');
            this.swingTrend = 1;
        }
        if (this.swLo && !this.swLo.done && close < this.swLo.price) {
            broke = true;
            this.swLo.done = true;
            this.openRange(-1, this.swLo, i, this.swingTrend === 1 ? 'CHoCH' : 'BOS');
            this.swingTrend = -1;
        }
        return broke;
    }

    private openRange(dir: Dir, pivot: Level, i: number, kind: SwingBreak['kind']): void {
        push(this.swingBreaks, { kind, dir, pivotBar: pivot.bar, pivotPrice: pivot.price, bar: i }, MAX_HISTORY);
        const strong = extremeSince(this.c, pivot.bar, dir === 1);
        const weak = extremeSince(this.c, strong.bar, dir !== 1);
        this.setup = { dir, state: 'waiting', anchor: strong.price, anchorBar: strong.bar, extreme: weak.price, extremeBar: weak.bar, breaks: 0 };
        this.addBlock(pivot.bar, dir);
    }

    /** A close beyond the latest unbroken internal pivot: a block, and a CHoCH when it reverses the internal trend. */
    private internalStructure(close: number): BarFlags {
        const flags: BarFlags = { inBullBreak: false, inBearBreak: false, inBullChoch: false, inBearChoch: false };
        if (this.inHi && !this.inHi.done && close > this.inHi.price) {
            this.inHi.done = true;
            flags.inBullBreak = true;
            flags.inBullChoch = this.internalTrend === -1;
            this.internalTrend = 1;
            this.addBlock(this.inHi.bar, 1);
        }
        if (this.inLo && !this.inLo.done && close < this.inLo.price) {
            this.inLo.done = true;
            flags.inBearBreak = true;
            flags.inBearChoch = this.internalTrend === 1;
            this.internalTrend = -1;
            this.addBlock(this.inLo.bar, -1);
        }
        return flags;
    }
}
