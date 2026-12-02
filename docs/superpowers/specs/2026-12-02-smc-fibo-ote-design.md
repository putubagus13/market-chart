# SMC Fibo OTE indicator: design

Status: approach approved by the user on 2026-12-02 (native indicator with an incremental engine). The rules below are
the user's own trading rules (written by the user, reviewed in their "Indikator SMC + Fibonacci — Review Aturan"
note), so there is no licence concern in following them closely.

## Intent

ChartLab users want an entry-signal study built on one rule set: draw the Fibonacci range of the external swing, wait
for a pullback into the 0.618–0.786 zone, require confluence (an order block and/or support/resistance) and enough
internal structure first, then signal BUY/SELL on an internal change of character, with stop and targets.

## Approaches considered

1. **Classic indicator** (like Smart Money Concepts): recomputes the whole history each time; no alerts (the classic
   adapter does not forward them); repaint has to be guarded by hand.
2. **Native indicator with an incremental engine** (like Liquidity POI Score, chosen): a state machine fed one closed bar
   at a time, as the rules are written; alerts through the native context; closed bars only, so nothing repaints.

## Decisions

- Native indicator type `smcfibo`, title "SMC Fibo OTE", short title "SMC Fibo", overlay, beta, `waitsForHistory`.
- Pure engine (`SmcFiboEngine`, one candle per `update`) + pure drawing module + thin indicator class, as in
  `liquidity-poi/`. The engine sees closed bars only; the chart's last bar is still forming and goes in when the next opens.
- Pivots use the repo's SMC tie rule (`smc-core.ts`): a high beats the `length` bars before it and is not beaten by the
  `length` after it; lows mirror it. A pivot is known `length` bars later.
- ATR is Wilder's (RMA) over `atrLen` (14), seeded with the mean of the first `atrLen` true ranges. Until it exists the
  setup machine does not advance (structure, pivots and order blocks still run).
- Scans for an extreme (lowest low / highest high since a bar) look back at most 2,000 bars; on a tie the most recent bar wins.
- Not in version 1: FVG confluence, higher-timeframe bias, S/R "flip" levels. Liquidity-sweep is used only to place the stop.

## Per-bar order (the engine's `update`)

1. Append the candle; update ATR.
2. Pivots. A swing pivot (length `swingLen`) confirmed on this bar sets the latest swing high or low (unbroken) and joins
   the S/R list (latest 30 kept). An internal pivot (length `internalLen`) sets the latest internal high or low (unbroken).
3. Order-block mitigation: a bullish block is dropped when a close is below its bottom, a bearish one when a close is above its top.
4. Swing structure. A close above the unbroken swing high is a bullish break (a CHoCH when the swing trend was bearish, else
   a BOS); a close below the unbroken swing low is the bearish mirror. Each pivot breaks once. A break (bullish case):
   strong low = lowest low from the broken pivot's bar to now; weak high = highest high from the strong low's bar to now;
   the setup is replaced by a new one (direction 1, state *waiting*, 0 internal breaks); an order block is added from the
   broken pivot's bar (the candle with the lowest low in that span; zone = its high–low; bearish mirrors with the highest high).
5. Internal structure, same rule with the internal pivots: a bullish internal break adds an order block from the broken
   pivot's bar and is a CHoCH when the internal trend was bearish (bearish mirrors).
6. The setup machine (skipped on a bar that had a swing break, and while ATR is not defined). Direction `d` (1 long, -1
   short); `range = |extreme − anchor|`; a level `x` is the price `extreme − d·range·x`.
   - A new weak high/low (`high > extreme` long, `low < extreme` short) → extreme and its bar update, state *waiting*,
     internal breaks 0 (the fibo is redrawn). This applies in every state, so a cancelled or signalled setup revives.
   - Else if the state is not *cancelled* and the close passes the strong low/high → *cancelled*.
   - Else, state *waiting*: count an internal break against the pullback (a bearish one for a long, bullish for a short).
     "Touched" = the bar's low (high for a short; or its close in `close` mode) reaches the entry level. On a touch, the
     setup needs `breaks ≥ minBreaks` **and** confluence on the zone between levels 1 and 3; if both hold → *in zone*
     (remember the touch bar and the sweep extreme = the touch bar's low/high), else → *cancelled* with a skip record
     (which of structure/confluence was missing, and the break count).
   - Else, state *in zone*: widen the sweep extreme (lower low / higher high). An internal CHoCH in the setup's direction,
     on a bar at most `maxBars` after the touch bar → *signalled*: stop = sweep extreme − d·`slBufferAtr`·ATR, TP1 = the
     extreme (level 0), TP2 = extreme + d·range·`tp2Extension`; emit a signal. Past `maxBars` with no CHoCH → *cancelled*.
   - *Signalled* and *cancelled* do nothing more until a new extreme or a new swing break.
7. Confluence on a zone [a, b] (± `toleranceAtr`·ATR): an order block of the setup's direction overlaps it, and/or an S/R
   level lies inside it, per the mode (`either`, `both`, `ob`, `sr`, `none`).

## Output

- Active setup: the fibo lines (0, 0.5, the three entry levels, and 1), the zone box between levels 1 and 3, and a status label
  (waiting for pullback with the break count; in zone with the bars left; signalled; cancelled).
- Order-block boxes, only those within `maxDistanceAtr` (default 10) ATRs of the last close so far-away blocks do not
  stretch the price scale; swing BOS/CHoCH lines with labels; BUY/SELL labels; SL/TP1/TP2 lines (latest 20 signals); a ✕
  with a tooltip for each skipped setup. At most the latest 100 signals, skips and swing breaks are kept and drawn.
- Alerts (live data only): `BUY|SELL · SL x · TP1 y · TP2 z`.
- Inputs (defaults): swing length 50, internal length 5; levels 0.618 / 0.705 / 0.786; entry level "Level 1"; touch
  "Wick"; confluence "OB or S/R"; tolerance 0.25 ATR; minimum internal breaks 2; CHoCH window 30 bars; SL buffer 0.1 ATR;
  TP2 extension 0.27; toggles for fibo, order blocks, structure labels, risk lines, skipped setups, alerts; colours
  bullish `#089981`, bearish `#F23645`, fibo `#787B86`.

## Left to the builder

Label placement, line widths, the exact drawing ids, and wording of tooltips, as long as the tests pin the behaviour.
