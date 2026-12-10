# Trade simulator: demo account, chart order lines, clearer statistics

Date: 2026-12-10. Status: approved on 2026-12-10.

Items marked **(proposal)** are the author's calls, not something the user asked for. Check
them first.

## Intent

The trade simulator measures results in R and pips, and draws orders with the chart's
position drawing tool. The user wants backtesting that feels like trading an account:

- a demo balance in USD for each backtest, next to R;
- leverage up to 150x;
- order lines on the chart that look and drag like order lines, not like drawings;
- an interface and statistics that a non-expert understands;
- every earlier backtest kept, and counted in the new statistics.

## Goals

1. A demo account per method: balance, equity, used margin, available.
2. Leverage 1x–150x, isolated margin, simulated liquidation.
3. Three ways to size a position: margin in USD, risk in percent of balance, risk in USD.
   No coin or lot quantity.
4. Order lines for entry, take profit, stop loss, and liquidation, separate from the
   drawing tools.
5. A bottom dock for the account, positions, history, and statistics; the side panel holds
   the order ticket and methods.
6. Statistics that answer plain questions first, plus a profit and loss bar per trade.
7. Existing data loads unchanged and appears in the new statistics.

## Non-goals

- Real orders or an exchange connection.
- Accounts, a server, or sync between devices.
- Cross margin, funding fees, slippage, partial closes, several take profits, adding to a
  position.
- The simulator on phones (unchanged: screens under 600 px do not get it).
- Saving open or pending orders across a reload (unchanged).

## Anti-goals

The work fails, even if it runs, when any of these happens:

- A saved trade is lost or rewritten.
- A figure that users already see in R or pips changes for an old trade.
- A beginner must understand margin arithmetic to place a trade.
- An estimated money value looks like a recorded one.

## Constraints

- `AGENTS.md`: the four-way gate; a headless core; the UI kit never imports the engine; all
  text through `msg()` with Indonesian strings in `src/locales/id.json`; CSS from tokens;
  no other product names; present before committing.
- The renderer is swappable, so order lines are an optional renderer capability.
- The simulator saves under the `vela.tradingSim` key of the shell's saved document (in the
  app, `localStorage`), and keeps candles and screenshots in IndexedDB.
- Today, loading drops any record that fails validation, and the next save writes the
  shorter list. New fields must never make an old or odd record invalid.

## Approaches

For the order lines:

| Approach | Gains | Costs |
|---|---|---|
| **Order lines as a chart feature (chosen)** | Smooth dragging, price-axis tags, in screenshots, fully separate from drawings | New renderer and public API surface; possible merge conflicts with upstream |
| HTML layer over the chart | Smaller core change | Needs new coordinate and repaint hooks; labels can lag while panning; screenshots need extra rasterizing |
| New drawing type for orders | Least work | Still a drawing: listed with drawings, removed with them, saved with the chart |

The user chose the first.

Other choices the user made, from mockups:

- Layout: account and positions in a bottom dock (not everything in the side panel).
- Statistics: the plain-language summary (not the dense dashboard), plus the per-trade
  profit and loss chart.

## Money model

Pure functions in `src/widget/trading-sim/`, with no DOM.

### Accounts

Each method is one account, and "No method" is one more **(proposal)**. **Continue** keeps
the balance; a new method starts fresh.

| Setting | Default **(proposal)** | Range |
|---|---|---|
| `startBalance` | 10,000 USD | above 0, at most 1e9 |
| `feeRate` (percent of position value, per side) | 0.05 | 0–1 |
| `estimateRisk` (USD at risk assumed for old trades) | 1% of `startBalance` | above 0 |

Settings live on the method card, and for "No method" in the simulator's settings. **Add
method** asks for a name and a starting balance (prefilled). An unset `estimateRisk` follows
1% of the start balance. Deleting a method or moving a trade (as today) moves the results to
the other account.

### Trade fields

New, all optional, on trades, pending orders, and order records:

- `notional`: position value in USD at entry.
- `leverage`: 1–150.
- `feeRate`: copied from the account at placement.
- `liquidated`: `true` on a liquidated trade.

A trade with valid `notional`, `leverage`, and `feeRate` is a **money trade**. Any other
trade is an **estimated trade**. Invalid new fields are removed from the record; the record
stays.

Position value in USD replaces a coin quantity, so one formula works for every symbol. It
ignores currency drift for symbols not quoted in USD or a USD stablecoin.

### Formulas

`d` is +1 for a long and −1 for a short; `f` is `feeRate / 100`.

- Margin: `notional / leverage`.
- Gross result: `notional × d × (exit − entry) / entry`.
- Fees: `f × notional × (1 + exit / entry)`.
- Net result: gross − fees.
- Liquidation price: `entry × (1 − d × (1 / leverage − 0.005))`. The 0.005 is one
  maintenance rate for every symbol; real venues use tiers **(proposal)**.
- Liquidated trade: net = `−(margin + f × notional)`.
- Estimated trade: net = result in R × `estimateRisk`, with no fees.

### Sizing

- **Margin:** `notional = margin × leverage`.
- **Risk in USD:** the amount lost if the original stop is hit, fees included
  **(proposal: what you type is what you lose)**:
  `notional = risk / (|entry − stop| / entry + f × (1 + stop / entry))`.
- **Risk in percent:** `risk = balance × percent / 100`, then as above.

The ticket remembers the last mode, amount, and leverage. First use: risk in USD, 1% of the
start balance, 10x **(proposal)**.

### Balance

- Balance = `startBalance` + the net results of the account's closed trades. It is computed,
  never stored, so moving or removing a trade recalculates it.
- Equity = balance + the net result of open positions.
- Used margin = margin of open positions and pending orders.
- Available = balance − used margin.
- A position's result, equity, and manual close use the last revealed close **of its own
  symbol**. This also fixes today's code, which takes the close of whatever symbol the chart
  shows (found by reading the code, not yet reproduced).
- Curves and "balance after" order trades by close time, as statistics do today.
- Moving or ending the replay still cancels open positions and pending orders with no
  result (unchanged).

The simulator refuses an order when its margin is above the available amount (and offers
the lowest leverage that fits), or when the balance is 0 or less.

### Liquidation

- The adverse exit of a long is the higher of the stop and the liquidation price (the lower
  for a short). A bar that reaches it closes the trade there. If the level is the
  liquidation price, ties included, the trade is saved with `outcome: 'sl'` and
  `liquidated: true`, so earlier releases still read it.
- A bar that reaches both the take profit and the adverse level takes the adverse level
  (unchanged rule).
- A stop beyond the liquidation price is allowed with a clear warning and a one-click
  **Use Nx** fix **(proposal)**. The ticket's stop row then shows the liquidation result. `N = floor(1 / (stop distance + 0.005))`, lowered by 1 if
  the stop would then sit on the liquidation price.

### R, pips, and wins

R, pips, and the win, loss, or breakeven classification stay price-based, as today. Fees
change only money. One exception: a liquidated trade's R is
`−(entry / leverage) / |entry − original stop|`, so R shows the share of the planned risk
that was lost.

## Order lines on the chart

A chart feature that knows nothing about the simulator.

- **Model (core):** lines with `id`, `price`, a semantic tone (`neutral`, `positive`,
  `negative`, `danger`), `label`, optional `value` text, `draggable`, `closable`; shaded
  zones between two prices from a start time to the right edge.
- **API:** `chart.orderLines.set(...)`, `.clear()`, `.supported`; events `orderLine:drag`,
  `orderLine:drop`, `orderLine:close`. The renderer port gets optional members and an
  `orderLines` capability.
- **Controlled:** while the user drags, the renderer shows the dragged price. The owner
  confirms by setting the lines again; otherwise the line returns.
- **Native renderer:** its own canvas above drawings and below the crosshair, included in
  screenshots. Order lines claim a press before drawings, except while a drawing tool is
  armed. A drag does not pan; Escape cancels it. Prices snap to the tick size. Lines have
  price-axis tags; a line out of view pins its tag to the pane edge. Lines never change
  autoscale. Touch gets larger hit areas.
- Order lines are not drawings: not listed, not saved, not in undo history.

### What the simulator draws

| State | Entry | Take profit | Stop loss | × on entry |
|---|---|---|---|---|
| Draft | drags for limit or stop orders | drags | drags | discards |
| Pending | fixed | fixed | fixed | cancels the order |
| Open | fixed | fixed | tightens only, never past the price | closes at market; click twice |

The liquidation line never drags and is hidden at 1x. Take profit and stop loss have no ×,
because both stay required **(proposal; the mockup showed one)**. Zones shade entry to take
profit and entry to stop. The entry of a market draft follows the current close.

The active chart shows the lines of orders on its symbol, on every timeframe, as drawings
do today. An order still moves only with bars of its own timeframe (unchanged). The
simulator stops creating position drawings; the drawing tool itself stays.

## Interface

### Side panel

Tabs **Order** and **Methods**.

The order ticket: method and available balance; **Buy / Long** or **Sell / Short**;
**Market** or **Limit / Stop**; size mode and amount; leverage slider with a number field;
take profit and stop loss with percent and R; trailing stop, tags, and note (as today); a
summary (position value, margin, liquidation price, result at take profit, result at stop,
fees); warnings with one-click fixes; **Place order**. Every money figure is net of fees.

### Bottom dock

A strip between the chart and the bottom bar.

- **Account bar:** Buy and Sell buttons with the price **(proposal: the mockup floated them
  over the chart, which the widget has no clean way to do)**, balance, equity, used margin,
  result since start in USD, percent, and R, and win rate.
- **Positions**, **Pending**, **History**, **Statistics** tabs, with counts.
- **History** keeps filters, notes, screenshots, export, import, and clear, and adds
  leverage, money result, and balance after each trade.
- **Statistics** enlarges the dock over the chart; **Shrink** returns.

The account bar shows the active method's account. **Buy** or **Sell** opens the order
ticket with a draft; without a replay, they offer to start one (as today).

The dock opens with the simulator, stays when the side panel closes, collapses to the
account bar, and has its own close button. Closing it hides only the view: trades keep
running, and their lines stay on the chart.

### Statistics

Filters: method (opens on the active one) and symbol. Unit switch: USD, R, percent of the
start balance.

1. Net result, percent, start and current balance, number of trades.
2. "How often do you win?": win rate and the split.
3. "Are wins bigger than losses?": average win and average loss.
4. "How far did you fall?": largest drawdown and longest losing streak.
5. Balance after each trade.
6. Profit and loss per trade (newest 50).
7. "What to learn": sentences from fixed rules:
   - profit or loss against win rate and the size of wins;
   - fees at 10% or more of gross profit;
   - long against short, with at least 5 trades each;
   - liquidations, if any;
   - fewer than 20 trades says little;
   - how many trades have estimated money values.
8. **Details** (closed by default): the current technical figures, including R, pips,
   streaks, the reward-to-risk table, and pip size, plus fees, liquidations, largest loss,
   and average leverage.

With **All methods** or a symbol filter, the trades are not one account's history: show the
cumulative result from 0 and hide balance and percent **(proposal)**.

A figure that includes estimated trades carries `≈` and a footnote.

## Existing data

- The saved key and its shape stay: `trades`, `orders`, `pipSizes`, `settings`, `methods`.
- No migration. Old records are written back as they were. Money values for estimated
  trades are computed on screen only.
- The new version marks what it saves with `schema: 2`.
- **Safety copy (proposal):** the first time it loads data without that mark, it keeps the
  original `trades` and `orders` under a separate key in the same document. Nothing reads
  it. **Clear history** removes it too. A later release can drop it.
- Backup files: version 2 adds the new fields and account settings; versions 1 and 2 import.
  The previous release refuses a version 2 file instead of dropping data silently. The
  dataset export gets the new fields and a new schema number.
- If the app is rolled back, trades survive, liquidated ones show as stopped, and account
  settings return to defaults.

## Testing

- Unit: sizing, fees, liquidation price and precedence, balance, estimates, statistics
  rules.
- Data: a fixture in today's saved format and a version 1 backup load, save, and keep every
  record identical.
- Renderer: hit testing, drag, snap, and controlled return.
- Playground, in a real browser: place a trade, drag the stop and see the ticket follow,
  step to a liquidation, check the screenshot shows the lines, load old data and see it in
  the statistics.

## Delivery

Each stage passes the gate and is shown to the user before commit.

1. Split `sim-panel.ts` into a session controller and views, with no behavior change.
2. Order lines in the chart, proven in the playground without the simulator.
3. Money model and saved data, with the fixtures.
4. New order ticket on order lines.
5. Bottom dock.
6. Statistics.
7. Indonesian text and changelog. Then ask about `docs/user/trading-tools.md`, the API
   docs, and the agent skills.

## Left to the builder

Pixel layout, dock height, hit tolerances, message wording, leverage shortcuts, module
names, and how the split in stage 1 is cut.
