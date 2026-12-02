# SMC Fibo OTE Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A native "SMC Fibo OTE" indicator: it draws the external swing's Fibonacci range, waits for a pullback into the 0.618–0.786 zone with enough internal structure and an order-block/S-R confluence, and signals BUY/SELL on an internal CHoCH, with stop, two targets and alerts.

**Architecture:** A pure incremental engine (`SmcFiboEngine`, one closed candle per `update`) holds the structure detectors and the setup state machine. A pure drawing module turns its snapshot into lines, boxes and labels and its events into alerts. A thin native-indicator class feeds the engine closed bars only, as `liquidity-poi/` does.

**Tech Stack:** TypeScript, Vitest, the native-indicator contract in `src/core/native-indicators/NativeIndicator.ts`.

**Spec:** `docs/superpowers/specs/2026-12-02-smc-fibo-ote-design.md` (read it first: it holds the per-bar rules this plan refers to as "the spec's step N").

## Global Constraints

- Type `smcfibo`, title "SMC Fibo OTE", short title "SMC Fibo", overlay, `paneHint: 'price'`, `beta: true`, `waitsForHistory: true`.
- Defaults: swing length 50, internal length 5, ATR length 14 (engine config only, not an input); levels 0.618 / 0.705 / 0.786; entry level `Level 1`; touch `Wick`; confluence `OB or S/R`; tolerance 0.25 ATR; minimum internal breaks 2; CHoCH window 30 bars; SL buffer 0.1 ATR; TP2 extension 0.27; colours bullish `#089981`, bearish `#F23645`, fibo `#787B86` (mark each default colour `// palette-exempt: the indicator spec fixes these defaults`, as `liquidity-poi/render.ts` does).
- Pivot tie rule = the repo's (`smc-core.ts`); extreme scans look back at most 2,000 bars, ties to the most recent bar; at most 30 S/R levels, 40 order blocks, and the latest 100 signals, skips and swing breaks are kept.
- Input titles, tooltips, groups and options go through `msg('indicator.smcfibo.…', 'English')`; run `npm run i18n:extract`; add Indonesian for every new key in `src/locales/id.json`. Text drawn on the chart (BUY, SELL, BOS, CHoCH, SL, TP1, status line, tooltips) is plain English, as in `liquidity-poi/render.ts`.
- Everything in the repo is English; never name other charting products; no third-party code (AGENTS.md).
- Run npm scripts with Node 22 (`export PATH=~/.nvm/versions/node/v22.12.0/bin:$PATH`); Node 20.11 cannot start vitest.
- Per task: `npm run typecheck`, `npm run lint`, and the task's test files. Task 5 runs the whole gate (`typecheck`, `lint`, `test`, `build`). Present, don't commit: commits only after the user approves (AGENTS.md).

## Review Focus

1. **Fewer bars than the swing length, or an empty chart** — no pivots, no setup, no throw, no NaN (Task 1).
2. **A flat series** (every candle identical, zero range, ATR 0) — no setup, no signal, no throw (Task 1).
3. **A tick on the forming bar** — changes nothing and emits nothing (Task 4).
4. **History landing in front, or bars re-derived by a price style** — the engine starts over and ends where a fresh run does (Task 4).
5. **5,000 bars of noisy data** — compute stays fast and the drawing counts stay bounded (Task 3).

---

## File Structure

| File | Responsibility |
|---|---|
| `src/core/native-indicators/classics/smc-core.ts` | Gains `pivotAt` (the single-bar pivot test); `findPivots` uses it. |
| `src/core/native-indicators/smc-fibo/types.ts` (new) | Config, defaults, setup/signal/skip/break/block records, events, snapshot. |
| `src/core/native-indicators/smc-fibo/engine.ts` (new) | `extremeSince`, `hasConfluence`, `advanceSetup`, `SmcFiboEngine`. |
| `src/core/native-indicators/smc-fibo/render.ts` (new) | `engineConfig`, `drawSnapshot`, `alertsFor`, `statusText`. |
| `src/core/native-indicators/smc-fibo/SmcFiboIndicator.ts` (new) | Inputs, descriptor, the indicator class, `registerSmcFibo`. |
| `src/core/native-indicators/smc-fibo/index.ts` (new) | Public exports. |
| `src/core/native-indicators/bars.ts` (new) | `sameBar`, moved out of `LiquidityPoiIndicator.ts` and shared. |
| `src/Vela.ts` | Calls `registerSmcFibo()` next to `registerLiquidityPoi()`. |
| `test/smc-fibo-fixtures.ts` (new) | The hand-built scenario and helpers (not a test file). |
| `test/smc-fibo-engine.test.ts`, `test/smc-fibo-render.test.ts`, `test/smc-fibo-indicator.test.ts` (new); `test/smc-core.test.ts` | Tests. |

---

### Task 1: Types, pivots, extremes, ATR and structure

**Files:**
- Modify: `src/core/native-indicators/classics/smc-core.ts` (extract `pivotAt` from `findPivots`)
- Create: `src/core/native-indicators/smc-fibo/types.ts`, `src/core/native-indicators/smc-fibo/engine.ts`, `test/smc-fibo-fixtures.ts`
- Test: `test/smc-core.test.ts`, `test/smc-fibo-engine.test.ts`

**Interfaces:**
- Produces in `smc-core.ts`: `export function pivotAt(bars: ReadonlyArray<{ high: number; low: number }>, i: number, length: number): { high: boolean; low: boolean }` — the rule `findPivots` already applies at bar `i` (false/false when `i` lacks `length` bars on a side).
- Produces in `types.ts`: `Dir` (re-exported from `smc-core`); `SmcFiboConfig { swingLen; internalLen; atrLen; levels: [number, number, number]; entryLevel: 1 | 2 | 3; touch: 'wick' | 'close'; confluence: 'either' | 'both' | 'ob' | 'sr' | 'none'; toleranceAtr; minBreaks; maxBars; slBufferAtr; tp2Extension }`; `DEFAULT_CONFIG: SmcFiboConfig` (the Global Constraints defaults, `atrLen` 14); `SetupState = 'waiting' | 'inZone' | 'signalled' | 'cancelled'`; `Setup { dir: Dir; state: SetupState; anchor: number; anchorBar: number; extreme: number; extremeBar: number; breaks: number; touchBar?: number; sweep?: number }`; `Signal { bar: number; time: number; dir: Dir; sl: number; tp1: number; tp2: number }`; `Skip { bar: number; time: number; dir: Dir; price: number; missing: Array<'structure' | 'confluence'>; breaks: number }`; `SwingBreak { kind: 'BOS' | 'CHoCH'; dir: Dir; pivotBar: number; pivotPrice: number; bar: number }`; `Block { dir: Dir; bar: number; top: number; bottom: number }`; `EngineEvent = { type: 'signal'; signal: Signal } | { type: 'skip'; skip: Skip }`; `Snapshot { bar: number; atr: number | undefined; setup: Setup | null; signals: Signal[]; skips: Skip[]; swingBreaks: SwingBreak[]; blocks: Block[] }`.
- Produces in `engine.ts`: `extremeSince(bars: readonly OHLCV[], fromBar: number, findLow: boolean): { price: number; other: number; bar: number }` — the lowest low (`findLow`) or highest high from `fromBar` to the last bar, `other` = the same candle's opposite side, ties to the most recent bar, at most 2,000 bars back; `class SmcFiboEngine { constructor(config?: Partial<SmcFiboConfig>); update(bar: OHLCV): EngineEvent[]; snapshot(): Snapshot }` (this task: steps 1–5 of the spec; `update` returns `[]`).
- Produces in `test/smc-fibo-fixtures.ts`: `H`, `T0`, `candles(rows)`, `mirror(bars, axis = 20)`, `LONG_ROWS`, `SCENARIO_CONFIG`, `walk(n, seed)`.

- [ ] **Step 1: Write the fixtures file.** `candles(rows: ReadonlyArray<readonly [high, low, close]>): OHLCV[]` (open = close, volume 1, `time = T0 + i * H`, `H = 3_600_000`, `T0 = Date.UTC(2026, 0, 5, 0)`); `mirror` maps `high' = axis − low`, `low' = axis − high`, `open'`/`close'` = `axis −` themselves; `walk(n, seed = 7)` is the deterministic hourly random walk used in `test/liquidity-poi-indicator.test.ts`; `SCENARIO_CONFIG = { swingLen: 2, internalLen: 1, atrLen: 1, toleranceAtr: 0, minBreaks: 1, maxBars: 10, slBufferAtr: 0 }`; and the scenario, verified by hand against the spec (a swing BOS on bar 9, one internal bearish break on bar 13, the zone touched on bar 14, an internal CHoCH on bar 17):

```ts
export const LONG_ROWS = [
    [10.0, 9.0, 9.5], [10.5, 9.5, 10.0], [11.0, 10.0, 10.5], [10.8, 10.0, 10.2], [10.6, 9.8, 10.0],
    [10.4, 9.6, 9.8], [10.0, 9.0, 9.2], [10.1, 9.4, 10.0], [10.6, 9.9, 10.5], [11.8, 10.4, 11.6],
    [11.4, 10.9, 11.0], [11.0, 10.4, 10.5], [10.9, 10.5, 10.8], [10.6, 10.1, 10.2], [10.4, 9.95, 10.0],
    [10.6, 10.0, 10.3], [10.3, 9.9, 10.0], [10.9, 10.1, 10.8],
] as const; // bars 0–17
```

- [ ] **Step 2: Write the failing tests** in `test/smc-core.test.ts` — `pivotAt` agrees with `findPivots` on `walk(300)` (same pivots at every index), and a flat top is a pivot only at its first bar — and in `test/smc-fibo-engine.test.ts`, with a `run(bars, cfg = {}) → { engine, events, snap }` helper (`new SmcFiboEngine({ ...SCENARIO_CONFIG, ...cfg })`, every bar through `update`):
  - `extremeSince finds the lowest low and the highest high since a bar, ties to the most recent bar` (hand-made 5-bar array; assert `price`, `other`, `bar`).
  - `extremeSince looks back at most 2000 bars` (3,000-bar array whose lowest low sits at bar 100 when asking from bar 0 at bar 2,999 → returns the lowest within the last 2,000).
  - `ATR is Wilder's, seeded with the mean of the first atrLen true ranges` (`atrLen: 2`, candles with true ranges 2, 4, 6 → `snap.atr` is `undefined` after one bar, `3` after two, `4.5` after three).
  - `a swing break creates the range`: `run(candles(LONG_ROWS.slice(0, 10)))` → `snap.setup` toMatchObject `{ dir: 1, state: 'waiting', anchor: 9, anchorBar: 6, extreme: 11.8, extremeBar: 9, breaks: 0 }`; `snap.swingBreaks` toEqual `[{ kind: 'BOS', dir: 1, pivotBar: 2, pivotPrice: 11, bar: 9 }]`; `snap.blocks.filter((b) => b.dir === 1)` has two entries, each `{ bar: 6, top: 10, bottom: 9 }` (the swing and the internal break both add one).
  - `the same bars mirrored make a bearish range`: `run(mirror(candles(LONG_ROWS.slice(0, 10))))` → `{ dir: -1, anchor: 11, extreme: 8.2 }`.
  - `a close below a block's bottom mitigates it`: feed a bar `[9.5, 8.5, 8.9]` after bar 9 → no bullish block remains.
  - Review focus 1: `three bars with swingLen 50 → no throw, setup null, no events`, and `an empty engine snapshots to setup null, atr undefined`.
  - Review focus 2: `200 identical candles → setup null, no events`.
- [ ] **Step 3: Run** `npx vitest run test/smc-core.test.ts test/smc-fibo-engine.test.ts` — Expected: FAIL (`pivotAt` / `SmcFiboEngine` not defined).
- [ ] **Step 4: Implement** `pivotAt` (and make `findPivots` call it), then `types.ts`, then `extremeSince` and the `SmcFiboEngine` per the spec's steps 1–5: keep the candle array; Wilder ATR; on each bar run the swing and internal pivot tests at `index − length` through `pivotAt`; keep "latest unbroken" pivot per kind and side; S/R list; blocks list with mitigation before the breaks; swing and internal breaks with `extremeSince` for the anchor, the weak extreme and the block. A swing break replaces `setup` with a `waiting` one. Track `swingTrend` and `internalTrend` (0 at the start).
- [ ] **Step 5: Run** the same command — Expected: PASS. Also run `npx vitest run test/smc-core.test.ts test/smc-indicator.test.ts` (SMC unchanged) and `npm run typecheck`.
- [ ] **Step 6: Stage** `git add` the files above; commit after approval: "Add the SMC Fibo OTE engine: structure, blocks and range".

---

### Task 2: The setup state machine, confluence and signals

**Files:**
- Modify: `src/core/native-indicators/smc-fibo/engine.ts`
- Test: `test/smc-fibo-engine.test.ts`

**Interfaces:**
- Consumes: Task 1's types, `extremeSince`, `SmcFiboEngine`.
- Produces: `hasConfluence(mode: SmcFiboConfig['confluence'], dir: Dir, zone: readonly [number, number], tolerance: number, blocks: readonly Block[], sr: readonly number[]): boolean` — `tolerance` is already in price units; the zone may be given in either order.
- Produces: `advanceSetup(s: Setup, bar: { index: number; time: number; high: number; low: number; close: number }, flags: { inBullBreak: boolean; inBearBreak: boolean; inBullChoch: boolean; inBearChoch: boolean }, ctx: { atr: number; cfg: SmcFiboConfig; confluence(a: number, b: number): boolean }): EngineEvent[]` — the spec's step 6 for one bar; mutates `s`.
- `SmcFiboEngine.update` now runs `advanceSetup` (skipped on a swing-break bar and while ATR is undefined) and returns its events; `snapshot().signals` / `.skips` hold the history (latest 100).

- [ ] **Step 1: Write the failing unit tests** for `advanceSetup` and `hasConfluence`, with a helper `longSetup(over?: Partial<Setup>)` = `{ dir: 1, state: 'waiting', anchor: 9, anchorBar: 6, extreme: 11.8, extremeBar: 9, breaks: 0 }`, a `bar(index, high, low, close)` helper, `NONE` flags (all false), and `cfg = { ...DEFAULT_CONFIG, toleranceAtr: 0, slBufferAtr: 0 }`. Levels with range 2.8: level 1 = 10.0696, level 3 = 9.5992.
  - `a close beyond the strong low cancels the setup`: bar `(12, 10, 8.5, 8.9)` → state `cancelled`, no events.
  - `a new weak high redraws the range, resets the break count and revives a cancelled setup`: state `cancelled`, breaks 1, bar high 12 → `extreme` 12, `extremeBar` = the bar index, state `waiting`, breaks 0. A short mirror (new weak low) does the same.
  - `only breaks against the pullback count`: long + `inBearBreak` → breaks 1; long + `inBullBreak` → breaks 0; short + `inBullBreak` → breaks 1.
  - `a wick into the entry level is a touch; in close mode only a close is`: bar low 10.0 (close 10.5) touches with `touch: 'wick'` and not with `'close'`; the `entryLevel` option picks level 1, 2 (9.826) or 3.
  - `a touch with enough breaks and confluence goes in zone and remembers the sweep`: `breaks: 1`, `minBreaks: 1`, confluence true → state `inZone`, `touchBar` = the index, `sweep` = the bar's low (high for a short).
  - `a failed touch cancels and says what was missing`: `minBreaks: 2`, breaks 1, confluence false → one `skip` event `{ dir: 1, price: bar low, missing: ['structure', 'confluence'], breaks: 1 }`, state `cancelled`; with only confluence failing → `['confluence']`.
  - `an in-zone setup signals on an internal CHoCH inside the window`: state `inZone`, `touchBar` 14, `sweep` 9.9, bar 17 with `inBullChoch` → state `signalled`, one `signal` event with `sl` 9.9, `tp1` 11.8, `tp2` ≈ 12.556; with `slBufferAtr: 0.1` and `atr: 0.9` the stop is 9.81. The short mirror gives `sl` above and `tp2` below `extreme`.
  - `the in-zone sweep widens with lower lows`: bar low 9.7 → `sweep` 9.7.
  - `no CHoCH within maxBars cancels it`: `maxBars: 2`, touch 14, CHoCH on bar 17 → no signal, state `cancelled`.
  - `a signalled or cancelled setup does nothing until a new extreme`: further CHoCH / touch bars → no events.
  - `hasConfluence`: bullish block `{ bar: 6, top: 10, bottom: 9 }` and sr `[11, 9]` against zone `[9.5992, 10.0696]` → `ob`/`either`/`none` true, `sr` false, `both` false; a bearish block does not count for dir 1; the zone given as `[10.0696, 9.5992]` gives the same answers; `tolerance: 0.5` makes sr `[10.5]` count; mode `none` is always true.
- [ ] **Step 2: Write the failing engine scenario tests** (with `run` and `LONG_ROWS`, default confluence `either`, so the block `[9, 10]` gives confluence):
  - `walks a long setup to a BUY`: `run(candles(LONG_ROWS))` → one signal `{ bar: 17, dir: 1, sl: 9.9, tp1: 11.8 }`, `tp2` ≈ 12.556, `snap.setup.state` `signalled`; the `signal` event came from the bar-17 `update`; `snap.setup.breaks` is 1.
  - `the mirror walks a short setup to a SELL`: `run(mirror(candles(LONG_ROWS)))` → signal `{ bar: 17, dir: -1, sl: 10.1, tp1: 8.2 }`, `tp2` ≈ 7.444.
  - `too few internal breaks cancel at the touch`: `{ minBreaks: 2 }` → no signal; `snap.skips` toEqual one `{ bar: 14, dir: 1, price: 9.95, missing: ['structure'], breaks: 1 }`.
  - `no confluence cancels at the touch`: `{ confluence: 'sr' }` → skip with `missing: ['confluence']` (no S/R level lies in the zone).
  - `a wick into the zone is not a touch in close mode`: `{ touch: 'close' }` on rows 14 and 16 with close `10.2` → no signal, `snap.setup.state` `waiting`.
  - `entry level 3 is not reached` (`entryLevel: 3`) → no signal, state `waiting`.
  - `the CHoCH window can expire`: `{ maxBars: 2 }` → no signal, state `cancelled`.
  - `a new weak high after the signal redraws the range`: append `[12.0, 10.9, 11.5]` as bar 18 → `setup` toMatchObject `{ state: 'waiting', extreme: 12, extremeBar: 18, breaks: 0, anchor: 9 }`.
  - `a new swing break replaces the setup`: append `[12.5, 11.6, 12.4]` (a close above the swing high 11.8) → `setup` is a new `waiting` setup with `extreme` ≥ 12.5 and `breaks` 0; `swingBreaks` has two entries.
  - Review focus 2: `a flat series never signals` is in Task 1; here `fibo levels entered out of order (0.786, 0.705, 0.618) still run` → same signal as the default order.
- [ ] **Step 3: Run** `npx vitest run test/smc-fibo-engine.test.ts` — Expected: the new tests FAIL.
- [ ] **Step 4: Implement** `hasConfluence`, `advanceSetup` and the wiring in `update`. The zone for confluence is levels 1 and 3 (`extreme − d·range·levels[0]` / `[2]`); the touch level is `levels[entryLevel − 1]`; pass `tolerance = cfg.toleranceAtr · atr`. Keep the history lists capped at 100.
- [ ] **Step 5: Run** the engine tests again and `npm run typecheck`, `npm run lint` — Expected: PASS.
- [ ] **Step 6: Stage; commit after approval:** "Add the SMC Fibo OTE setup state machine and signals".

---

### Task 3: Drawings, alerts and settings mapping

**Files:**
- Create: `src/core/native-indicators/smc-fibo/render.ts`
- Test: `test/smc-fibo-render.test.ts`

**Interfaces:**
- Consumes: the snapshot and event types of Task 1–2; `stableSeriesId` (`../../model/identity`), `transp` (`../classics/shared`), `bool`/`num`/`str` (`../classics/define`), the drawing types in `src/core/model/drawings.ts`.
- Produces: `SMCFIBO_TYPE = 'smcfibo'`, `SMCFIBO_TITLE = 'SMC Fibo OTE'`; `ENTRY_LEVELS = ['Level 1', 'Level 2', 'Level 3']`, `TOUCH_MODES = ['Wick', 'Close']`, `CONFLUENCE_MODES = ['OB or S/R', 'OB and S/R', 'OB only', 'S/R only', 'None']`; `DEFAULT_COLORS = { bull, bear, fibo }`; `engineConfig(inputs: Record<string, InputValue>): Partial<SmcFiboConfig>`; `statusText(setup: Setup, bar: number, cfg: Pick<SmcFiboConfig, 'minBreaks' | 'maxBars'>): string`; `alertsFor(events: readonly EngineEvent[]): Array<{ message: string; title: string; time: number }>`; `drawSnapshot(snap: Snapshot, bars: readonly OHLCV[], inputs: Record<string, InputValue>): { lines: DrawingLine[]; boxes: DrawingBox[]; labels: DrawingLabel[] }`.
- Input keys read: `swingLen, internalLen, lvl1, lvl2, lvl3, entryLevel, touchMode, confluence, toleranceAtr, minBreaks, maxBars, slBufferAtr, tp2Extension, showFib, showOB, showStruct, showRisk, showSkip, bullColor, bearColor, fibColor`.

- [ ] **Step 1: Write the failing tests.** Build the snapshot from the engine over `LONG_ROWS` with `SCENARIO_CONFIG`; bars are the same `candles(LONG_ROWS)`; inputs = defaults plus `{ ...SCENARIO_CONFIG-equivalent keys }` only where a test needs them.
  - `engineConfig maps the inputs`: `{ entryLevel: 'Level 3', touchMode: 'Close', confluence: 'OB and S/R', lvl1: 0.5, lvl2: 0.6, lvl3: 0.7, minBreaks: 3 }` → `entryLevel: 3`, `touch: 'close'`, `confluence: 'both'`, `levels: [0.5, 0.6, 0.7]`, `minBreaks: 3`; empty inputs give `DEFAULT_CONFIG`'s values; a non-positive `swingLen` is clamped to ≥ 2, `internalLen` ≥ 1, `maxBars` ≥ 1, negatives for the ATR multiples to 0.
  - `statusText` for each state: `waiting` → `Waiting for pullback | internal breaks 1/2`; `inZone` → `In zone | waiting for CHoCH (7 bars left)` (7 = `maxBars − (bar − touchBar)`); `signalled` → `Signal out | waiting for a new range`; `cancelled` → `Setup cancelled | waiting for a new range`.
  - `alertsFor` turns a BUY signal into `{ title: 'SMC Fibo OTE', time: signal.time, message: 'BUY · SL 9.9 · TP1 11.8 · TP2 12.556' }` (SELL for dir −1; prices printed with six significant digits, no trailing zeros); skips raise nothing.
  - `drawSnapshot` with a `signalled` snapshot and defaults: 6 fibo lines (ratios 0, 0.5, lvl1, lvl2, lvl3, 1), each ending at the last bar's time with `extend: 'right'`; 1 zone box between level 1 and level 3 prices; a status label; one block box per bullish/bearish block; a BUY label (`yloc: 'belowbar'`, `style: 'label_up'`, tooltip containing `SL 9.9`); 3 risk lines and 3 risk labels (`SL …`, `TP1 …`, `TP2 …`) ending at the last bar when the signal is within 20 bars of it; the swing BOS line and a `BOS` label. Short signals use `'abovebar'` / `'label_down'` and the bearish colour.
  - `each toggle removes its drawings`: `showFib: false` removes fibo lines, zone box and status label; `showOB: false` the block boxes; `showStruct: false` the BOS drawings; `showRisk: false` the risk lines and labels (the BUY label stays); `showSkip: false` the ✕ marks.
  - `a skipped setup draws a ✕ with a tooltip` (`minBreaks: 2` scenario): label text `✕`, tooltip contains `missing structure` and `1/2`.
  - `ids are stable and unique across two draws of the same snapshot`.
  - `a snapshot without a setup draws no fibo, and an empty bars array draws nothing`.
  - Review focus 5: `5,000 noisy bars` (`walk(5000, 3)` with default config): the engine run finishes in under 1,000 ms, and `drawSnapshot` returns at most 400 lines, 100 boxes and 400 labels.
- [ ] **Step 2: Run** `npx vitest run test/smc-fibo-render.test.ts` — Expected: FAIL (module missing).
- [ ] **Step 3: Implement `render.ts`.** Drawing ids via `stableSeriesId({ instanceId: SMCFIBO_TYPE, kind, title: key, ordinal: 0 })` with keys such as `fib-<ratio>`, `zone`, `status`, `block-<bar>-<dir>`, `brk-<bar>`, `sig-<bar>`, `risk-sl-<bar>`, `skip-<bar>`. Times come from `bars[i].time` (a bar past the end maps to the last bar). Risk lines run from the signal bar to `min(signal.bar + 20, last)` and only the latest 20 signals get them. The status label sits at the extreme bar's time and price (`label_down` for a long, `label_up` for a short). Colours: block boxes `transp(ink, 85)`, zone box `transp(ink, 88)`, fibo lines `transp(fibo, 30)` dotted.
- [ ] **Step 4: Run** the render tests, `npm run typecheck`, `npm run lint` — Expected: PASS.
- [ ] **Step 5: Stage; commit after approval:** "Draw the SMC Fibo OTE range, zone, signals and risk levels".

---

### Task 4: The indicator, its inputs and registration

**Files:**
- Create: `src/core/native-indicators/bars.ts`, `src/core/native-indicators/smc-fibo/SmcFiboIndicator.ts`, `src/core/native-indicators/smc-fibo/index.ts`
- Modify: `src/core/native-indicators/liquidity-poi/LiquidityPoiIndicator.ts` (import `sameBar` from `../bars`), `src/Vela.ts` (register)
- Test: `test/smc-fibo-indicator.test.ts`

**Interfaces:**
- Consumes: Task 3's exports; `NativeIndicator` / `NativeIndicatorContext` / `registerNativeIndicator`; `localizeInput`, `CLASSIC_INPUT_LABELS`, the input builders in `../classics/shared`.
- Produces: `sameBar(a: OHLCV | undefined, b: OHLCV | null): boolean` in `bars.ts` (moved verbatim from the Liquidity POI file); `smcFiboDescriptor: NativeIndicatorDescriptor`; `registerSmcFibo(): void`; the index re-exports both.
- Input groups: `Structure` (swingLen, internalLen), `Fibonacci` (lvl1, lvl2, lvl3, entryLevel, touchMode), `Entry` (confluence, toleranceAtr, minBreaks, maxBars), `Risk` (slBufferAtr, tp2Extension), `Display` (showFib, showOB, showStruct, showRisk, showSkip, alerts), and the three colours under the shared style group. Ranges: swingLen 5–500, internalLen 2–50, levels 0–1 step 0.001, toleranceAtr 0–5 step 0.05, minBreaks 0–20, maxBars 1–500, slBufferAtr 0–5 step 0.05, tp2Extension 0–5 step 0.01. Inputs that change what the engine computes (everything but `show*`, `alerts`, the colours) restart it; the rest only redraw.

- [ ] **Step 1: Move `sameBar`** to `src/core/native-indicators/bars.ts`, import it in `LiquidityPoiIndicator.ts`, and run `npx vitest run test/liquidity-poi-indicator.test.ts` — Expected: PASS (a pure move).
- [ ] **Step 2: Write the failing tests** with a harness like the one in `test/liquidity-poi-indicator.test.ts` (a fake `NativeIndicatorContext` collecting `emit`, `alert` and `setStatus`; `live` and `bars` controllable):
  - `is an overlay named SMC Fibo OTE / SMC Fibo, beta, computed over the whole history` (title and short title read through `createTranslator({ locale: 'en' })`).
  - `defaults mirror the spec` (every Global Constraints default) and `every input has a title and the schema keys match the defaults`.
  - `a tick on the forming bar changes nothing; a new bar feeds the one that just closed` (Review focus 3: no emit on the tick; one emit on the new bar; the drawings equal a fresh start's).
  - `bar by bar ends where one run does` (900 bars from `walk(900, 11)` with `minBreaks: 0`, `confluence: 'None'`, `swingLen: 10`, `internalLen: 3` so setups form).
  - `history landing in front, or re-derived bars, start the engine over` (Review focus 4).
  - `a logic input restarts the engine; a display input only redraws` (change `minBreaks` → drawings may change and the engine restarts; change `bullColor` → the same shapes, new colour, engine not restarted — assert through the emit count and the drawings).
  - `a BUY raises one alert, on live data, once` — the inputs are `swingLen: 2, internalLen: 1, toleranceAtr: 0, minBreaks: 1, maxBars: 10, slBufferAtr: 0` (the ATR length is fixed at 14 here, so the machine starts on bar 13 and the scenario plays out the same); feed `candles(LONG_ROWS)` plus one extra bar (the signal bar must be a closed bar) one bar at a time with `live: true` → `alerts` toEqual one entry whose message starts `BUY · SL 9.9`; the same run with `live: false` raises none; with `alerts: false` none; a history run in one go (`live: true`, all bars at start) raises none.
  - `suspend stops it; resume starts it over; stop drops everything` and `a stop and a start over another market leaves nothing of the old one`.
  - `registered through registerSmcFibo()` appears in `nativeIndicatorTypes()`.
- [ ] **Step 3: Run** `npx vitest run test/smc-fibo-indicator.test.ts` — Expected: FAIL.
- [ ] **Step 4: Implement `SmcFiboIndicator.ts`** after `LiquidityPoiIndicator`'s shape without the higher-timeframe parts: `start`/`onBars`/`setInputs`/`suspend`/`resume`/`stop`, a `sync(redraw)` that feeds only closed bars (`bars.length − 1`) one at a time, restarts when the first/last fed bar differ or the history shrank, collects events only when `ctx.live && !restart && alerts` is on, emits `drawSnapshot(...)` and raises `alertsFor(events)` through `ctx.alert`. Add `registerSmcFibo` to `Vela.ts` beside `registerLiquidityPoi()`.
- [ ] **Step 5: Run** the indicator tests, the Liquidity POI tests, `npm run typecheck`, `npm run lint` — Expected: PASS.
- [ ] **Step 6: Stage; commit after approval:** "Add the SMC Fibo OTE indicator (beta)".

---

### Task 5: Translations, docs, the whole gate and a real-browser check

**Files:**
- Modify: `src/locales/en.json`, `src/locales/catalog.d.ts` (generated), `src/locales/id.json`, `README.md`, `CHANGELOG.md`

- [ ] **Step 1: Run** `npm run i18n:extract`; fix any id/text clash it reports (reuse an existing option or group message where the same English value is already labelled).
- [ ] **Step 2: Add Indonesian** for every new `indicator.smcfibo.*` (and new group/option) key in `src/locales/id.json`, matching the tone of the `indicator.lpoi.*` entries; run `npm run i18n:extract -- --check`.
- [ ] **Step 3: README** — add "SMC Fibo OTE" to the overlay list in the Indicators section (`README.md`, the sentence naming Smart Money Concepts and Liquidity POI Score).
- [ ] **Step 4: CHANGELOG** — under `## [Unreleased]` → `### Added`, one entry, no internal names: **SMC Fibo OTE (beta).** A new overlay that draws the Fibonacci range of the latest swing and waits for price to pull back into the 0.618–0.786 zone. It signals BUY or SELL only when enough internal structure formed during the pullback, an order block or a support/resistance level sits in the zone, and an internal change of character confirms within a set number of bars. Each signal comes with a stop, two targets and an alert; setups that fail a condition are marked with a ✕. It reads closed bars only, so a signal never repaints. The entry level, how a touch counts, the confluence rule and the windows are settings.
- [ ] **Step 5: Run the whole gate:** `npm run typecheck`, `npm run lint`, `npm test`, `npm run build` — Expected: all pass, no test left skipped.
- [ ] **Step 6: Prove it in a browser** (AGENTS.md "Testing and verification"): run `npm run playground` (or `npm run dev:app`), add "SMC Fibo OTE" from the indicator picker on a live symbol, and check that the legend row appears, the fibo lines and the zone show with the status label, a setup resolves into BUY/SELL or ✕ marks when scrolling history, changing "Level that must be touched" redraws, hiding it removes everything, and the console shows no errors. Report exactly what was checked; mark anything not run as unverified.
- [ ] **Step 7: Stage** the files; commit after approval: "Document the SMC Fibo OTE indicator and translate its settings".

---

## Self-review notes

Spec coverage: structure/blocks/range (Task 1), state machine, confluence, SL/TP, expiry, revive, new-swing reset (Task 2), drawings, status text, alerts text, caps (Task 3), inputs, closed-bars-only, restart rules, alerts on live data only, registration (Task 4), translations, docs, browser proof (Task 5). Out of scope per the spec: FVG confluence, higher-timeframe bias, S/R flip.
