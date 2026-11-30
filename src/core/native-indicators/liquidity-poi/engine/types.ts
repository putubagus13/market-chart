/** Closed OHLC candle. `time` = bar open time in ms (UTC). */
export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

/** 1 = bullish / buy side, -1 = bearish / sell side, 0 = undefined. */
export type Dir = 1 | -1;
export type Bias = 1 | -1 | 0;

export interface LiquidityPOIConfig {
  /** Swing (external) structure pivot length. */
  swingLen: number;
  /** Internal structure pivot length. */
  internalLen: number;
  atrLen: number;
  /** Two pivots are "equal" when within this many ATR. */
  eqTolAtr: number;
  /** Minimum wick penetration beyond a level to count a wick sweep (ATR). */
  minSweepPenAtr: number;
  /** Bars a close-through may take to come back before it counts as a run (break). */
  sweepRetestBars: number;
  /** Displacement candle: range >= dispRangeAtr * ATR ... */
  dispRangeAtr: number;
  /** ... and body >= dispBodyRatio * range. */
  dispBodyRatio: number;
  /** How many bars back from the structure break to search for the leg origin / OB. */
  bosWindowBars: number;
  /** Minimum FVG size (ATR). */
  minFvgAtr: number;
  /** Bars after which an untouched POI expires. */
  maxZoneAge: number;
  /** Bars after which an untaken liquidity level expires. */
  maxLevelAge: number;
  /** POIs below this score are kept internally but flagged hidden. */
  scoreThreshold: number;
  /** OB zone uses candle body instead of full range. */
  obUseBody: boolean;
  /** Include previous day / week highs & lows as liquidity. */
  usePeriodLevels: boolean;
  /** Killzones in UTC hours [start, end). Empty array disables the session factor. */
  killzonesUtc: Array<[number, number]>;
  /** Optional higher-timeframe bias lookup, called with the bar's open time. */
  htfBiasAt?: (time: number) => Bias;
  /** Max objects kept in memory. */
  maxLevels: number;
  maxPois: number;
}

export const DEFAULT_CONFIG: LiquidityPOIConfig = {
  swingLen: 50,
  internalLen: 5,
  atrLen: 14,
  eqTolAtr: 0.1,
  minSweepPenAtr: 0.1,
  sweepRetestBars: 3,
  dispRangeAtr: 1.5,
  dispBodyRatio: 0.6,
  bosWindowBars: 15,
  minFvgAtr: 0.2,
  maxZoneAge: 500,
  maxLevelAge: 1000,
  scoreThreshold: 60,
  obUseBody: false,
  usePeriodLevels: true,
  killzonesUtc: [
    [7, 10], // London
    [12, 15], // New York
  ],
  maxLevels: 150,
  maxPois: 100,
};

export type LevelKind = 'INT' | 'SWING' | 'EQ' | 'PDH' | 'PDL' | 'PWH' | 'PWL';
export type LevelState = 'active' | 'pending_break' | 'swept' | 'broken' | 'expired';

export interface LiquidityLevel {
  id: number;
  price: number;
  /** 1 = buy-side liquidity (above highs), -1 = sell-side (below lows). */
  side: Dir;
  /** 1 minor, 2 period (PDH/PDL), 3 major (swing, EQ, PWH/PWL). */
  rank: 1 | 2 | 3;
  kind: LevelKind;
  /** Bar index where the level originates (pivot bar). */
  originBar: number;
  /** Bar index where the level became known (no lookahead). */
  bornBar: number;
  touches: number;
  state: LevelState;
  /** Bar where it was swept / broken. */
  resolvedBar?: number;
  /** Most extreme price reached while taking the level. */
  extreme?: number;
}

export type SweepKind = 'wick' | 'retest';

export interface SweepEvent {
  levelId: number;
  /** Side of the level taken: 1 = BSL swept (bearish implication), -1 = SSL swept (bullish). */
  side: Dir;
  rank: 1 | 2 | 3;
  kind: SweepKind;
  bar: number;
  levelPrice: number;
  /** Wick extreme — the far edge of the sweep area. */
  extreme: number;
}

export type BreakType = 'BOS' | 'CHoCH';

export interface StructureBreak {
  layer: 'swing' | 'internal';
  type: BreakType;
  dir: Dir;
  bar: number;
  level: number;
  pivotBar: number;
}

export interface FVG {
  dir: Dir;
  top: number;
  bottom: number;
  /** Middle (displacement) candle index. */
  bar: number;
}

export type POIState = 'fresh' | 'tapped' | 'mitigated' | 'invalidated' | 'expired';

export interface ScoreBreakdown {
  sweep: number; // max 20
  displacement: number; // max 15
  structure: number; // max 15
  fvg: number; // max 10
  premiumDiscount: number; // max 10
  htf: number; // max 10
  freshness: number; // max 5
  inducement: number; // max 5
  room: number; // max 5
  session: number; // max 5
}

export interface POI {
  id: number;
  kind: 'OB';
  dir: Dir;
  top: number;
  bottom: number;
  /** Order-block candle index. */
  obBar: number;
  /** Bar where the POI became known (the structure-break bar). */
  bornBar: number;
  state: POIState;
  touches: number;
  hasFvg: boolean;
  sweptRank: 0 | 1 | 2 | 3;
  breakType: BreakType;
  breakLayer: 'swing' | 'internal';
  /** Inducement: first internal pivot formed between price and the zone after birth. */
  idmPrice?: number;
  idmSwept: boolean;
  /** Nearest opposite liquidity target at birth, if any. */
  target?: number;
  rr?: number;
  breakdown: ScoreBreakdown;
  score: number;
  tier: 'A' | 'B' | 'C';
  visible: boolean;
  resolvedBar?: number;
}

export type EngineEvent =
  | { type: 'sweep'; bar: number; sweep: SweepEvent }
  | { type: 'level_broken'; bar: number; level: LiquidityLevel }
  | { type: 'structure'; bar: number; brk: StructureBreak }
  | { type: 'poi_created'; bar: number; poi: POI }
  | { type: 'poi_tapped'; bar: number; poi: POI }
  | { type: 'poi_invalidated'; bar: number; poi: POI };

export interface EngineSnapshot {
  bar: number;
  atr: number;
  swingTrend: Bias;
  internalTrend: Bias;
  dealingRange?: { high: number; low: number; equilibrium: number };
  levels: LiquidityLevel[];
  pois: POI[];
  sweeps: SweepEvent[];
  breaks: StructureBreak[];
  fvgs: FVG[];
}
