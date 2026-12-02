import type { Dir } from '../classics/smc-core';

export type { Dir };

/** Everything the SMC Fibo OTE engine reads, apart from the candles. */
export interface SmcFiboConfig {
    /** Pivot length of the external (swing) structure. */
    swingLen: number;
    /** Pivot length of the internal structure. */
    internalLen: number;
    atrLen: number;
    /** The three entry levels, as shares of the range measured from its far end (level 0). */
    levels: [number, number, number];
    /** Which level price has to reach (1, 2 or 3 = the first, second or third of `levels`). */
    entryLevel: 1 | 2 | 3;
    /** A touch is the wick reaching the level, or only a close. */
    touch: 'wick' | 'close';
    /** What must sit in the zone between levels 1 and 3. */
    confluence: 'either' | 'both' | 'ob' | 'sr' | 'none';
    /** Tolerance around the zone for order blocks and S/R levels, in ATRs. */
    toleranceAtr: number;
    /** Internal breaks against the pullback needed before the zone is touched. */
    minBreaks: number;
    /** Bars after the touch an internal CHoCH may take to confirm. */
    maxBars: number;
    slBufferAtr: number;
    /** TP2 sits this share of the range beyond level 0. */
    tp2Extension: number;
}

export const DEFAULT_CONFIG: SmcFiboConfig = {
    swingLen: 50,
    internalLen: 5,
    atrLen: 14,
    levels: [0.618, 0.705, 0.786],
    entryLevel: 1,
    touch: 'wick',
    confluence: 'either',
    toleranceAtr: 0.25,
    minBreaks: 2,
    maxBars: 30,
    slBufferAtr: 0.1,
    tp2Extension: 0.27,
};

export type SetupState = 'waiting' | 'inZone' | 'signalled' | 'cancelled';

/** The range a long (1) or short (-1) setup is drawn on, and where it stands. */
export interface Setup {
    dir: Dir;
    state: SetupState;
    /** The strong end of the range (level 1.0). */
    anchor: number;
    anchorBar: number;
    /** The weak end (level 0): the extreme the range has reached. */
    extreme: number;
    extremeBar: number;
    /** Internal breaks against the pullback so far. */
    breaks: number;
    /** The bar that touched the entry level, once it did. */
    touchBar?: number;
    /** The furthest price against the setup since the touch (the stop goes beyond it). */
    sweep?: number;
}

export interface Signal {
    bar: number;
    time: number;
    dir: Dir;
    sl: number;
    tp1: number;
    tp2: number;
}

/** A touch that did not meet the conditions. */
export interface Skip {
    bar: number;
    time: number;
    dir: Dir;
    price: number;
    missing: Array<'structure' | 'confluence'>;
    breaks: number;
}

export interface SwingBreak {
    kind: 'BOS' | 'CHoCH';
    dir: Dir;
    pivotBar: number;
    pivotPrice: number;
    bar: number;
}

/** An order block: the candle zone a structure break left behind. */
export interface Block {
    dir: Dir;
    bar: number;
    top: number;
    bottom: number;
}

export type EngineEvent = { type: 'signal'; signal: Signal } | { type: 'skip'; skip: Skip };

/** What the internal structure did on one bar. */
export interface BarFlags {
    inBullBreak: boolean;
    inBearBreak: boolean;
    inBullChoch: boolean;
    inBearChoch: boolean;
}

export interface Snapshot {
    /** The last bar the engine saw (-1 before the first). */
    bar: number;
    atr: number | undefined;
    setup: Setup | null;
    signals: Signal[];
    skips: Skip[];
    swingBreaks: SwingBreak[];
    blocks: Block[];
}
