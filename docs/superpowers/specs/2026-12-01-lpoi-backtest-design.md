# LPOI rule backtest — design

Status: draft, from the user's brief (`CLAUDE_CODE_BACKTEST_LPOI.md`, 2026-12-01), translated, plus the
rulings in §11 that the brief leaves open. A later phase (users backtesting their own rules through an MCP
server) is out of scope; §11 R1–R2 keep that door open.

**Question this answers:** does the Liquidity POI Score indicator, traded with fixed rules, have a positive,
stable expectancy out of sample — and what is its win rate?

## 0. Principles

1. Success = expectancy in R per trade after costs, not win rate. Rank by OOS expectancy, then profit factor,
   then max drawdown. Win rate is reported alongside.
2. The rules are a hypothesis; the backtest confirms or refutes it.
3. Every rule set is compared with a random placebo baseline (§5).
4. The variation grid is fixed (§4). No extra variations without reporting them.
5. No lookahead: decisions use data up to a candle's close only.

## 1. Data

| Style | Chart TF | HTF | Symbols | Period | In-sample (IS) | Out-of-sample (OOS) |
| --- | --- | --- | --- | --- | --- | --- |
| scalping | 5 | 60 | BTCUSDT, ETHUSDT, SOLUSDT | 2025-01-01 → 2026-11-30 | 2025-01-01 → 2025-12-31 | 2026-01-01 → 2026-11-30 |
| intraday | 15 | 240 | BTC, ETH, SOL, BNB, XRP, DOGE, ADA, AVAX, LINK, SUI (USDT perp) | 2023-01-01 → 2026-11-30 | 2023-01-01 → 2025-06-30 | 2025-07-01 → 2026-11-30 |
| swing | 240 | D | 20 liquid non-stable assets (§11 R6) | 2021-01-01 → 2026-11-30 | 2021-01-01 → 2024-06-30 | 2024-07-01 → 2026-11-30 |
| position | D | W | 30 liquid assets with ≥ 3 years of data (§11 R6) | 2019-01-01 → 2026-11-30 | 2019-01-01 → 2023-12-31 | 2024-01-01 → 2026-11-30 |

- Source: the chart's own Binance data (USDⓈ-M futures when available, else spot). Record the source per symbol.
- Drop volume-0 candles; count time gaps. Report both.
- HTF candles from the same source, passed to `createHtfBias(htfCandles, htfMs, ltfMs)`.
- Warm-up: discard signals in the first 2 × `swingLen` bars of each symbol.
- If a period is unavailable, use the longest available and shift the IS/OOS split proportionally (≈ 65 % / 35 %);
  record it.

## 2. Engine config per style

| Param | scalping | intraday | swing | position |
| --- | --- | --- | --- | --- |
| swingLen | 30 | 50 | 50 | 30 |
| internalLen | 3 | 5 | 5 | 5 |
| atrLen | 14 | 14 | 14 | 14 |
| eqTolAtr | 0.1 | 0.1 | 0.1 | 0.15 |
| dispRangeAtr | 1.5 | 1.5 | 1.5 | 1.5 |
| bosWindowBars | 15 | 15 | 15 | 12 |
| maxZoneAge | 288 | 384 | 180 | 300 |
| usePeriodLevels | true | true | true | false |
| killzonesUtc | [[7,10],[12,15]] | [[7,10],[12,15]] | [] | [] |
| scoreThreshold | 70 | 60 | 60 | 65 |
| htfBiasAt | 1H | 4H | 1D | 1W |

Everything else: `DEFAULT_CONFIG`. The engine and its score weights are not changed.

## 3. Main rule set

### 3.1 Setup filters (all must hold; fields of the `POI` at creation unless §11 says otherwise)

| Filter | scalping | intraday | swing | position |
| --- | --- | --- | --- | --- |
| score | ≥ 70 | ≥ 60 | ≥ 60 | ≥ 65 |
| breakdown.sweep | ≥ 15 | ≥ 10 | ≥ 10 | ≥ 15 |
| breakdown.htf | = 10 | = 10 | = 10 | = 10 |
| breakdown.premiumDiscount | > 0 | > 0 | > 0 | > 0 |
| poi.rr | ≥ 2 | ≥ 2 | ≥ 2 | ≥ 2 |
| breakdown.structure | any | any | ≥ 11.25 | ≥ 11.25 |
| breakdown.session | = 5 | any | any | any |
| entry state | first touch | first touch | first touch | first touch |
| min stop distance | risk ≥ 0.30 % of price | risk ≥ 0.20 % | any | any |

### 3.2 Entry

- Limit order placed on bar `bornBar + 1` at the proximal edge (`top` bullish, `bottom` bearish).
- Valid until: filled; the POI is invalidated or expired; price reaches the target before entry ("missed");
  `maxZoneAge` bars have passed.
- Fill: bullish when `low ≤ entry` on a bar > `bornBar`; bearish when `high ≥ entry`.
- A bar that opens beyond the entry (gap through it) fills at that bar's open.

### 3.3 Stop

Bullish `bottom − 0.1 × ATR(bornBar)`; bearish `top + 0.1 × ATR(bornBar)` (the engine's own `rr` stop).

### 3.4 Take profit (main)

- scalping: 50 % at 1.5R, rest at 2.5R; stop to break-even after TP1.
- intraday: 50 % at 2R, stop to BE, rest at `poi.target` capped at 5R.
- swing: 50 % at 2R, stop to BE, rest at `poi.target` capped at 8R.
- position: 33 % at 2R, stop to BE, rest at `poi.target` capped at 12R.

### 3.5 Time stop (exit at close)

scalping 36 bars · intraday 96 · swing 90 · position 120.

### 3.6 Simulation

- One position per symbol.
- 1 % equity risk per trade for the equity curve; metrics in R.
- Stop and target touched in the same candle: stop first. A fill bar that touches the stop: full loss.
- Costs (in R, after which all R figures are stated):
  - maker 0.02 % for the limit entry and TP legs;
  - taker 0.05 % + slippage for the stop and the time stop (slippage: scalping 0.03 %, intraday 0.02 %,
    swing/position 0.01 %);
  - funding for swing/position: historical when available, else 0.01 % per 8 h against the position.

## 4. Grid (per style, ≤ 24 combinations)

- Entry: A proximal edge (main) · B CE (zone midpoint).
- Exit: A §3.4 (main) · B full TP at 2R · C full TP at `poi.target` (cap per §3.4).
- Filter: A main · B + inducement swept (`breakdown.inducement = 5`) · C tier A only (score ≥ 80) · D loose (no HTF).

Ablation (main rule set only): rerun with one filter removed at a time — sweep, HTF, P/D, rr, structure, session.

## 5. Placebo

For each main-rule trade, 20 placebo trades: same symbol and direction; a zone of the same height at a random price
within ±3 ATR of the price at POI birth, born at a random bar within ±200 bars; same entry, stop, TP, time-stop and
cost rules. A rule has an edge when its OOS expectancy exceeds the 95th percentile of the placebo distribution.

## 6. Protocol

1. The simulator is a separate module; the engine is used as is.
2. Unit tests for limit fill, gap fill, intrabar ambiguity, BE after TP1, time stop, costs — at least one per rule.
3. Run every variation on IS only. Pick at most 3 candidates per style by IS expectancy among those with enough
   trades (§7).
4. Run only the candidates on OOS, once. No retuning after seeing OOS.
5. Bootstrap 5,000× over OOS trades → 95 % CI for expectancy and win rate.
6. Factor analysis (§8) over IS + OOS main-rule trades.

## 7. Validity and pass criteria

| | scalping | intraday | swing | position |
| --- | --- | --- | --- | --- |
| min IS trades | 300 | 200 | 100 | 40 |
| min OOS trades | 150 | 100 | 50 | 20 |

Below minimum: "insufficient sample", not ranked. Position with < 40 OOS trades: "indicative".

A rule passes on OOS when: expectancy > 0.10R after costs and the CI lower bound > 0; profit factor > 1.2;
max drawdown < 20R; it beats the placebo; expectancy stays > 0 after removing the symbol with the largest
contribution.

## 8. Factor analysis (per style, main-rule trades IS + OOS)

- Expectancy and win rate per score bucket: 60–69, 70–79, 80–89, 90+.
- Per `breakdown` factor: expectancy when at its maximum vs when below it.
- Logistic regression `win ~ sweep + displacement + structure + fvg + pd + htf + inducement + room + session`
  (no freshness): coefficients and p-values.
- Proposed weights, as a recommendation only — not applied to the engine.

## 9. Outputs — `backtest/results/<YYYY-MM-DD>/`

1. `trades_<style>.csv`: symbol, tf, variant, dir, poi_id, score, every breakdown factor, born_time, entry_time,
   entry, stop, tp1, target, exit_time, exit_price, exit_reason (tp1/tp2/sl/be/time/missed), r_gross, fees_r,
   r_net, bars_held, split.
2. `summary.json`: per style × variant × split — trades, win rate, avg win R, avg loss R, expectancy R, 95 % CI,
   profit factor, max DD R, avg bars held, % missed.
3. `placebo.json`: placebo expectancy distribution per style.
4. `factors.md`: §8 and proposed weights.
5. `REPORT.md`, in Indonesian: OOS ranking per style; pass/fail per §7 with reasons; the 3 key ablation findings;
   an equity-curve PNG of the best rule per style; limitations. Never claim guaranteed profit; report results as
   they are, including when nothing passes.

## 10. Constraints

- Do not change `engine.ts` or score weights. An engine bug: failing test, minimal fix, report it.
- Do not optimise engine parameters here.
- Deterministic: the same run yields the same files (fixed seed 42).

## 11. Rulings (decisions the brief leaves open)

- **R1 Form.** A command-line batch run (`npm run backtest:lpoi`), not an MCP server. The data, signal, simulation
  and statistics modules are pure functions of their inputs, so a later MCP server (local or hosted) or an in-app
  panel wraps them unchanged.
- **R2 Location.** `backtest/` at the repo root, outside `src/` so it never ships in the library. Tests in
  `test/backtest-*.test.ts`. `backtest` joins `tsconfig.json` `include`. Scripts run with `tsx` (new devDependency).
  `backtest/.cache/` and `backtest/results/` are git-ignored.
- **R3 Data access.** Through `BinanceProvider.getBars` — the code the chart uses — one calendar month per call,
  each window cached to disk. `getBars` fails soft (returns `[]`), so an empty window inside a symbol's listed span
  is retried 3× (2 s, 4 s, 8 s) and then recorded as a gap. ≥ 250 ms between requests. Funding history from
  `fapi/v1/fundingRate`, paginated and cached.
- **R4 Source per symbol.** Futures (`<SYMBOL>.P`) unless spot covers ≥ 30 more days of the style's period; then spot
  for the whole series. Recorded per symbol.
- **R5 Cleaning.** Volume-0 candles dropped; gaps (a step larger than one interval) counted, not filled.
- **R6 Asset lists (fixed, as of 2026-12-01; survivorship bias is a stated limitation).**
  Swing: BTC ETH BNB SOL XRP DOGE ADA AVAX LINK DOT LTC BCH TRX ATOM NEAR UNI ETC FIL AAVE XLM (USDT).
  Position: the swing 20 + HBAR VET ALGO ICP THETA EOS XTZ SAND MANA GRT; a symbol with < 3 years of data inside
  the period is dropped and listed.
- **R7 Engine run.** One continuous engine run per symbol over the whole period; trades are split IS/OOS by the POI's
  born time.
- **R8 Filter timing.** Filters read the `poi_created` copy, except inducement (filter B), which reads the
  `poi_tapped` copy (the engine stops tracking inducement once a POI is tapped). No tap → filter B fails.
- **R9 Cancellation.** The runner checks invalidation itself with the engine's rule (a close beyond the far edge on a
  bar after `bornBar`), because the engine may evict a POI past `maxPois`. Expiry = `maxZoneAge` bars after
  `bornBar` without a fill.
- **R10 Intrabar.** On the fill bar only the stop is checked. TP1 moves the stop to entry from the next bar. A bar that
  opens beyond the stop exits at its open; a target fills at its own price, even on a gap.
- **R11 Missed.** Before the fill, price reaching the rule's final target level (bullish `high ≥` it, bearish
  `low ≤` it) cancels the order as "missed".
- **R12 No target.** When `poi.target` is undefined (possible only when the rr filter is ablated) the final target is
  the style's cap (5R, 8R, 12R; scalping has no target rule).
- **R13 Exit reasons.** `tp1`, `tp2` (the final target, also for full-TP variants), `sl`, `be`, `time`; `missed`
  rows are written too, with no R.
- **R14 Win.** A win is `r_net > 0`. Break-even exits and the TP1 hit rate are reported separately.
- **R15 Costs in R.** Each leg's fee = rate × fill price × leg fraction ÷ risk per unit. Historical funding is applied
  signed at each funding time while the position is open (a long pays positive rates). Spot-sourced symbols use the
  fallback 0.01 % per 8 h against the position.
- **R16 Placebo.** Placebo set k = the k-th placebo of every real trade → 20 set expectancies per style and split. The
  placebo zone's stop uses ATR at its own born bar; its target keeps the real POI's `rr`. Placebo trades skip the
  one-position rule. Edge = OOS expectancy > the 95th percentile (linear interpolation) of the 20 OOS set
  expectancies.
- **R17 OOS set.** The top-3 IS candidates plus the main rule set (pre-registered, so §8 has main-rule OOS trades).
  Ablation runs on IS only.
- **R18 One position per symbol.** Every setup is simulated independently; trades are then accepted in fill order,
  skipping any that fills while an accepted trade on the same symbol is open.
- **R19 Equity curve.** A PNG from a small built-in encoder (`node:zlib`), no text; axis values go in REPORT.md.
  Compounded 1 % risk on `r_net`; max drawdown in R on cumulative `r_net` in exit-time order, pooled across symbols.
- **R20 Regression.** Logistic regression by IRLS with Wald p-values; a constant feature is dropped and listed.
- **R21 Determinism.** Seeded PRNG (mulberry32, seed 42) for placebo and bootstrap; rows sorted by
  (symbol, born_time, variant); numbers written with 6 decimals.
- **R22 Simulator.** The trading simulator's `sim-engine.ts` is not reused: partial exits, break-even, time stops and
  costs are not in it.
