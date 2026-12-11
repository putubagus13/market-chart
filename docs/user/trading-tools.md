# Trading tools: replay, watchlist, and trade simulator

The workspace ships three tools for working through a trading plan: bar replay controls, a
watchlist, and a trade simulator for backtesting by hand. They are built on the same public
seams a plugin uses (a topbar action, a widget attachment, side panels, and saved state), so
they appear in every `VelaWorkspace` (and `VelaWidget`) without any option.

## Bar replay controls

Click **Bar replay** in the topbar, then click a bar on the chart. The chart rewinds to that
bar and a replay strip appears above the bottom bar. From the strip you can:

- **Select bar** — pick another start bar with a click on the chart.
- **Go to date** — pick a day from a calendar. The chart rewinds to the start of that day
  (UTC), so its first bar is the next one revealed; if the loaded history does not reach that
  far, older bars load first.
- **Play / Pause** — reveal one bar per tick at the chosen **speed**: 0.5×, 1×, 2×, 3×, 5×,
  or 10× (10× reveals ten bars a second).
- **Forward one bar** — reveal exactly one more bar.
- **Exit replay** (×) — bring the full history back and resume live updates.

The strip shows the replay's current bar time and how many bars are left. It drives
[`ws.replay`](./workspace.md#bar-replay-across-the-grid), so in a multi-chart layout every chart replays on one
clock. A replay never extends the history by scrolling back.

## Watchlist

Open **Watchlist** from the panel buttons in the topbar. A fresh watchlist starts with the
chart's symbol and a few major pairs that your data sources list.

- **Add a symbol**: type its ticker in the box at the top and press Enter, or click **+** in
  the panel header to add the symbol the chart shows. A ticker no data source lists is refused
  with a message.
- **Show a symbol**: click its row (or focus it and press Enter). The row of the symbol on the
  active chart is highlighted.
- **Reorder**: drag a row onto another.
- **Remove**: hover a row and click its ×, or focus it and press Delete.

Each row shows the last price and the change against the previous daily close. Prices refresh
every 30 seconds while the panel is open. The list is saved with the rest of the workspace
when you use `persist`.

## Trade simulator

Open **Trading simulator** from the panel buttons. The order ticket opens as a full-height panel
on the right, and the [account dock](#the-account-dock) opens under the chart. Trades run on a
bar replay, so start one first (the panel offers a **Start bar replay** button). The money is a
demo balance in USD: nothing goes to an exchange.

1. Click **Buy / Long** or **Sell / Short** on the **Order** tab, or **Buy** / **Sell** in the
   dock. The replay pauses and the order appears on the chart as lines for its entry, take
   profit, and stop loss, with what each level is worth in money and in R (multiples of the
   risk). The stop starts one average true range (14 bars) from the entry, and the target twice
   as far, for a 1:2 risk:reward.
2. Drag the stop and target lines, or type their prices. A line you can drag shows a grip on its
   label.
3. Choose the [size and leverage](#size-and-leverage).
4. Click **Place buy order** or **Place sell order**. A market order fills at the current close.
5. Play or step the replay. When a revealed bar reaches the stop or the target, the trade closes
   there and a message reports the result. If one bar reaches both, the trade closes at the
   stop: a bar does not show which level came first, and assuming the worse one keeps the
   statistics honest.

To drop an order that you have not placed, click **Cancel** or the × on its entry line. The
order also goes away when you switch the chart to another symbol.

### Size and leverage

**Position size from** sets what the **Amount** field means:

| Choice | The amount is |
| --- | --- |
| **Margin $** | The money you put up. The position is that amount times the leverage. |
| **Risk %** | What you lose at the stop, in percent of the balance, fees included. |
| **Risk $** | What you lose at the stop, in dollars, fees included. |

Leverage runs from 1x to 150x, with buttons for common values. An account starts with a risk of
1% of its start balance at 10x, and the simulator remembers your last choice. When you switch
between the three choices, the position keeps its size and the amount is converted.

Before you place, the ticket shows the position value, the margin, the liquidation price, the
fees, and the result at the stop and at the target. It does not place an order, and says why,
when:

- The available balance does not cover the margin. A button applies a leverage or an amount
  that fits.
- The account has no balance left.
- The amount is missing, or the stop and the target are not on opposite sides of the entry.

When the stop lies beyond the liquidation price, the ticket warns you and offers a leverage that
puts the stop first. You can still place the order.

### Liquidation and fees

Above 1x, a position has a liquidation price, drawn as its own line. It is the price where the
loss reaches the margin minus a maintenance margin of 0.5% of the position value. One rate
applies to every symbol; exchanges use tiers, so read it as an approximation. When a bar reaches
the liquidation price before the stop, the trade closes there, loses its whole margin and the
entry fee, and History marks it **Liquidated**.

The fee is 0.05% of the position value on each side unless you change it, and every money figure
is net of fees. The simulator does not model funding, spread, or slippage.

### Limit and stop orders

Choose **Limit / Stop** to wait for a price instead of trading at the close. Type the **Limit
price**, or drag the entry line: the field and the line follow each other. A new order starts
half an average range from the price, below it for a buy and above it for a sell.

The entry line names the order from its side and price. A buy below the price (or a sell above
it) is a **limit** order. The other side waits for a breakout and is a **stop** order. A price
equal to the current close is refused: choose **Market** for that.

A placed order waits on the **Pending** tab, holds its margin, and its lines are locked: to
change it, cancel it with **Cancel order** or the × on its entry line. It fills at its price
when a later bar of the replay reaches that price, even if the price gaps past it. The bar that
fills an order can close it only at its stop or liquidation price, never at its take profit,
because a bar does not show whether the fill or the target came first.

### Adjusting a running trade

An open trade is on the **Positions** tab and on the chart. You can move its stop while the trade
runs, to cut the risk:

- Drag the stop line, or open the position's details, then type a **Stop loss** price or click
  **SL → break-even**.
- A stop can only move **closer to the price**, and it must stay beyond the current price. A
  looser stop, or one the price has already reached, is refused with a message and the stop
  stays. The entry and the take profit are fixed.
- The details show the stop the trade started with once you move it.

To close a trade at the current close, click **Close** on the **Positions** tab, or click the ×
on its entry line twice.

Results in R are always measured against the **original** stop. A trade closed at a stop that
was moved to break-even is 0R, and one closed at a stop moved into profit is a gain of less
than 1R, whatever the stop's distance was when it closed.

### Trailing stop

Switch on **Trailing stop** and set a distance in percent of the price, when you place the order
or later in the position's details. The stop then follows the best price since the trade opened:
it rises with a long (falls with a short) and keeps that distance from the best price. It never
moves away from the price again, so a profit that has built up does not fall back to
break-even. A trailing stop starts from the stop you set and moves only once it is closer to the
price than that stop. A bar moves the trail only for the **next** bar: the stop that stood
before a bar is the one that bar is tested against.

Moving the replay to another bar, or leaving it, cancels the open trades and the pending orders:
they are not recorded.

The order lines show on every timeframe of the symbol, but a trade or order moves only with bars
of the timeframe you placed it on. The lines are not drawings, so the Long/Short Position
drawing tool stays free for your own analysis.

### The account dock

The dock under the chart shows the account of the active method:

| Figure | What it is |
| --- | --- |
| **Balance** | The start balance plus the net result of every closed trade. |
| **Equity** | The balance plus what the open positions would net if closed now. |
| **Used margin** | The margin that open positions and pending orders hold. |
| **Since start** | The change of the balance in money and percent, and the net result in R. |
| **Win rate** | The share of closed trades that gained. |

Below are the **Positions**, **Pending**, **History**, and **Stats** tabs. Open a row's details to
see and change more. You can collapse or close the dock: the trades and their lines stay. Open
the panel again, or place an order, to bring the dock back.

### Methods and accounts

Group your backtests by the way you trade. On the **Methods** tab, type a name such as `S&R` or
`Breakout`, set a start balance, and select **Add method**. Each method gets a card with its
number of trades, win rate, net result in R, balance, and where its last replay stood (symbol,
timeframe, and bar).

Each method has its own demo account, and trades without a method share the **No method**
account. Open **Account** on a card to set:

| Setting | Default | Applies to |
| --- | --- | --- |
| **Start balance, $** | 10,000 | Every balance of the account. |
| **Fee per side, %** | 0.05 | Orders you place after the change. |
| **Risk assumed for older trades, $** | 1% of the start balance | Trades saved without a size. |

A trade saved without a size, from an earlier version, counts as its result in R times the
assumed risk. A money figure that includes such a trade carries **≈**.

- **Choose the active method** with the **Method** menu at the top of the **Order** tab. Every
  order you place joins the active method, and keeps it even if you switch methods before a
  pending order fills.
- **Continue** on a card makes that method active, switches the chart back to its last symbol
  and timeframe, and starts the bar replay again at its last bar. If the symbol cannot be
  opened (for example, its data source is blocked on your network), the method still becomes
  active and a message explains why the replay did not start.
- **Move a trade** to another method with the **Method** menu in its details on the **History**
  tab.
- **Rename** a method from its card, or **Delete method** (click twice to confirm). Its trades
  are kept and move to **No method**.

Methods and account settings are saved with the workspace and in the backup file.

### History

Closed trades go to the **History** tab, newest first, each with its result in money and in R,
its entry and exit, how it closed, its levels, and the balance it left. A trade's details hold
its tags, note, method, screenshots, risk:reward, and result in pips. The **Symbol** and
**Method** menus narrow the list; the same market written with or without its exchange
(`binance:BTCUSDT`, `BTCUSDT`) counts as one. The filters change only what the list shows:
exports and **Clear history** still cover every trade.

Remove one trade with its trash button, or every trade with **Clear history** (click twice to
confirm). Balances and statistics follow the trades that remain. The trades are saved with the
rest of the workspace when you use `persist`. The candles and screenshots of each trade are kept
in your browser (see [Trade journal and dataset](#trade-journal-and-dataset)).

### Statistics

The **Stats** tab opens over the chart; **Shrink** returns to the chart. At the top:

- **Method** shows one method, all of them, or the trades with no method. It follows the active
  method until you pick one.
- **Statistics for** scopes the figures to all symbols or to the chart's symbol.
- **$**, **R**, **%** sets the unit. **%** is available when the figures belong to one account:
  all symbols, and one method (or no methods at all).

The page answers four questions, then shows the detail:

- **Profit or loss?** The net result and the number of trades and, for one account, the change
  in percent and the balance from start to now.
- **How often do you win?** The share of winning trades, with wins, losses, and breakeven
  trades (closed exactly at their entry).
- **Are wins bigger than losses?** The average win beside the average loss.
- **How far did you fall?** The largest fall of the running result from its highest point, and
  the longest losing streak.
- **Balance after each trade** is a line through every trade. When the figures cover more than
  one account, it is **Result after each trade**.
- **Profit and loss per trade** is one bar per trade, the newest 50.
- **What to learn** puts the figures into short sentences.

**Details for analysis** holds the rest:

- Average result per trade, net pips, maximum drawdown, losing and winning streaks, total
  trades, fees paid, liquidations, largest loss, and average leverage.
- **Target ratios**: for each risk:reward from 1:1 to 1:5, how often trades moved that far in
  their favor before their stop, and the expectancy (the average result per trade in R, had
  every trade used that target). The **Recommended** ratio is the one with the best positive
  expectancy, once at least 10 trades have a known outcome at that ratio. A trade that closed
  at its own target below a ratio says nothing about that ratio, so it does not count there.
  **Show as table** lists the same values as a table.
- **Pip size**: see below.

Hover a chart to read the value at a trade.

### Pip size

A pip defaults to the symbol's smallest price step (its tick size, for example 0.01 on
BTCUSDT), which makes pip counts large on such symbols. Open **Details for analysis** and set
**Pip size** for the chart's symbol to the size you count in, for example 1 to count BTCUSDT in
whole dollars. The setting applies to that symbol's past and future trades, and it is saved with
the workspace. Clear the field to go back to the tick size.

### Share a result

**Share** sits at the end of the filters on the **Stats** tab. It appears once the figures cover
at least one closed trade, and it turns what the tab shows into a picture you can post.

1. Type your name or a handle in **Your name**. This step is optional, and the workspace
   remembers the name with the rest of its saved state. A name without spaces appears as a
   handle (`@yourname`); the card also shows your initials in a circle. Leave the field empty
   to leave your name off the card.
2. Choose a file type: **PNG** (the default), **JPG**, or **SVG**. PNG and JPG are 1080 × 1350
   pixels, a 4:5 portrait that Instagram and X show in full. SVG is the same card as a vector
   file. The card fills the whole picture: in PNG and SVG its rounded corners are transparent,
   and a JPG, which cannot be transparent, has square corners.
3. Check the preview, which updates as you type, then select **Download**. The file is named
   `backtest-result-` followed by today's date.

The card follows the tab. Set the filters and the unit first, then select **Share**:

- The two tags under the header name the filters in force: the symbol (or all symbols) and, when
  you have methods, the method.
- **Net result** is in the unit on screen, with the number of trades and the average result per
  trade.
- For **$** and **%** on one account, the card also shows the balance from start to now.
- **Win rate** shows wins, losses, and breakeven trades. Below it are the ratio of the average
  win to the average loss, the maximum drawdown, and the longest winning and losing streaks.
- The footer shows your name and the months the trades span. A `≈` marks money that includes
  trades without a size, as on the tab.

The card's colors follow the average result per trade, measured in R: **PROFIT** (green) above
+0.05R, **LESSON** (coral) below −0.05R, and **BREAKEVEN** (blue) in between.

PNG and JPG look the same everywhere. An SVG carries its fonts inside the file, but a design
tool that ignores embedded fonts replaces them with its own. Export a PNG when the lettering
must stay exact.

A host application can put its own name, logo, address, QR code, and fonts on the card with the
workspace's `shareCard` option: see [Branding the share card](./workspace.md#branding-the-share-card).
Without it, the card carries no brand.

### Trade journal and dataset

Each trade keeps what you need to study it later. Everything stays in your browser (its
IndexedDB storage); nothing is sent anywhere.

- **Two screenshots.** One is taken when you place the order, with the order lines on the
  chart; the other when the trade closes, if the chart still shows its symbol. Both show in the
  trade's details on the **History** tab as thumbnails; click one to see both larger. Turn
  **Save screenshots** off, at the bottom of that tab, to keep only the candles. Trades closed
  before screenshots existed have none.
- **Candles.** Each trade saves the 200 bars up to the bar you placed the order on (that bar
  included) and every bar the replay revealed after it until the trade ended. No bar after the
  placement bar is in the "before" part, even when more history is loaded.
- **Tags and a note.** Type tags (separated by commas, for example `breakout, pullback`) and a
  short note in the Order tab before you place, or edit them later in the trade's details. Tags
  stay for your next order; the note clears.
- **Orders that did not fill.** A limit order you cancel, or one the replay ends before its
  price comes, is listed under **Not filled** in History with its candles. These orders never
  count in the statistics.

The export and import buttons are at the bottom of the **History** tab. **Export backup**
writes one file, `vela-trades-<date>.json`, with the trades, the orders that did not fill, their
candles, the pip sizes, the methods and account settings, and (when **Include screenshots in
backup** is on) their screenshots. **Import** reads such a file back: it adds what you do not have and never
overwrites a trade with the same id, and it says how many it added, how many were already
there, and how many entries it could not use. A file in another format, or made by a newer
version, is refused without changing anything.

**Export dataset** writes `vela-dataset-<date>.jsonl` for analysis or machine learning outside
Vela: one JSON object per line, one line per closed trade and per order that did not fill. Read
it in Python with `pandas.read_json(path, lines=True)`.

| Field | Meaning |
| --- | --- |
| `schema` | Version of this format (2). Check it before reading a file. |
| `id`, `symbol`, `timeframe`, `side` | The trade, its market, and `long` or `short`. |
| `entry`, `tp`, `pip` | Entry price, take profit, and one pip in price units. |
| `initial_sl`, `final_sl` | The stop the trade started with, and the stop it ended with. |
| `trail_pct` | The trailing distance in percent of price, or `null`. |
| `placed_time`, `open_time`, `close_time` | Times (milliseconds) of the bar you placed the order on, the bar that filled it (the same bar for a market order), and the bar that closed it. For an order that did not fill, `open_time` is `null` and `close_time` is when it ended. |
| `bars_held` | Bars after the fill, up to and including the close bar; `null` without saved candles. |
| `planned_rr` | Reward over risk at the start. |
| `outcome` | `tp`, `sl`, `manual`, or for orders that did not fill `cancelled` or `unfilled`. |
| `result_r` | The result in multiples of the risk of the original stop; `null` for orders that did not fill. |
| `mfe_r`, `mae_r` | The furthest the price moved for and against the trade, in the same multiples. |
| `notional`, `leverage`, `fee_rate` | The position value in USD, the leverage, and the fee per side in percent; `null` for a trade without a size. |
| `liquidated` | Whether the trade was liquidated. Its `outcome` is `sl`. |
| `method_id` | The method the trade belongs to, or `null`. |
| `stop_moved` | Whether the stop changed after the order. |
| `tags`, `note` | Your labels (`[]` and `null` when empty). |
| `context` | Candles `[time, open, high, low, close, volume]` up to and including the placement bar. Never holds a later bar. Volume is 0 when the data source gives none. |
| `trade` | Candles after the placement bar until the trade or order ended. |

A trade saved without candles has empty `context` and `trade`.

Trades you place by hand are few and follow your own habits, so a model trained on them alone
is unreliable. Use them as labeled examples next to a much larger set of market data.
