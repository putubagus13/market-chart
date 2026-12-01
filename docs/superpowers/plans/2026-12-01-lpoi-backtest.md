# LPOI Rule Backtest Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A deterministic batch backtest that trades the Liquidity POI Score engine with the brief's fixed rules
across four styles, and writes trades, summary, placebo, factor analysis and an Indonesian report.

**Architecture:** Pure modules under `backtest/` (data → setups → simulator → runner/metrics → placebo → factors →
outputs), orchestrated by one CLI. Candles come through `BinanceProvider.getBars` with a disk cache; the engine is
imported unchanged from `src/core/native-indicators/liquidity-poi/engine`. Every module is a function of its inputs,
so a later MCP wrapper can call them directly.

**Tech Stack:** TypeScript 5.9, Node 22 (`source ~/.nvm/nvm.sh; nvm use 22`), vitest 4, `tsx` (new devDependency),
`node:zlib` for the PNG.

**Spec:** `docs/superpowers/specs/2026-12-01-lpoi-backtest-design.md` (sections §0–§11; rulings R1–R22).

## Global Constraints

- Do not modify `src/core/native-indicators/liquidity-poi/engine/*` or score weights (§10).
- Everything in the repo is English (code, comments, tests, commits); only `REPORT.md` output is Indonesian.
- Never name other charting products in code, comments or commits.
- Commit only after the user approves (AGENTS.md "Present, don't commit"); work on branch `feature/lpoi-backtest`.
  Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Deterministic output: mulberry32 seed 42; rows sorted by (symbol, born_time, variant); numbers to 6 decimals (R21).
- Full suite: `npx vitest run --maxWorkers=4`; typecheck `npx tsc --noEmit`; lint `npx eslint backtest test`.

## Review Focus

1. A rate-limited or failed month returns `[]` from `getBars` (fail-soft) — must be retried, then counted as a gap,
   never silently shortening a series (Task 1 test `retries an empty window then records a gap`).
2. A bar that gaps through the stop must exit at the open, not at the stop price (Task 3 test
   `gap through the stop exits at the open`).
3. Funding sign: a long pays positive rates and is paid by negative ones; spot-sourced symbols use the adverse
   fallback (Task 3 test `funding is signed for futures and adverse for spot`).
4. Lookahead: an order must never fill on `bornBar`, and filters must read only the creation copy (plus the tap copy
   for inducement) (Task 2 test `setups carry only data known at birth`, Task 3 test `never fills on the born bar`).
5. Non-determinism from Map iteration or unsorted floating sums — two runs on the same cached data must write
   byte-identical files (Task 7 test `two runs write identical files`).

---

### Task 1: Scaffolding, style config and the data layer

**Files:**
- Create: `backtest/types.ts`, `backtest/config.ts`, `backtest/data.ts`
- Modify: `package.json` (devDependency `tsx`, script `"backtest:lpoi": "tsx backtest/cli.ts"`),
  `tsconfig.json` (`include` += `"backtest"`), `.gitignore` (+ `backtest/.cache/`, `backtest/results/`)
- Test: `test/backtest-data.test.ts`

**Interfaces:**
- Produces (`types.ts`):
  - `type Style = 'scalping' | 'intraday' | 'swing' | 'position'`; `type Split = 'IS' | 'OOS'`
  - `interface Bar { time: number; open: number; high: number; low: number; close: number; volume: number }`
  - `interface SeriesMeta { symbol: string; tf: string; source: 'futures' | 'spot'; dropped: number; gaps: number; first: number; last: number }`
  - `interface Series { meta: SeriesMeta; bars: Bar[] }`
  - `interface FundingPoint { time: number; rate: number }`
- Produces (`config.ts`): `interface StyleConfig { style: Style; tf: string; htf: string; symbols: string[];
  period: { from: number; to: number }; oosFrom: number; engine: Partial<LiquidityPOIConfig>; filters: FilterSpec;
  tp: TpSpec; timeStopBars: number; slippage: number; minTrades: { is: number; oos: number }; funding: boolean }`,
  `interface FilterSpec { score: number; sweep: number; structure?: number; session?: number; minRiskPct?: number }`
  (htf = 10, premiumDiscount > 0, rr ≥ 2 are common to all styles),
  `interface TpSpec { tp1R: number; tp1Fraction: number; final: { r: number } | { target: true; capR: number } }`,
  `const STYLES: Record<Style, StyleConfig>`, `const FEES = { maker: 0.0002, taker: 0.0005, fundingFallbackPer8h: 0.0001 }`.
  All values copied from spec §1–§3 and R6; `period.to` = 2026-11-30T23:59:59.999Z.
- Produces (`data.ts`):
  - `interface BarSource { getBars(ticker: string, tf: string, range: { from: number; to: number }): Promise<Bar[]> }`
  - `async function loadSeries(src: BarSource, symbol: string, tf: string, period: {from:number;to:number}, cacheDir: string, opts?: { offline?: boolean; sleep?: (ms: number) => Promise<void> }): Promise<Series>`
    — picks the source per R4, fetches month windows, caches `<cacheDir>/klines/<ticker>/<tf>/<YYYY-MM>.json`,
    retries empty windows per R3, cleans per R5.
  - `function cleanBars(raw: Bar[], tfMs: number): { bars: Bar[]; dropped: number; gaps: number }`
  - `async function loadFunding(symbol: string, period: {from:number;to:number}, cacheDir: string, fetchJson?: (url: string) => Promise<unknown>): Promise<FundingPoint[]>`

- [ ] **Step 1: Create branch** — `git checkout -b feature/lpoi-backtest`; `npm i -D tsx`.
- [ ] **Step 2: Write the failing tests** in `test/backtest-data.test.ts` (fake `BarSource`, temp cache dir via `fs.mkdtempSync`, `sleep` stubbed):
  - `cleanBars drops volume-0 candles and counts gaps` — 5m bars at t0, t0+5m (volume 0), t0+15m → `bars.length 2`, `dropped 1`, `gaps 1`.
  - `prefers futures unless spot covers 30 more days` — futures starting 10 days after the period start → `source 'futures'`; 40 days after → `'spot'`.
  - `caches each month and reads it back offline` — second call with `offline: true` and a throwing source returns identical bars.
  - `retries an empty window then records a gap` — source returns `[]` three times then data → bars present, 3 sleeps of 2000/4000/8000 ms; always `[]` inside the listed span → `meta.gaps` ≥ 1 and no throw.
  - `loadFunding paginates and caches` — fake `fetchJson` serving 1000 + 3 points → 1003 points sorted by time.
- [ ] **Step 3: Run** `npx vitest run test/backtest-data.test.ts` — Expected: FAIL (modules missing).
- [ ] **Step 4: Implement** `types.ts`, `config.ts`, `data.ts`, the package/tsconfig/gitignore edits. The real
  `BarSource` adapts `new BinanceProvider()` from `src/data/providers/binance/BinanceProvider.ts`
  (futures ticker = `<SYMBOL>.P`); throttle ≥ 250 ms between calls.
- [ ] **Step 5: Run** the test file — Expected: PASS. `npx tsc --noEmit` — Expected: no errors.
- [ ] **Step 6: Commit** (after approval) — `git add backtest test/backtest-data.test.ts package.json package-lock.json tsconfig.json .gitignore && git commit -m "Add the LPOI backtest data layer"`

### Task 2: Setups — engine run, warm-up, filters

**Files:**
- Create: `backtest/setups.ts`
- Test: `test/backtest-setups.test.ts`

**Interfaces:**
- Consumes: `Series`, `StyleConfig` (Task 1); `LiquidityPOIEngine`, `createHtfBias`, `POI` from the engine; `timeframeToMs` from `src/data/timeframe`.
- Produces:
  - `interface Setup { symbol: string; poi: POI; tapped?: POI; bornIndex: number; atr: number; bornClose: number; split: Split }`
  - `function collectSetups(series: Series, htf: Bar[], style: StyleConfig): Setup[]` — one continuous engine run (R7),
    `atr` from `snapshot().atr` on the born bar, `tapped` from the `poi_tapped` event copy, warm-up drop of POIs born
    before `2 × swingLen` (§1), `split` by born time vs `oosFrom`.
  - `type FilterVariant = 'main' | 'inducement' | 'tierA' | 'noHtf'`
  - `type Ablation = 'sweep' | 'htf' | 'pd' | 'rr' | 'structure' | 'session'`
  - `function passesFilters(s: Setup, style: StyleConfig, filter: FilterVariant, ablate?: Ablation): boolean`
    — spec §3.1 + §4; `minRiskPct` uses `|entry − stop| / entry` with the proximal entry and §3.3 stop; `tierA` = score ≥ 80;
    `inducement` reads `s.tapped?.breakdown.inducement === 5` (R8).

- [ ] **Step 1: Write the failing tests** (use the hand-built `scenario` and `randomWalk` helpers copied from `test/liquidity-poi-engine.test.ts`):
  - `setups carry only data known at birth` — every setup's `poi.bornBar === bornIndex` and its `poi` equals the `poi_created` event of a fresh engine run over `bars.slice(0, bornIndex + 1)`.
  - `drops POIs born during warm-up` — no setup with `bornIndex < 2 * swingLen`.
  - `splits by born time` — `oosFrom` set mid-series → both splits present, each matching its born time.
  - `main filters follow the spec table` — table-driven: a base passing POI, then one field moved past each threshold (score 69 for scalping, sweep 14, htf 0, premiumDiscount 0, rr 1.9, structure 7.5 for swing, session 0 for scalping, risk 0.29 % for scalping) → `false`; the base → `true`.
  - `ablation removes exactly one filter` — the POI failing only on htf passes with `ablate 'htf'` and still fails with `ablate 'sweep'`.
  - `inducement filter reads the tap copy` — `tapped.breakdown.inducement 5` → true; no `tapped` → false.
- [ ] **Step 2: Run** `npx vitest run test/backtest-setups.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `backtest/setups.ts`.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** (after approval) — `"Collect and filter LPOI setups for the backtest"`

### Task 3: Trade simulator

**Files:**
- Create: `backtest/simulate.ts`
- Test: `test/backtest-simulate.test.ts`

**Interfaces:**
- Consumes: `Bar`, `FundingPoint`, `Setup`, `StyleConfig`, `FEES`.
- Produces:
  - `type EntryVariant = 'proximal' | 'ce'`; `type ExitVariant = 'main' | 'full2r' | 'fullTarget'`
  - `interface TradePlan { dir: 1 | -1; entry: number; stop: number; legs: Array<{ fraction: number; price: number }>; finalTarget: number; startIndex: number; expireIndex: number; farEdge: number; timeStopBars: number }`
  - `function buildPlan(s: Setup, style: StyleConfig, entry: EntryVariant, exit: ExitVariant): TradePlan` —
    §3.2–§3.4, R12; `startIndex = bornIndex + 1`, `expireIndex = bornIndex + maxZoneAge`; `full2r` = one leg at 2R;
    `fullTarget` = one leg at `poi.target` capped per §3.4 (scalping: 2.5R).
  - `interface CostModel { maker: number; taker: number; slippage: number; funding: 'none' | { points: FundingPoint[] } | { adversePer8h: number } }`
  - `type ExitReason = 'tp1' | 'tp2' | 'sl' | 'be' | 'time'`
  - `type TradeResult = { kind: 'missed' | 'cancelled' } | { kind: 'filled'; entryIndex: number; entryPrice: number; exitIndex: number; exitPrice: number; exitReason: ExitReason; tp1Hit: boolean; rGross: number; feesR: number; rNet: number; barsHeld: number }`
  - `function simulateTrade(bars: readonly Bar[], plan: TradePlan, costs: CostModel): TradeResult`

- [ ] **Step 1: Write the failing tests** — hand-built bars, bullish plan entry 100, stop 98 (risk 2), legs 50 % @ 103 / 50 % @ 105, costs zero unless stated:
  - `never fills on the born bar` — a born bar with `low 99` and later bars above 100 → `cancelled` at expiry.
  - `fills a limit when low reaches the entry` → `entryPrice 100`.
  - `gap through the entry fills at the open` — fill bar opens at 99.5 → `entryPrice 99.5`.
  - `a fill bar touching the stop is a full loss` → `exitReason 'sl'`, `rGross ≈ -1` (relative to planned risk).
  - `stop first when stop and target share a bar` → `'sl'`, `rGross -1`.
  - `TP1 then break-even` — bar hits 103, a later bar hits 100 → `tp1Hit true`, `exitReason 'be'`, `rGross 0.75`.
  - `TP1 then final target` → `exitReason 'tp2'`, `rGross 0.5×1.5 + 0.5×2.5 = 2`.
  - `break-even starts the bar after TP1` — the TP1 bar also dips to 100 → not stopped at BE on that bar.
  - `gap through the stop exits at the open` — opens at 97 → `exitPrice 97`, `rGross -1.5`.
  - `time stop exits at the close` — `timeStopBars 3`, no touches → `exitReason 'time'`, exit at the 3rd bar's close after the fill.
  - `missed when the final target trades before the fill` → `kind 'missed'`.
  - `cancelled on a close beyond the far edge` (R9) and `cancelled after maxZoneAge`.
  - `costs in R` — maker 0.0002, taker 0.0005, slippage 0.0003: a stop-out costs `(0.0002×100 + (0.0005+0.0003)×98) / 2` R; TP legs pay maker on their fraction.
  - `funding is signed for futures and adverse for spot` — a long held over a +0.0001 point loses `0.0001×100/2` R, a −0.0001 point gains it; `{ adversePer8h }` charges per 8 h held for long and short alike.
  - `buildPlan` cases: proximal vs CE entry, §3.3 stop with `atr`, intraday target capped at 5R, undefined target → cap (R12), scalping legs 1.5R/2.5R.
- [ ] **Step 2: Run** `npx vitest run test/backtest-simulate.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `backtest/simulate.ts`. Per bar, in order: (pending) far-edge close → cancel, expiry → cancel, final target touched → missed, fill check; (open) gap-open stop, stop, then targets (not on the fill bar), BE move effective next bar, time stop at close. R measured against planned risk `|entry − stop|` of the plan.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** (after approval) — `"Simulate LPOI backtest trades with partial exits and costs"`

### Task 4: Variant runner, metrics, bootstrap

**Files:**
- Create: `backtest/variants.ts`, `backtest/metrics.ts`, `backtest/rng.ts`
- Test: `test/backtest-runner.test.ts`

**Interfaces:**
- Consumes: Tasks 2–3.
- Produces:
  - `rng.ts`: `function mulberry32(seed: number): () => number`
  - `variants.ts`: `interface Variant { id: string; entry: EntryVariant; exit: ExitVariant; filter: FilterVariant; ablate?: Ablation }`;
    `const MAIN: Variant` (id `"E:proximal|X:main|F:main"`); `function grid(): Variant[]` (24); `function ablations(): Variant[]` (6, ids `"ablate:<name>"`);
    `interface SymbolInput { series: Series; setups: Setup[]; costs: CostModel }`;
    `interface TradeRow { symbol; tf; variant; dir; poiId; score; breakdown: ScoreBreakdown; bornTime; entryTime?; entry; stop; tp1; target?; exitTime?; exitPrice?; exitReason: ExitReason | 'missed'; rGross?; feesR?; rNet?; barsHeld?; split; tp1Hit? }`;
    `function runVariant(inputs: SymbolInput[], style: StyleConfig, v: Variant, split?: Split): TradeRow[]` — one position per symbol per R18; cancelled orders produce no row.
  - `metrics.ts`: `interface Summary { trades: number; winRate: number; avgWinR: number; avgLossR: number; expectancyR: number; ci95?: { expectancy: [number, number]; winRate: [number, number] }; profitFactor: number; maxDdR: number; avgBarsHeld: number; missedPct: number; tp1Rate: number; breakevens: number }`;
    `function summarize(rows: TradeRow[]): Summary`; `function bootstrapCI(rows: TradeRow[], iters = 5000, seed = 42): Summary['ci95']`;
    `function withoutTopSymbol(rows: TradeRow[]): { symbol: string; expectancyR: number }`;
    `function equityCurve(rows: TradeRow[], riskPct = 0.01): number[]` (compounded, exit-time order).

- [ ] **Step 1: Write the failing tests:**
  - `grid has 24 variants and the main one first`; `ablations has 6`.
  - `one position per symbol` — two setups whose trades overlap on one symbol → only the earlier fill is kept; on two symbols → both kept.
  - `summarize` on rows with rNet `[2, -1, -1, 0.5]` and one missed row → `trades 4`, `winRate 0.5`, `expectancyR 0.125`, `profitFactor 1.25`, `maxDdR 2`, `missedPct 0.2`.
  - `bootstrapCI is deterministic and brackets the mean` — two calls equal; lower ≤ 0.125 ≤ upper.
  - `withoutTopSymbol` drops the symbol with the largest summed rNet.
  - `equityCurve compounds 1 % risk` — rNet `[1, -1]` → `[1.01, 0.9999]`.
- [ ] **Step 2: Run** `npx vitest run test/backtest-runner.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** the three files.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** (after approval) — `"Run LPOI backtest variants and summarise them"`

### Task 5: Placebo baseline

**Files:**
- Create: `backtest/placebo.ts`
- Test: `test/backtest-placebo.test.ts`

**Interfaces:**
- Consumes: `TradeRow`, `Setup`, `SymbolInput`, `buildPlan`/`simulateTrade`, `mulberry32`, ATR — export `function atrSeries(bars: Bar[], len: number): number[]` from `placebo.ts` using the engine's ATR recurrence (engine.ts lines 155–159: first value = TR, then mean until `len`, then Wilder).
- Produces: `interface PlaceboResult { style: Style; split: Split; setExpectancies: number[]; p95: number; ruleExpectancy: number; beats: boolean }`;
  `function runPlacebo(rows: TradeRow[], setupsById: Map<string, Setup>, inputs: Map<string, SymbolInput>, style: StyleConfig, v: Variant, n = 20, seed = 42): PlaceboResult[]` — per R16 and spec §5.

- [ ] **Step 1: Write the failing tests:**
  - `atrSeries matches the engine` — equals `snapshot().atr` of a fresh engine at 5 sampled bars of `randomWalk(500)`.
  - `placebo zones keep height, direction and rr` — every placebo plan: same `top − bottom`, same `dir`, born within ±200 bars, mid within ±3 ATR of `bornClose`, final target at the real `rr`.
  - `produces 20 set expectancies per split and a p95 by linear interpolation` — `[1..20]` → p95 `19.05`.
  - `is deterministic for a fixed seed`.
- [ ] **Step 2: Run** `npx vitest run test/backtest-placebo.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `backtest/placebo.ts`.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** (after approval) — `"Add a placebo baseline to the LPOI backtest"`

### Task 6: Factor analysis

**Files:**
- Create: `backtest/factors.ts`
- Test: `test/backtest-factors.test.ts`

**Interfaces:**
- Consumes: `TradeRow`, `summarize`.
- Produces: `const FACTOR_MAX: Record<keyof ScoreBreakdown, number>` (from engine types comments); `function scoreBuckets(rows): Array<{ bucket: '60-69' | '70-79' | '80-89' | '90+'; summary: Summary }>`;
  `function factorSplits(rows): Array<{ factor: string; atMax: Summary; below: Summary }>`;
  `function logisticRegression(X: number[][], y: number[], names: string[]): { names: string[]; coef: number[]; se: number[]; p: number[]; dropped: string[] }` (IRLS, intercept first, Wald p-value via a normal CDF);
  `function factorsMarkdown(style: Style, rows: TradeRow[]): string` (buckets, splits, regression table, proposed weights = each factor's max scaled by its positive coefficient share, labelled "recommendation only").

- [ ] **Step 1: Write the failing tests:**
  - `buckets trades by score`.
  - `logisticRegression recovers known coefficients` — 2,000 samples from `p = σ(−0.5 + 1.2·x1)` with `mulberry32(42)` → `coef[1]` within 0.2 of 1.2, `p[1] < 0.001`.
  - `drops a constant feature` → listed in `dropped`, no NaN coefficients.
  - `factorsMarkdown omits freshness` and contains every other factor name.
- [ ] **Step 2: Run** `npx vitest run test/backtest-factors.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `backtest/factors.ts`.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** (after approval) — `"Add factor analysis to the LPOI backtest"`

### Task 7: Protocol, outputs and CLI

**Files:**
- Create: `backtest/protocol.ts`, `backtest/output.ts`, `backtest/png.ts`, `backtest/cli.ts`
- Test: `test/backtest-protocol.test.ts`

**Interfaces:**
- Consumes: everything above.
- Produces:
  - `png.ts`: `function encodePng(width: number, height: number, rgba: Uint8Array): Buffer`; `function equityPng(curve: number[], width = 900, height = 360): Buffer`.
  - `protocol.ts`: `interface StyleResult { style: Style; meta: SeriesMeta[]; dropped: string[]; is: Record<string, Summary>; ablation: Record<string, Summary>; candidates: string[]; oos: Record<string, Summary & { status: 'ranked' | 'insufficient' | 'indicative'; passes: boolean; reasons: string[]; withoutTop: { symbol: string; expectancyR: number } }>; placebo: PlaceboResult[]; rows: TradeRow[]; equity: number[] }`;
    `function effectiveOosFrom(meta: SeriesMeta[], style: StyleConfig): { oosFrom: number; shifted: boolean }` — when no
    series starts by `period.from + 30 days`, the split moves to 65 % of the earliest-to-latest available span (spec §1),
    and `StyleResult` records it (`oosShift?: { from: number; to: number }`); tested by
    `shifts the split to 65/35 when the period is unavailable`. `cli.ts` passes the effective `oosFrom` into the
    `StyleConfig` before `collectSetups`, so setups are split once.
    `function runStyle(inputs: SymbolInput[], style: StyleConfig): StyleResult` — spec §6: grid + ablation on IS; candidates = top 3 by IS expectancy among variants meeting `minTrades.is` (R17 adds MAIN); OOS once; bootstrap; placebo for MAIN and candidates; §7 pass checks with reasons; rows written = MAIN on IS+OOS plus every OOS candidate.
  - `output.ts`: `function writeResults(dir: string, results: StyleResult[]): void` — files of spec §9 (`trades_<style>.csv`, `summary.json`, `placebo.json`, `factors.md`, `equity_<style>.png`, `REPORT.md` skeleton with the ranking tables, pass/fail reasons, ablation table, data-source table and placeholder headings "Temuan utama" and "Keterbatasan").
  - `cli.ts`: flags `--style <name|all>` (default all), `--date YYYY-MM-DD` (default today UTC), `--offline`; loads data (Task 1), collects setups, builds `SymbolInput`s (funding per R15), runs `runStyle`, writes to `backtest/results/<date>/`, prints progress per symbol.

- [ ] **Step 1: Write the failing tests** (synthetic `SymbolInput`s from `randomWalk`, a tiny `StyleConfig` with `minTrades {is: 1, oos: 1}`):
  - `encodePng writes a valid PNG` — signature bytes, IHDR width/height, and `zlib.inflateSync` of IDAT yields `height × (1 + 4·width)` bytes.
  - `picks at most three candidates from IS and always runs the main rule on OOS`.
  - `marks variants under the minimum as insufficient and does not rank them`.
  - `pass reasons name each failed criterion` — a summary with PF 1.1 → reasons include `"profit factor"`.
  - `two runs write identical files` — `writeResults` twice into two temp dirs → every file byte-identical.
  - `trades CSV has the spec columns in order` — header equals spec §9.1.
- [ ] **Step 2: Run** `npx vitest run test/backtest-protocol.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** the four files.
- [ ] **Step 4: Run** — Expected: PASS. Then the full suite, `npx tsc --noEmit`, `npx eslint backtest test` — Expected: all green.
- [ ] **Step 5: Smoke run** — `npm run backtest:lpoi -- --style position` — Expected: completes, writes the files, `summary.json` has `position`. Then the same command with `--offline` twice → identical files (`diff -r`).
- [ ] **Step 6: Commit** (after approval) — `"Add the LPOI backtest protocol, outputs and command"`

### Task 8: Full run and report

**Files:**
- Output only: `backtest/results/<date>/` (git-ignored)

- [ ] **Step 1: Run** `npm run backtest:lpoi` (all styles; expect ~10–20 min, mostly the first download). Expected: four styles in `summary.json`; read the progress log for symbols dropped or sources switched.
- [ ] **Step 2: Sanity checks** — per style: trade counts vs §7 minimums; % missed; no `NaN` in `summary.json`; spot-check 5 random trades in `trades_<style>.csv` against the candles (entry, stop, exit reason).
- [ ] **Step 3: Write the narrative** sections of `REPORT.md` in Indonesian from the files: the answer to "berapa winrate LPOI" per style (OOS, with CI), pass/fail per §7, three ablation findings, limitations (assumed costs, survivorship bias R6, dropped symbols, intrabar ambiguity, funding fallback). State results as they are, including when nothing passes.
- [ ] **Step 4: Present** the report to the user; nothing to commit (results are git-ignored).
