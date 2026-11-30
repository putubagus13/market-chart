# Smart Money Concepts Indicator Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A native "Smart Money Concepts" classic indicator: market structure (BOS/CHoCH, internal and swing), strong/weak highs and lows, order blocks, fair value gaps, equal highs/lows and premium/discount zones.

**Architecture:** The detection lives in a pure module (`smc-core.ts`) of small functions over `OHLCV[]` that return plain records (pivots, breaks, blocks, gaps, levels, range). The catalog entry (`smc.ts`) turns those records into lines, boxes and labels through the classic adapter, which gains those three drawing kinds. Everything is testable without a chart.

**Tech Stack:** TypeScript, Vitest, the classic-indicator adapter in `src/core/native-indicators/classics/`.

**Spec:** `docs/superpowers/specs/2026-11-30-smart-money-concepts-design.md`

## Global Constraints

- No third-party code, text or names: everything is written from the spec's definitions. The repo is Apache-2.0.
- Everything in the repo is English; never name other charting products (AGENTS.md).
- Every input title, tooltip, group and option goes through `msg('indicator.smc.…', 'English')`; run `npm run i18n:extract`; add Indonesian translations for every new key to `src/locales/id.json`.
- Type `smc`, title "Smart Money Concepts", short title "SMC", `overlay: true`.
- Swing N default 50 (10–200), internal N default 5 (2–50); order blocks per kind default 5 (1–20); equal-level pivot N default 3 (1–20) and threshold default 0.1 × ATR(14) (0–1); FVG minimum default 0.1 × ATR(14) (0–5).
- Zones: premium = top 25% of the current swing range, discount = bottom 25%, equilibrium = 48–52%.
- Defaults on: internal and swing structure, internal order blocks, equal highs/lows, strong/weak. Off: swing order blocks, FVG, zones, HH/LL labels.
- At most the latest 100 structure breaks per kind are drawn.
- Gate per task: `npm run typecheck`, `npm run lint`, `npm run test`, `npm run build`. Present, don't commit: commits only after the user approves (AGENTS.md).

## Review Focus

1. **Too few bars** (a new listing, a 1M chart with 20 bars, fewer bars than the swing length) — no pivots, no drawings, no throw, no NaN (Task 2, Task 6).
2. **Flat or repeated highs/lows** (several bars with the same high) — one pivot, not none or several (Task 2).
3. **A break on the very last (forming) bar** — the break and its order block appear; a later bar that undoes it on the next compute must not leave a stale drawing (Task 2, Task 6).
4. **A gap or block mitigated on the same bar it forms** — it never shows (Task 3, Task 4).
5. **All features on, long history (5,000 bars)** — compute stays fast (well under 100 ms) and the drawing counts stay bounded (Task 6).

---

## File Structure

| File | Responsibility |
|---|---|
| `src/core/native-indicators/classics/define.ts` | `ClassicOutput` gains `lines`, `boxes`, `labels` (keyed); the adapter emits them with stable ids. |
| `src/core/native-indicators/classics/smc-core.ts` (new) | Pure detection: pivots, structure breaks, order blocks, fair value gaps, equal levels, current range. |
| `src/core/native-indicators/classics/smc.ts` (new) | The catalog entry: inputs, compute turning records into drawings. Exports `smcSpecs`. |
| `src/core/native-indicators/classics/index.ts` | Registers `smcSpecs`. |
| `src/core/native-indicators/classics/labels.ts` | New groups and options in `CLASSIC_INPUT_LABELS`. |
| `test/smc-core.test.ts` (new), `test/smc-indicator.test.ts` (new), `test/classic-indicators.test.ts` | Tests. |

---

### Task 1: The classic adapter draws lines, boxes and labels

**Files:**
- Modify: `src/core/native-indicators/classics/define.ts` (`ClassicOutput`, the emit near the polylines mapping)
- Test: `test/classic-indicators.test.ts`

**Interfaces:**
- Produces, on `ClassicOutput`:
  - `lines?: Array<Omit<DrawingLine, 'id' | 'paneId'> & { key: string }>`
  - `boxes?: Array<Omit<DrawingBox, 'id' | 'paneId'> & { key: string }>`
  - `labels?: Array<Omit<DrawingLabel, 'id' | 'paneId'> & { key: string }>`
  - Emitted like polylines: `id = stableSeriesId({ instanceId, kind: 'line' | 'box' | 'label', title: key, ordinal })`, `paneId: ''`.

- [ ] **Step 1: Write the failing test** `'passes lines, boxes and labels through with stable ids'` — a throwaway spec whose compute returns one of each (keys `'l'`, `'b'`, `'t'`); run it through `classicDescriptor(spec)` with the file's existing fake context; assert the emission has `lines[0].x1`, `boxes[0].top`, `labels[0].text` as given, `paneId === ''`, ids non-empty and identical across two computes.
- [ ] **Step 2: Run** `npx vitest run test/classic-indicators.test.ts` — Expected: FAIL (emission has no `lines`).
- [ ] **Step 3: Implement** the three mappings next to `polylines`; include them in `this.ctx.emit({ … })`.
- [ ] **Step 4: Run** the file — Expected: PASS.
- [ ] **Step 5: Commit** (after approval): "Let classic indicators draw lines, boxes and labels".

---

### Task 2: Pivots and structure breaks

**Files:**
- Create: `src/core/native-indicators/classics/smc-core.ts`
- Test: `test/smc-core.test.ts`

**Interfaces:**
- Produces:
  - `export type Dir = 1 | -1;`
  - `export interface Pivot { kind: 'high' | 'low'; index: number; time: number; price: number; confirmedAt: number }`
  - `export function findPivots(bars: readonly OHLCV[], length: number): Pivot[]` — a high pivot at `i` when `high[i]` is greater than every high in `i-length…i-1` and at least every high in `i+1…i+length` (lows mirrored); `confirmedAt = i + length`; only `i` with `length` bars on both sides; sorted by `index`, highs and lows interleaved.
  - `export interface StructureBreak { kind: 'BOS' | 'CHoCH'; dir: Dir; pivot: Pivot; index: number; time: number }`
  - `export function findBreaks(bars: readonly OHLCV[], pivots: readonly Pivot[]): { breaks: StructureBreak[]; trend: Dir | 0 }` — walking bars, the latest pivot high and low that are confirmed (`confirmedAt <= i`) and not yet broken are tracked; `close[i] > high pivot` → `dir 1`, `close[i] < low pivot` → `dir -1`; `kind = trend === -dir ? 'CHoCH' : 'BOS'` (trend 0 counts as BOS); a pivot breaks once; `trend` is the last break's dir.

- [ ] **Step 1: Write the failing tests** (synthetic bars built by a helper from close/high/low arrays):
  - `findPivots marks a peak and a trough, confirmed length bars later` — a V-shaped series with length 2 → one low pivot at the bottom with `confirmedAt = index + 2`.
  - `flat tops give one pivot, not none or several` — three equal highs at the top → exactly one high pivot (the leftmost).
  - `no pivots with fewer bars than 2·length+1` → `[]`.
  - `a close above the last swing high is a BOS in an uptrend and a CHoCH after a downtrend` — series: break a low first (BOS down), then close above a confirmed high → second break is `CHoCH` with `dir 1`.
  - `a pivot breaks only once, and an unconfirmed pivot cannot break` — closes above the same high on two bars → one break; a close above a high whose `confirmedAt` is later → no break.
  - `a break on the last bar is reported` — the break's `index === bars.length - 1`.
- [ ] **Step 2: Run** `npx vitest run test/smc-core.test.ts` — Expected: FAIL (module missing).
- [ ] **Step 3: Implement** both functions.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** (after approval) with Tasks 3–5: "Add Smart Money Concepts detection".

---

### Task 3: Order blocks

**Files:** Modify `smc-core.ts`; Test `test/smc-core.test.ts`

**Interfaces:**
- Consumes: `StructureBreak`, `Dir` (Task 2).
- Produces:
  - `export interface OrderBlock { dir: Dir; index: number; time: number; top: number; bottom: number; mitigatedAt?: number }`
  - `export function findOrderBlocks(bars: readonly OHLCV[], breaks: readonly StructureBreak[], mitigation: 'close' | 'wick'): OrderBlock[]` — for each break, the last bar in `break.pivot.index … break.index - 1` whose close is opposite to `dir` (`close < open` for `dir 1`); if none, the bar with the lowest low (`dir 1`) / highest high (`dir -1`) in that range; zone = that bar's high–low. Mitigated at the first bar after `break.index` where (`close` or `low` for `mitigation`) `< bottom` (`dir 1`) or (`close` or `high`) `> top` (`dir -1`). Order: by `break.index`.

- [ ] **Step 1: Write the failing tests:**
  - `a bullish break's block is the last down-close candle of the leg` — known series → block `index`, `top`, `bottom`.
  - `with no opposite candle the extreme bar of the leg is used`.
  - `wick mitigation removes a block when a low trades below it; close mitigation waits for a close below` — same series, two modes, different `mitigatedAt`.
  - `a block broken on the bar right after the break is mitigated there` (Review Focus 4).
- [ ] **Step 2–4:** run (FAIL), implement, run (PASS).

---

### Task 4: Fair value gaps

**Files:** Modify `smc-core.ts`; Test `test/smc-core.test.ts`

**Interfaces:**
- Produces:
  - `export interface FairValueGap { dir: Dir; index: number; time: number; top: number; bottom: number; filledAt?: number }`
  - `export function findFairValueGaps(bars: readonly OHLCV[], minSize: readonly number[]): FairValueGap[]` — bullish at `i ≥ 2` when `low[i] > high[i-2]` and `low[i] - high[i-2] >= minSize[i]` (zone `bottom = high[i-2]`, `top = low[i]`, `index = i - 1`); bearish mirrored. Filled at the first bar after `i` that reaches the far edge (`low <= bottom` bullish, `high >= top` bearish). `minSize` is the caller's `k × atr` per bar (NaN = no gap).

- [ ] **Step 1: Write the failing tests:** a bullish and a bearish gap with their zones; a gap smaller than `minSize` is skipped; a gap is filled only when price reaches its far edge (touching the near edge keeps it open); a NaN `minSize` (ATR warm-up) gives no gap.
- [ ] **Step 2–4:** run (FAIL), implement, run (PASS).

---

### Task 5: Equal highs/lows, swing labels and the current range

**Files:** Modify `smc-core.ts`; Test `test/smc-core.test.ts`

**Interfaces:**
- Consumes: `Pivot`, `findPivots` (Task 2).
- Produces:
  - `export interface EqualLevel { kind: 'high' | 'low'; first: Pivot; second: Pivot }`
  - `export function findEqualLevels(pivots: readonly Pivot[], tolerance: readonly number[]): EqualLevel[]` — consecutive pivots of the same kind with `|second.price - first.price| < tolerance[second.confirmedAt]`.
  - `export function swingLabels(pivots: readonly Pivot[]): Array<{ pivot: Pivot; text: 'HH' | 'LH' | 'HL' | 'LL' }>` — each pivot against the previous one of its kind (the first of each kind gets none).
  - `export interface SwingRange { top: number; topTime: number; bottom: number; bottomTime: number; fromTime: number }`
  - `export function currentRange(bars: readonly OHLCV[], pivots: readonly Pivot[]): SwingRange | null` — from the later of the last confirmed high and low pivots: `top` = max of that high pivot and every high after it, `bottom` likewise; times of where each extreme sits; `fromTime` = time of the earlier of the two pivots; null without both kinds.
  - `export function zoneBounds(r: SwingRange): { premium: [number, number]; equilibrium: [number, number]; discount: [number, number] }` — `[bottom, top]` pairs at 75–100%, 48–52%, 0–25% of the range.

- [ ] **Step 1: Write the failing tests:** two highs within tolerance → one `EqualLevel`, outside → none, a low between them does not break the pair (same kind compared); HH/LH/HL/LL on a known zigzag; `currentRange` extends past the pivot when a later bar makes a new high; `zoneBounds` on a 100–200 range → premium `[175, 200]`, equilibrium `[148, 152]`, discount `[100, 125]`; `currentRange` is null with only highs.
- [ ] **Step 2–4:** run (FAIL), implement, run (PASS).

---

### Task 6: The Smart Money Concepts catalog entry

**Files:**
- Create: `src/core/native-indicators/classics/smc.ts`
- Modify: `src/core/native-indicators/classics/index.ts`, `src/core/native-indicators/classics/labels.ts`, `src/locales/en.json`/`catalog.d.ts` (generated), `src/locales/id.json`, `test/classic-indicators.test.ts` (short-title table: `smc: 'SMC'`)
- Test: `test/smc-indicator.test.ts`

**Interfaces:**
- Consumes: everything in Tasks 1–5.
- Produces: `export const smcSpecs: ClassicIndicatorSpec[]` (one entry), registered in `classicSpecs`.
- Inputs (key — default — group), groups `'Structure'`, `'Order Blocks'`, `'Fair Value Gaps'`, `'Equal Highs & Lows'`, `'Zones'`, `STYLE`:
  - Structure: `showInternal` true; `internalFilter` `'All'` of `['All', 'BOS', 'CHoCH']`; `internalLength` 5; `showSwing` true; `swingFilter` `'All'`; `swingLength` 50; `showSwingLabels` false; `showStrongWeak` true.
  - Order Blocks: `showInternalOB` true; `internalOBCount` 5; `showSwingOB` false; `swingOBCount` 5; `obMitigation` `'Wick'` of `['Close', 'Wick']`.
  - Fair Value Gaps: `showFVG` false; `fvgMinAtr` 0.1.
  - Equal Highs & Lows: `showEqual` true; `equalLength` 3; `equalThreshold` 0.1.
  - Zones: `showZones` false.
  - Style: `bullColor` `BULLISH`; `bearColor` `BEARISH`.
- Drawings (keys pin identity): structure lines `smc-int-<i>` / `smc-swing-<i>` (x in `bar_time`, from the pivot's time to the break's time, internal `dashed`, swing `solid`) with a label (`BOS`/`CHoCH`, `label_down` for bullish, `label_up` for bearish, no fill, text in the line's colour) at the time halfway between; order blocks `smc-ob-<int|swing>-<i>` as boxes from the block's time, `extend: 'right'`, bull/bear colour at 80% transparency (`transp(color, 80)`); FVGs `smc-fvg-<i>` boxes at 70% transparency, `extend: 'right'`; equal levels a `dotted` line plus `EQH`/`EQL` label; strong/weak two short lines from the extreme's time to the last bar plus labels `Strong High`/`Weak High`/`Strong Low`/`Weak Low` (up-trend: `Weak High`, `Strong Low`; down-trend: `Strong High`, `Weak Low`); zones three boxes from `fromTime` to the last bar time with labels `Premium`, `Equilibrium`, `Discount`; swing labels `HH`/`LH`/`HL`/`LL` at swing pivots when on.
- Only active (unmitigated, unfilled) blocks and gaps are drawn; the latest `count` blocks per kind; the latest 100 breaks per kind.
- New groups and the options `'All'`, `'BOS'`, `'CHoCH'`, `'Wick'` go into `CLASSIC_INPUT_LABELS` (`'Close'` already exists).

- [ ] **Step 1: Write the failing tests** in `test/smc-indicator.test.ts` (compute called directly on synthetic and on a seeded random-walk series):
  - `is registered as an overlay named Smart Money Concepts / SMC`.
  - `defaults draw structure lines with BOS/CHoCH labels, internal dashed and swing solid`.
  - `the filter shows only BOS or only CHoCH`.
  - `order blocks: only unmitigated ones, at most the set count per kind`.
  - `turning a feature off removes its drawings` — each `show*` input false → no drawing with that key prefix.
  - `zones are three boxes at 75–100, 48–52 and 0–25% of the swing range` (when on).
  - `too few bars: no drawings, no throw, no NaN anywhere in the output` (Review Focus 1).
  - `a break on the forming bar shows, and is gone when the next compute no longer has it` — compute twice, the second time with the last bar replaced by one that does not break (Review Focus 3).
  - `5,000 bars with everything on computes in under 100 ms and draws at most 100 breaks per kind` (Review Focus 5).
  - In `classic-indicators.test.ts`: add `smc: 'SMC'` to the short-title table (the catalog-wide tests then cover defaults and multi-instance).
- [ ] **Step 2: Run** `npx vitest run test/smc-indicator.test.ts test/classic-indicators.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `smc.ts`, register it, add the labels, run `npm run i18n:extract`, add Indonesian strings.
- [ ] **Step 4: Run** the two files plus `test/locale-packs.test.ts test/i18n-catalog.test.ts` — Expected: PASS.
- [ ] **Step 5: Commit** (after approval): "Add a Smart Money Concepts indicator".

---

### Task 7: Docs, release note and real-browser proof

**Files:** Modify `CHANGELOG.md` (`## [Unreleased]` → `### Added`), the indicators section of `README.md` or `docs/user/` where the built-in studies are listed (find with `grep -rn "Pivot Points" docs README.md`).

- [ ] **Step 1:** CHANGELOG entry "**Smart Money Concepts.**" — what it draws and what can be turned on; the docs list gains the study.
- [ ] **Step 2: Full gate** — `npm run typecheck && npm run lint && npm run test && npm run build && npm run build:app`.
- [ ] **Step 3: Browser proof** (`npm run dev:app`, Chrome): add "Smart Money Concepts" from the Indicators dialog on BTCUSDT 1h; computed checks — structure labels visible on the canvas layer, the settings dialog shows the five groups (Indonesian on `lang=id`), turning on FVG and zones adds boxes, switching to 1M with few bars shows nothing and no error, a bar replay step updates the drawings. Screenshot for the user.
- [ ] **Step 4: Commit** (after approval): "Document the Smart Money Concepts indicator".

---

## Self-review notes

- Spec coverage: swings/BOS/CHoCH → Task 2 + 6; strong/weak and HH/LL → Task 5 + 6; order blocks → 3 + 6; FVG → 4 + 6; EQH/EQL and zones → 5 + 6; adapter drawings → 1; defaults, limits, i18n → 6; docs → 7.
- Review Focus 1 → Task 2 (`no pivots with fewer bars…`) and Task 6 (`too few bars…`); 2 → Task 2 (`flat tops…`); 3 → Task 2 (`break on the last bar`) and Task 6 (`forming bar…`); 4 → Task 3 (`broken on the bar right after…`) and Task 4 (near-edge test); 5 → Task 6 (`5,000 bars…`).
