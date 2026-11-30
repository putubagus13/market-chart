import {
  DEFAULT_CONFIG,
  type Bias,
  type Candle,
  type Dir,
  type EngineEvent,
  type EngineSnapshot,
  type FVG,
  type LevelKind,
  type LiquidityLevel,
  type LiquidityPOIConfig,
  type POI,
  type ScoreBreakdown,
  type StructureBreak,
  type SweepEvent,
} from './types';

/** Swing tracker for one structure layer (swing or internal). */
interface StructState {
  len: number;
  hi?: { price: number; bar: number; crossed: boolean };
  lo?: { price: number; bar: number; crossed: boolean };
  trend: Bias;
}

const clonePoi = (p: POI): POI => ({ ...p, breakdown: { ...p.breakdown } });
const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
const DAY_MS = 86_400_000;
/** Monday-based week key (1970-01-01 was a Thursday). */
const weekKey = (t: number): number => Math.floor((Math.floor(t / DAY_MS) + 3) / 7);
const dayKey = (t: number): number => Math.floor(t / DAY_MS);

/**
 * Liquidity POI Score engine.
 *
 * Feed it closed candles in order with `update()`. Every decision uses only
 * data available at that bar's close, so output never repaints and can be used
 * as-is in ChartLab's backtest / replay.
 */
export class LiquidityPOIEngine {
  readonly cfg: LiquidityPOIConfig;

  private c: Candle[] = [];
  private atrArr: number[] = [];
  private kzArr: boolean[] = [];
  private prevClose?: number;

  private swing: StructState;
  private internal: StructState;

  private levels: LiquidityLevel[] = [];
  private pois: POI[] = [];
  private sweeps: SweepEvent[] = [];
  private breaks: StructureBreak[] = [];
  private fvgs: FVG[] = [];

  private period = {
    day: NaN,
    dayHi: -Infinity,
    dayLo: Infinity,
    week: NaN,
    weekHi: -Infinity,
    weekLo: Infinity,
  };

  private nextId = 1;
  private events: EngineEvent[] = [];

  constructor(config: Partial<LiquidityPOIConfig> = {}) {
    this.cfg = { ...DEFAULT_CONFIG, ...config };
    this.swing = { len: this.cfg.swingLen, trend: 0 };
    this.internal = { len: this.cfg.internalLen, trend: 0 };
  }

  /** Current bar index (last processed candle). */
  get bar(): number {
    return this.c.length - 1;
  }

  get swingTrend(): Bias {
    return this.swing.trend;
  }

  /** Process one closed candle. Returns the events it produced. */
  update(candle: Candle): EngineEvent[] {
    this.events = [];
    this.c.push(candle);
    const i = this.bar;

    this.updateAtr(candle);
    this.kzArr.push(this.inKillzone(candle.time));
    const atr = this.atrArr[i]!;

    if (this.cfg.usePeriodLevels) this.updatePeriodLevels(candle, i);

    // 1. pivots → liquidity levels (known only after `len` bars: no lookahead)
    const ip = this.pivotsAt(this.internal.len);
    const sp = this.pivotsAt(this.swing.len);
    if (sp.high) this.addPivotLevel(sp.high.price, 1, sp.high.bar, 3, i, atr);
    if (sp.low) this.addPivotLevel(sp.low.price, -1, sp.low.bar, 3, i, atr);
    if (ip.high) this.addPivotLevel(ip.high.price, 1, ip.high.bar, 1, i, atr);
    if (ip.low) this.addPivotLevel(ip.low.price, -1, ip.low.bar, 1, i, atr);

    // 2. liquidity events on existing levels
    this.processLevels(candle, i, atr);

    // 3. FVG at this bar (candles i-2, i-1, i)
    this.detectFvg(i, atr);

    // 4. structure breaks (swing first so it wins over internal on the same OB)
    const sb = this.stepStruct(this.swing, sp, candle.close, i, 'swing');
    const ib = this.stepStruct(this.internal, ip, candle.close, i, 'internal');
    if (sb) this.tryCreatePoi(sb, i, atr);
    if (ib) this.tryCreatePoi(ib, i, atr);

    // 5. POI lifecycle + inducement tracking
    this.processPois(candle, i, atr, ip.low?.price, ip.high?.price);

    this.prevClose = candle.close;
    return this.events;
  }

  /** Batch helper. */
  run(candles: Candle[]): EngineEvent[] {
    const all: EngineEvent[] = [];
    for (const k of candles) all.push(...this.update(k));
    return all;
  }

  snapshot(): EngineSnapshot {
    const dr = this.dealingRange();
    return {
      bar: this.bar,
      atr: this.atrArr[this.bar] ?? 0,
      swingTrend: this.swing.trend,
      internalTrend: this.internal.trend,
      dealingRange: dr ? { ...dr, equilibrium: (dr.high + dr.low) / 2 } : undefined,
      levels: this.levels.map((l) => ({ ...l })),
      pois: this.pois.map(clonePoi),
      sweeps: [...this.sweeps],
      breaks: [...this.breaks],
      fvgs: [...this.fvgs],
    };
  }

  // ───────────────────────────── indicators ─────────────────────────────

  private updateAtr(k: Candle): void {
    const tr =
      this.prevClose === undefined
        ? k.high - k.low
        : Math.max(k.high - k.low, Math.abs(k.high - this.prevClose), Math.abs(k.low - this.prevClose));
    const n = this.cfg.atrLen;
    const i = this.c.length - 1;
    if (i === 0) this.atrArr.push(tr);
    else {
      const prev = this.atrArr[i - 1]!;
      // SMA seed for the first n bars, Wilder RMA afterwards
      this.atrArr.push(i < n ? (prev * i + tr) / (i + 1) : (prev * (n - 1) + tr) / n);
    }
  }

  private inKillzone(time: number): boolean {
    if (this.cfg.killzonesUtc.length === 0) return false;
    const h = new Date(time).getUTCHours();
    return this.cfg.killzonesUtc.some(([s, e]) => h >= s && h < e);
  }

  /** Pivot confirmed at the current bar for a given length (pivot bar = i - len). */
  private pivotsAt(len: number): { high?: { price: number; bar: number }; low?: { price: number; bar: number } } {
    const i = this.bar;
    const p = i - len;
    if (p - len < 0) return {};
    const c = this.c;
    const ph = c[p]!.high;
    const pl = c[p]!.low;
    let isH = true;
    let isL = true;
    for (let k = p - len; k <= i && (isH || isL); k++) {
      if (k === p) continue;
      // left side strict, right side non-strict tie-break → one pivot per plateau
      if (k < p ? c[k]!.high >= ph : c[k]!.high > ph) isH = false;
      if (k < p ? c[k]!.low <= pl : c[k]!.low < pl) isL = false;
    }
    return {
      high: isH ? { price: ph, bar: p } : undefined,
      low: isL ? { price: pl, bar: p } : undefined,
    };
  }

  // ───────────────────────────── liquidity ─────────────────────────────

  private addLevel(price: number, side: Dir, rank: 1 | 2 | 3, kind: LevelKind, originBar: number, bornBar: number): void {
    this.levels.push({
      id: this.nextId++,
      price,
      side,
      rank,
      kind,
      originBar,
      bornBar,
      touches: 1,
      state: 'active',
    });
    if (this.levels.length > this.cfg.maxLevels) {
      const idx = this.levels.findIndex((l) => l.state !== 'active' && l.state !== 'pending_break');
      this.levels.splice(idx >= 0 ? idx : 0, 1);
    }
  }

  private addPivotLevel(price: number, side: Dir, pivotBar: number, rank: 1 | 3, i: number, atr: number): void {
    // same pivot seen again by the other layer → upgrade only
    const same = this.levels.find((l) => l.originBar === pivotBar && l.side === side && l.kind !== 'PDH' && l.kind !== 'PDL' && l.kind !== 'PWH' && l.kind !== 'PWL');
    if (same) {
      if (rank > same.rank) same.rank = rank;
      if (rank === 3 && same.kind === 'INT') same.kind = 'SWING';
      return;
    }
    // equal highs / lows: an untaken level within tolerance → merge into an EQ pool
    const tol = this.cfg.eqTolAtr * atr;
    for (let k = this.levels.length - 1; k >= 0; k--) {
      const l = this.levels[k]!;
      if (l.side !== side || l.state !== 'active') continue;
      if (l.kind !== 'INT' && l.kind !== 'SWING' && l.kind !== 'EQ') continue;
      if (Math.abs(l.price - price) <= tol) {
        l.touches += 1;
        l.kind = 'EQ';
        l.rank = 3;
        l.price = side === 1 ? Math.max(l.price, price) : Math.min(l.price, price);
        return;
      }
    }
    this.addLevel(price, side, rank, rank === 3 ? 'SWING' : 'INT', pivotBar, i);
  }

  private updatePeriodLevels(k: Candle, i: number): void {
    const p = this.period;
    const d = dayKey(k.time);
    const w = weekKey(k.time);
    if (d !== p.day) {
      if (!Number.isNaN(p.day)) {
        this.addLevel(p.dayHi, 1, 2, 'PDH', i - 1, i);
        this.addLevel(p.dayLo, -1, 2, 'PDL', i - 1, i);
      }
      p.day = d;
      p.dayHi = -Infinity;
      p.dayLo = Infinity;
    }
    if (w !== p.week) {
      if (!Number.isNaN(p.week)) {
        this.addLevel(p.weekHi, 1, 3, 'PWH', i - 1, i);
        this.addLevel(p.weekLo, -1, 3, 'PWL', i - 1, i);
      }
      p.week = w;
      p.weekHi = -Infinity;
      p.weekLo = Infinity;
    }
    p.dayHi = Math.max(p.dayHi, k.high);
    p.dayLo = Math.min(p.dayLo, k.low);
    p.weekHi = Math.max(p.weekHi, k.high);
    p.weekLo = Math.min(p.weekLo, k.low);
  }

  private processLevels(k: Candle, i: number, atr: number): void {
    const pen = this.cfg.minSweepPenAtr * atr;
    for (const l of this.levels) {
      if (l.bornBar >= i) continue; // created this bar → judge from next bar
      if (l.state === 'active' && i - l.bornBar > this.cfg.maxLevelAge) {
        l.state = 'expired';
        continue;
      }
      const beyond = l.side === 1 ? k.high > l.price : k.low < l.price;
      const closedBeyond = l.side === 1 ? k.close > l.price : k.close < l.price;
      const ext = l.side === 1 ? k.high : k.low;

      if (l.state === 'active') {
        if (!beyond) continue;
        if (!closedBeyond) {
          if (Math.abs(ext - l.price) >= pen) this.recordSweep(l, i, 'wick', ext);
        } else {
          l.state = 'pending_break';
          l.resolvedBar = i;
          l.extreme = ext;
        }
      } else if (l.state === 'pending_break') {
        l.extreme = l.side === 1 ? Math.max(l.extreme ?? ext, k.high) : Math.min(l.extreme ?? ext, k.low);
        if (!closedBeyond) this.recordSweep(l, i, 'retest', l.extreme);
        else if (i - (l.resolvedBar ?? i) >= this.cfg.sweepRetestBars) {
          l.state = 'broken';
          this.events.push({ type: 'level_broken', bar: i, level: { ...l } });
        }
      }
    }
  }

  private recordSweep(l: LiquidityLevel, i: number, kind: 'wick' | 'retest', extreme: number): void {
    l.state = 'swept';
    l.resolvedBar = i;
    l.extreme = extreme;
    const s: SweepEvent = { levelId: l.id, side: l.side, rank: l.rank, kind, bar: i, levelPrice: l.price, extreme };
    this.sweeps.push(s);
    if (this.sweeps.length > 300) this.sweeps.shift();
    this.events.push({ type: 'sweep', bar: i, sweep: s });
  }

  private detectFvg(i: number, atr: number): void {
    if (i < 2) return;
    const a = this.c[i - 2]!;
    const b = this.c[i]!;
    const min = this.cfg.minFvgAtr * atr;
    if (b.low - a.high >= min) this.fvgs.push({ dir: 1, top: b.low, bottom: a.high, bar: i - 1 });
    else if (a.low - b.high >= min) this.fvgs.push({ dir: -1, top: a.low, bottom: b.high, bar: i - 1 });
    if (this.fvgs.length > 300) this.fvgs.shift();
  }

  // ───────────────────────────── structure ─────────────────────────────

  private stepStruct(
    s: StructState,
    piv: { high?: { price: number; bar: number }; low?: { price: number; bar: number } },
    close: number,
    i: number,
    layer: 'swing' | 'internal',
  ): StructureBreak | undefined {
    if (piv.high) s.hi = { ...piv.high, crossed: false };
    if (piv.low) s.lo = { ...piv.low, crossed: false };
    let brk: StructureBreak | undefined;
    if (s.hi && !s.hi.crossed && close > s.hi.price) {
      brk = { layer, type: s.trend === -1 ? 'CHoCH' : 'BOS', dir: 1, bar: i, level: s.hi.price, pivotBar: s.hi.bar };
      s.trend = 1;
      s.hi.crossed = true;
    } else if (s.lo && !s.lo.crossed && close < s.lo.price) {
      brk = { layer, type: s.trend === 1 ? 'CHoCH' : 'BOS', dir: -1, bar: i, level: s.lo.price, pivotBar: s.lo.bar };
      s.trend = -1;
      s.lo.crossed = true;
    }
    if (brk) {
      this.breaks.push(brk);
      if (this.breaks.length > 300) this.breaks.shift();
      this.events.push({ type: 'structure', bar: i, brk });
    }
    return brk;
  }

  private dealingRange(): { high: number; low: number } | undefined {
    const { hi, lo } = this.swing;
    if (!hi || !lo || hi.price <= lo.price) return undefined;
    return { high: hi.price, low: lo.price };
  }

  // ───────────────────────────── POI ─────────────────────────────

  private tryCreatePoi(brk: StructureBreak, i: number, atr: number): void {
    const cfg = this.cfg;
    const dir = brk.dir;
    const c = this.c;
    const win = Math.min(cfg.bosWindowBars, i);

    // leg origin = most extreme bar against the break inside the window
    let origin = i;
    for (let k = i; k >= i - win; k--) {
      if (dir === 1 ? c[k]!.low < c[origin]!.low : c[k]!.high > c[origin]!.high) origin = k;
    }
    if (origin === i) return;

    // OB = last opposite candle at or just before the origin
    let ob = origin;
    for (let k = origin; k >= Math.max(0, origin - 3); k--) {
      const opp = dir === 1 ? c[k]!.close < c[k]!.open : c[k]!.close > c[k]!.open;
      if (opp) {
        ob = k;
        break;
      }
    }
    if (this.pois.some((p) => p.obBar === ob && p.dir === dir)) return;

    const obC = c[ob]!;
    const top = cfg.obUseBody ? Math.max(obC.open, obC.close) : obC.high;
    const bottom = cfg.obUseBody ? Math.min(obC.open, obC.close) : obC.low;

    // displacement + FVG inside the impulse leg (ob+1 … i)
    let maxRatio = 0;
    let dispBar = -1;
    let hasDisp = false;
    for (let k = ob + 1; k <= i; k++) {
      const x = c[k]!;
      const rng = x.high - x.low;
      const a = this.atrArr[k]!;
      const dirOk = dir === 1 ? x.close > x.open : x.close < x.open;
      if (!dirOk || a <= 0 || rng <= 0) continue;
      const r = rng / a;
      if (r > maxRatio) {
        maxRatio = r;
        dispBar = k;
      }
      if (r >= cfg.dispRangeAtr && Math.abs(x.close - x.open) >= cfg.dispBodyRatio * rng) hasDisp = true;
    }
    const hasFvg = this.fvgs.some((f) => f.dir === dir && f.bar >= ob + 1 && f.bar <= i);
    if (!hasDisp && !hasFvg) return; // no institutional footprint → not a POI

    // sweep of opposite liquidity around the origin
    let sweptRank: 0 | 1 | 2 | 3 = 0;
    for (const s of this.sweeps) {
      if (s.side === -dir && s.bar >= origin - 3 && s.bar <= origin + 3 && s.rank > sweptRank) sweptRank = s.rank;
    }

    const bd: ScoreBreakdown = {
      sweep: sweptRank === 3 ? 20 : sweptRank === 2 ? 15 : sweptRank === 1 ? 10 : 0,
      displacement: Math.round(clamp01((maxRatio - 1) / 1.5) * 15 * 10) / 10,
      structure: brk.layer === 'swing' ? (brk.type === 'CHoCH' ? 15 : 11.25) : 7.5,
      fvg: hasFvg ? 10 : 0,
      premiumDiscount: this.pdPoints(dir, (top + bottom) / 2),
      htf: this.htfPoints(dir, c[i]!.time),
      freshness: 5,
      inducement: 0,
      room: 0,
      session: dispBar >= 0 && this.kzArr[dispBar] ? 5 : 0,
    };

    // room to the nearest opposite liquidity target
    const entry = dir === 1 ? top : bottom;
    const stop = dir === 1 ? bottom - 0.1 * atr : top + 0.1 * atr;
    let target: number | undefined;
    for (const l of this.levels) {
      if (l.state !== 'active' || l.side !== dir) continue;
      if (dir === 1 ? l.price > entry : l.price < entry) {
        if (target === undefined || (dir === 1 ? l.price < target : l.price > target)) target = l.price;
      }
    }
    const risk = Math.abs(entry - stop);
    const rr = target !== undefined && risk > 0 ? Math.abs(target - entry) / risk : undefined;
    if (rr !== undefined && rr >= 2) bd.room = 5;

    const poi: POI = {
      id: this.nextId++,
      kind: 'OB',
      dir,
      top,
      bottom,
      obBar: ob,
      bornBar: i,
      state: 'fresh',
      touches: 0,
      hasFvg,
      sweptRank,
      breakType: brk.type,
      breakLayer: brk.layer,
      idmSwept: false,
      target,
      rr,
      breakdown: bd,
      score: 0,
      tier: 'C',
      visible: false,
    };
    this.rescore(poi);
    this.pois.push(poi);
    if (this.pois.length > cfg.maxPois) {
      const idx = this.pois.findIndex((p) => p.state === 'invalidated' || p.state === 'expired');
      this.pois.splice(idx >= 0 ? idx : 0, 1);
    }
    this.events.push({ type: 'poi_created', bar: i, poi: clonePoi(poi) });
  }

  private pdPoints(dir: Dir, mid: number): number {
    const dr = this.dealingRange();
    if (!dr) return 0;
    const span = dr.high - dr.low;
    // depth = how far into the "cheap" side for this direction (0 = worst edge, 1 = best edge)
    const depth = dir === 1 ? (dr.high - mid) / span : (mid - dr.low) / span;
    if (depth <= 0.5) return 0;
    return depth >= 0.618 && depth <= 0.786 ? 10 : 7; // discount/premium + OTE bonus
  }

  private htfPoints(dir: Dir, time: number): number {
    if (this.cfg.htfBiasAt) return this.cfg.htfBiasAt(time) === dir ? 10 : 0;
    return this.swing.trend === dir ? 5 : 0; // fallback: same-TF swing trend, half weight
  }

  private rescore(p: POI): void {
    const b = p.breakdown;
    // first tap is still a "fresh" entry; points drop from the second visit on
    b.freshness = p.touches <= 1 ? 5 : p.touches === 2 ? 2 : 0;
    b.inducement = p.idmSwept ? 5 : 0;
    const total =
      b.sweep + b.displacement + b.structure + b.fvg + b.premiumDiscount + b.htf + b.freshness + b.inducement + b.room + b.session;
    p.score = Math.round(total);
    p.tier = p.score >= 80 ? 'A' : p.score >= this.cfg.scoreThreshold ? 'B' : 'C';
    p.visible = p.score >= this.cfg.scoreThreshold && (p.state === 'fresh' || p.state === 'tapped' || p.state === 'mitigated');
  }

  private processPois(k: Candle, i: number, _atr: number, newIntLow?: number, newIntHigh?: number): void {
    const prev = this.c[i - 1];
    for (const p of this.pois) {
      if (p.bornBar >= i || p.state === 'invalidated' || p.state === 'expired') continue;
      const mid = (p.top + p.bottom) / 2;

      // invalidation: close beyond the far edge
      if (p.dir === 1 ? k.close < p.bottom : k.close > p.top) {
        p.state = 'invalidated';
        p.resolvedBar = i;
        this.rescore(p);
        this.events.push({ type: 'poi_invalidated', bar: i, poi: clonePoi(p) });
        continue;
      }

      // inducement: first internal pivot between price and a still-fresh zone
      if (p.state === 'fresh') {
        if (p.idmPrice === undefined) {
          if (p.dir === 1 && newIntLow !== undefined && newIntLow > p.top) p.idmPrice = newIntLow;
          if (p.dir === -1 && newIntHigh !== undefined && newIntHigh < p.bottom) p.idmPrice = newIntHigh;
        } else if (!p.idmSwept && (p.dir === 1 ? k.low < p.idmPrice : k.high > p.idmPrice)) {
          p.idmSwept = true;
        }
      }

      // touches
      const inside = p.dir === 1 ? k.low <= p.top : k.high >= p.bottom;
      const wasOutside = prev ? (p.dir === 1 ? prev.low > p.top : prev.high < p.bottom) : true;
      if (inside) {
        if (wasOutside || p.touches === 0) {
          p.touches += 1;
          if (p.state === 'fresh') {
            p.state = 'tapped';
            this.rescore(p);
            this.events.push({ type: 'poi_tapped', bar: i, poi: clonePoi(p) });
          }
        }
        if (p.dir === 1 ? k.low <= mid : k.high >= mid) p.state = 'mitigated';
      } else if (p.state === 'fresh' && i - p.bornBar > this.cfg.maxZoneAge) {
        p.state = 'expired';
        p.resolvedBar = i;
      }
      this.rescore(p);
    }
  }
}

/**
 * Build an HTF bias lookup from higher-timeframe candles without lookahead:
 * at LTF time `t` it returns the swing trend of the last HTF bar that had
 * already closed by the end of the LTF bar.
 */
export function createHtfBias(
  htfCandles: Candle[],
  htfIntervalMs: number,
  ltfIntervalMs: number,
  config: Partial<LiquidityPOIConfig> = { swingLen: 10, internalLen: 3 },
): (time: number) => Bias {
  const eng = new LiquidityPOIEngine({ ...config, usePeriodLevels: false, htfBiasAt: undefined });
  const closes: number[] = [];
  const trends: Bias[] = [];
  for (const k of htfCandles) {
    eng.update(k);
    closes.push(k.time + htfIntervalMs);
    trends.push(eng.swingTrend);
  }
  return (time: number): Bias => {
    const t = time + ltfIntervalMs;
    let lo = 0;
    let hi = closes.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (closes[m]! <= t) {
        ans = m;
        lo = m + 1;
      } else hi = m - 1;
    }
    return ans >= 0 ? trends[ans]! : 0;
  };
}
