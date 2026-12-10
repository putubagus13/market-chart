# Simulator Demo Account Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the trade simulator a USD demo account with leverage, chart order lines, a bottom dock, and plain-language statistics, keeping every earlier backtest.

**Architecture:** First split `sim-panel.ts` into a session controller (state and actions) and views. Then add an order-lines capability to the chart (core model, facade, events, native layer) that knows nothing about the simulator. On top of that, add pure money and account modules, move the simulator from position drawings to order lines, and move account, positions, history, and statistics into a dock strip.

**Tech Stack:** TypeScript, Vitest (node and jsdom), Canvas 2D, `@luxalgo/vela-ui`.

**Spec:** [`docs/superpowers/specs/2026-12-10-simulator-demo-account-design.md`](../specs/2026-12-10-simulator-demo-account-design.md). Read it with this plan.

## Global Constraints

- Branch: `feature/sim-demo-account`. Never push or merge without approval.
- Node 22: `export PATH="$HOME/.nvm/versions/node/v22.12.0/bin:$PATH"`.
- **Gate** (every task ends green): `npm run typecheck && npm run lint && npm run test && npm run build`.
- **Commit per stage, not per task.** At the end of a stage, show it to the user and commit only after approval, with targeted `git add`.
- English everywhere in the repo, except `src/locales/`. Never name other charting products.
- UI text goes through `msg('widget.sim.…', 'English')`; run `npm run i18n:extract` after adding one. Indonesian strings come in stage 7.
- CSS uses tokens (`${t.…}`); a root that sets `display` does it under `:where(:not([hidden]))`.
- The core is headless. `src/ui` and `packages/vela-ui` never import the engine.
- Saved data and backup files are untrusted. A new field never makes a record invalid: an invalid value is removed and the record stays.
- Values: leverage 1–150; maintenance rate 0.005; start balance default 10,000 (above 0, at most 1e9); fee rate default 0.05 percent per side (0–1); assumed risk for old trades defaults to 1% of the start balance.
- Saved key `vela.tradingSim` keeps its shape. New saves carry `schema: 2`.

## Review Focus

1. **Old trades' estimates drive the balance to 0 or below** — the ticket says why and links to the account settings; never a dead button with no reason (Task 13).
2. **A line disappears while the user drags it** (the replay fills or closes the order) — the drag ends quietly: no drop, no error (Task 5).
3. **The chart changes symbol while a draft is open** — the draft is discarded; an order can never take another market's prices (Task 12).
4. **Two lines at one price** (stop moved to entry) — both tags stay readable and the stop stays grabbable (Task 4).
5. **Very small prices** (0.00001234) — snapping, sizing, and formatting stay finite and free of float noise (Tasks 4 and 11).

## File Structure

| File | Responsibility |
|---|---|
| `src/widget/trading-sim/sim-session.ts` (new) | Simulator state and actions: chart binding, replay, draft, orders, screenshots, import and export. No page DOM. |
| `src/widget/trading-sim/{order,positions,history}-view.ts`, `sim-dom.ts`, `sim-text.ts` (new) | One page each; shared formatting, CSS, and messages. |
| `src/widget/trading-sim/sim-panel.ts` | Side panel shell, installer, persistence registration. |
| `src/core/orderLines/{types,OrderLinesController,index}.ts`, `src/core/OrderLinesControl.ts` (new) | `chart.orderLines`. |
| `src/renderers/native/orderLines/{layout,OrderLinesLayer}.ts` (new) | Layout, hit test, painting, drag state. |
| `src/widget/trading-sim/{money,account,ticket}.ts` (new) | Pure formulas, balances, order quote. |
| `src/widget/trading-sim/sim-storage.ts` (new) | Serialize, restore, safety copy. |
| `src/widget/trading-sim/sim-lines.ts` (new) | Orders → order lines. Pure. |
| `src/widget/trading-sim/sim-dock.ts` (new) | Account bar and dock tabs. |
| `src/widget/trading-sim/money-stats.ts` (new), `sim-stats-view.ts` | Money statistics and their view. |
| `test/support/sim-harness.ts` (new) | Fake chart and widget context shared by simulator tests. |

---

# Stage 1: split the panel (no behavior change)

### Task 1: Extract `SimSession`

**Files:**
- Create: `src/widget/trading-sim/sim-session.ts`, `sim-text.ts` (the `TEXT` messages, shared by the session and the views), `test/support/sim-harness.ts`, `test/trading-sim-session.test.ts`
- Modify: `src/widget/trading-sim/sim-panel.ts`, `test/trading-sim-panel.test.ts` (import the harness; no assertion changes)

**Interfaces:**
- Produces:

```ts
export interface SessionOptions { capture?(): string | null; paint?(): Promise<void>; download?(filename: string, text: string, mime: string): void }
export class SimSession {
    constructor(ctx: WidgetContext, engine: SimulationEngine, pips: PipSizes, evidence: TradeEvidence, methods: MethodBook, opts?: SessionOptions);
    readonly engine; readonly pips; readonly evidence; readonly methods;
    get chart(): Vela | null;
    bindChart(chart: Vela): void;
    subscribe(cb: () => void): () => void;                      // anything shown may have changed
    onShow(cb: (page: 'order' | 'positions') => void): () => void; // replaces direct tab switching
    placeDraft(labels: { tags: string; note: string }): boolean; // true when an order was placed
    destroy(): void;
}
```

Every other action keeps the name and signature it has on `TradingSimView` today: `openDraft`, `cancelDraft`, `setOrderType`, `setLimitPrice`, `setTrail`, `closeTrade`, `moveStop`, `stopToBreakeven`, `setTradeTrail`, `cancelPendingOrder`, `clearHistory`, `chooseMethod`, `moveToMethod`, `continueMethod`, `exportBackup`, `exportDataset`, `importText`. `TradingSimView` keeps its constructor and public methods as delegates, so the existing tests do not change. Its `placeDraft()` passes the tags and note fields, and clears the note when an order was placed.

- [ ] **Step 1:** Move `makeFakeChart`, `setup`, `bars`, `nextBar`, and `flush` from `test/trading-sim-panel.test.ts` into `test/support/sim-harness.ts`; export them, plus `setupSession()` that builds a `SimSession` on the same fakes and binds the chart. Run `npx vitest run test/trading-sim-panel.test.ts`. Expected: 94 pass.
- [ ] **Step 2: Write the failing test** in `test/trading-sim-session.test.ts`:

```ts
it('places and closes a market trade with no view mounted', async () => {
    const { session, engine } = setupSession();
    await session.openDraft('long');
    expect(session.placeDraft({ tags: '', note: '' })).toBe(true);
    expect(engine.openTrades[0]!.entry).toBe(LAST_CLOSE);
    session.closeTrade(engine.openTrades[0]!.id);
    expect(engine.history[0]!.outcome).toBe('manual');
});
```

- [ ] **Step 3:** Run it. Expected: FAIL, `sim-session` not found.
- [ ] **Step 4:** Move state and actions into `SimSession`. Move code; do not rewrite it.
- [ ] **Step 5:** Run the gate. Expected: green, with no assertion changed in the old tests.

### Task 2: Split the pages into views

**Files:**
- Create: `src/widget/trading-sim/order-view.ts`, `positions-view.ts`, `history-view.ts`, `sim-dom.ts`
- Modify: `src/widget/trading-sim/sim-panel.ts`

**Interfaces:**
- Consumes: `SimSession` (Task 1).
- Produces: `new OrderView(ctx, session)`, `new PositionsView(ctx, session, kind: 'open' | 'pending')`, `new HistoryView(ctx, session)`, each with `readonly el: HTMLElement`, `render(): void`, `destroy(): void`. `HistoryView` also has `setFilter(f: Partial<HistoryFilter>): void` and owns the screenshot cache. `sim-dom.ts` exports `fmtPrice`, `fmtNum`, `signed`, `grid`, `note`, and `SIM_CSS`.

The Positions page mounts the `pending` view above the `open` view. Keep the rules that skip a redraw while the user types.

- [ ] **Step 1:** Move the code into the views.
- [ ] **Step 2:** Run the gate. Expected: green; `git diff --stat test/` is empty for this task; `sim-panel.ts` is under 300 lines.
- [ ] **Step 3 (stage end):** In the playground (`npm run playground`, `/workspace.html`), run a replay, place, move a stop, close, and open History and Stats. Show the user; commit after approval: `Split the trade simulator into a session and views`.

---

# Stage 2: order lines in the chart

### Task 3: Model, facade, events, renderer port

**Files:**
- Create: `src/core/orderLines/types.ts`, `index.ts`, `OrderLinesController.ts`, `src/core/OrderLinesControl.ts`, `test/order-lines-controller.test.ts`
- Modify: `src/core/ports/IChartRenderer.ts`, `src/core/events/types.ts`, `src/core/engine/EngineOrchestrator.ts` (beside `new MarksController`), `src/Vela.ts` (beside `marks`), `src/index.ts`

Copy the shape of the timeline marks (`src/core/marks/MarksController.ts`, `src/core/MarksControl.ts`).

**Interfaces:**
- Produces:

```ts
export type OrderLineTone = 'neutral' | 'positive' | 'negative' | 'danger';
export interface OrderLine { id: string; price: number; tone: OrderLineTone; label: string; value?: string; draggable?: boolean; closable?: boolean }
export interface OrderZone { id: string; from: number; to: number; startTime: number; tone: OrderLineTone }
export interface OrderLines { lines: readonly OrderLine[]; zones: readonly OrderZone[] }
export interface OrderLineMoveEvent { id: string; price: number }
export interface OrderLineCloseEvent { id: string }
export type OrderLineEvent = ({ kind: 'drag' | 'drop' } & OrderLineMoveEvent) | ({ kind: 'close' } & OrderLineCloseEvent);

// chart.orderLines
class OrderLinesControl { get supported(): boolean; set(next: { lines: readonly OrderLine[]; zones?: readonly OrderZone[] }): this; clear(): this }
// events: 'orderLine:drag', 'orderLine:drop' (OrderLineMoveEvent), 'orderLine:close' (OrderLineCloseEvent)
// port: capabilities.orderLines?: boolean; setOrderLines?(next: OrderLines): void; onOrderLine?(cb: (e: OrderLineEvent) => void): Unsubscribe
```

- [ ] **Step 1: Write the failing tests** with a fake renderer like `test/marks-controller.test.ts`:

```ts
const line = (id: string, price: number, extra: Partial<OrderLine> = {}): OrderLine => ({ id, price, tone: 'neutral', label: id, ...extra });

it('pushes lines to a capable renderer and re-emits its events', () => {
    ctrl.set({ lines: [line('sl', 98)] });
    expect(pushes.at(-1)).toEqual({ lines: [line('sl', 98)], zones: [] });
    fire({ kind: 'drop', id: 'sl', price: 99 });
    expect(drops).toEqual([{ id: 'sl', price: 99 }]);
});
it('is inert on a renderer without the capability', () => { expect(ctrl.supported).toBe(false); expect(() => ctrl.set({ lines: [line('a', 1)] })).not.toThrow(); });
it('rejects a price that is not finite and a repeated id', () => {
    expect(() => ctrl.set({ lines: [line('a', NaN)] })).toThrow('[vela] orderLines');
    expect(() => ctrl.set({ lines: [line('a', 1), line('a', 2)] })).toThrow('[vela] orderLines');
});
```

- [ ] **Step 2:** Run; expected FAIL (module not found).
- [ ] **Step 3:** Implement the types, controller, facade, and wiring.
- [ ] **Step 4:** Run the gate.

### Task 4: Native layout and painting

**Files:**
- Create: `src/renderers/native/orderLines/layout.ts`, `OrderLinesLayer.ts`, `test/native-order-lines.test.ts`
- Modify: `src/renderers/native/NativeRenderer.ts`, `capabilities.ts`

**Interfaces:**
- Consumes: `OrderLines`, `OrderLineEvent` (Task 3).
- Produces:

```ts
export const TAG_HEIGHT = 18, LINE_HIT = 5, TOUCH_HIT = 14, CLOSE_SIZE = 16;
export interface Rect { x: number; y: number; w: number; h: number }
export interface LaidLine { line: OrderLine; y: number; pinned: 'top' | 'bottom' | null; tag: Rect; close: Rect | null }
export function layoutLines(lines: readonly OrderLine[], input: { width: number; height: number; priceToY(p: number): number; measure(text: string): number }): LaidLine[];
export function hitLine(laid: readonly LaidLine[], x: number, y: number, touch: boolean): { id: string; part: 'close' | 'line' } | null;
export function snapPrice(price: number, mintick: number | undefined): number; // rounds with tickDecimals (core/format/numbers)

export interface OrderLinesDeps {
    priceToY(price: number): number | null; yToPrice(y: number): number | null; timeToX(time: number): number;
    plot(): { width: number; height: number }; dpr(): number; theme(): VelaTheme; mintick(): number | undefined;
    formatPrice(price: number): string; requestPaint(): void;
}
export class OrderLinesLayer {
    constructor(deps: OrderLinesDeps);
    set(next: OrderLines): void;
    layout(): readonly LaidLine[];
    render(ctx: CanvasRenderingContext2D): void;
    subscribe(cb: (e: OrderLineEvent) => void): Unsubscribe;
}
```

Decisions:
- Tags are right-aligned inside the plot; tags that would overlap move down by `TAG_HEIGHT`, clamped to the plot. A price chip sits in the axis strip, drawn like the current-price chip.
- Hit order: × box, then tag, then line distance; on a tie, a draggable line wins.
- A pinned tag (line out of view) is not draggable; its × still works.
- Colors: neutral `theme.textColor`, positive `theme.upColor`, negative `theme.downColor`, danger `#f59e0b`. Zones fill at 12% opacity from `startTime` to the right edge.
- New canvas between the drawings canvas and the crosshair, sized with the others, painted after `userDrawings.render()`, and included in `screenshotCanvas()`. Price pane only; hidden when that pane is collapsed. Lines take no part in autoscale.

- [ ] **Step 1: Write the failing tests:**

```ts
const line = (id: string, price: number, extra: Partial<OrderLine> = {}): OrderLine => ({ id, price, tone: 'neutral', label: id, ...extra });
const input = { width: 800, height: 400, priceToY: (p: number) => 400 - (p - 90) * 20, measure: (t: string) => t.length * 7 };

it('keeps the tags of two lines at one price apart, and the draggable one grabbable', () => {
    const laid = layoutLines([line('entry', 100), line('sl', 100, { draggable: true })], input);
    const [a, b] = laid;
    expect(a!.tag.y + a!.tag.h <= b!.tag.y || b!.tag.y + b!.tag.h <= a!.tag.y).toBe(true);
    expect(hitLine(laid, b!.tag.x + 2, b!.tag.y + 2, false)).toEqual({ id: 'sl', part: 'line' });
    expect(hitLine(laid, 100, 200, false)?.id).toBe('sl');
});
it('pins a line out of view and does not let it be dragged', () => {
    const [l] = layoutLines([line('tp', 120, { draggable: true, closable: true })], input);
    expect(l!.pinned).toBe('top');
    expect(hitLine([l!], l!.tag.x + 2, l!.tag.y + 2, false)).toBeNull();
    expect(hitLine([l!], l!.close!.x + 2, l!.close!.y + 2, false)?.part).toBe('close');
});
it('snaps to the tick without float noise', () => {
    expect(snapPrice(101.237, 0.01)).toBe(101.24);
    expect(snapPrice(0.000012345678, 1e-8)).toBe(0.00001235);
    expect(snapPrice(5.5, undefined)).toBe(5.5);
});
```

- [ ] **Step 2:** Run; expected FAIL.
- [ ] **Step 3:** Implement the layout, the layer's `set`/`render`/`subscribe`, and `setOrderLines`/`onOrderLine` in the renderer; set `orderLines: true`.
- [ ] **Step 4:** Run the gate.

### Task 5: Dragging and closing

**Files:**
- Create: `test/input-order-lines.test.ts`
- Modify: `src/renderers/native/core/InputController.ts`, `orderLines/OrderLinesLayer.ts`, `NativeRenderer.ts`, `drawings/UserDrawingController.ts`, `test/native-order-lines.test.ts`

**Interfaces:**
- Produces on `OrderLinesLayer`: `claim(x, y, touch): boolean`, `pointerDown(x, y, touch)`, `pointerMove(x, y)`, `pointerUp(x, y)`, `cancel(): boolean`, `cursorAt(x, y): 'ns-resize' | 'pointer' | null`.
- Produces on `InputController` deps (all optional): `orderLinesClaim(x, y, touch)`, `orderLinesPointerDown(x, y, touch)`, `orderLinesPointerMove`, `orderLinesPointerUp`, `orderLinesCancel()`, `orderLinesCursor`. New drag region `'order-line'`, claimed before drawings.
- Produces on `UserDrawingController`: `isToolArmed(): boolean` (a tool, the ruler, or the eraser). The renderer's claim returns false while it is true.

Behavior: the layer shows the dragged price until release or cancel, then the owner's price (controlled). `drop` fires on release; `pointercancel` and Escape cancel with no drop. `close` fires on release inside the × box. A dragged line that leaves the set ends the drag.

- [ ] **Step 1: Write the failing tests.** Layer (`deps` use `priceToY` above, `yToPrice: (y) => 90 + (400 - y) / 20`, mintick 0.01):

```ts
it('reports drag and drop at snapped prices, then returns to the owner price', () => {
    layer.set({ lines: [line('sl', 100, { draggable: true })], zones: [] });
    layer.pointerDown(100, 200, false);
    layer.pointerMove(100, 213.6);
    expect(events.at(-1)).toEqual({ kind: 'drag', id: 'sl', price: 99.32 });
    layer.pointerUp(100, 213.6);
    expect(events.at(-1)).toEqual({ kind: 'drop', id: 'sl', price: 99.32 });
    expect(layer.layout()[0]!.y).toBe(200);
});
it('drops nothing when the dragged line leaves the set', () => {
    // pointerDown on 'sl', then set({ lines: [], zones: [] }), then pointerUp
    expect(events.filter((e) => e.kind === 'drop')).toEqual([]);
});
it('fires close from the × and never drags it', () => {
    layer.set({ lines: [line('sl', 100, { draggable: true, closable: true })], zones: [] });
    const c = layer.layout()[0]!.close!;
    layer.pointerDown(c.x + 2, c.y + 2, false);
    layer.pointerUp(c.x + 2, c.y + 2);
    expect(events).toEqual([{ kind: 'close', id: 'sl' }]);
});
```

Input (harness as in `test/input-drawings-interactive.test.ts`, with a fake window on `el.ownerDocument.defaultView`):

```ts
it('gives a press on a line to the lines, before drawings, without panning', () => {
    // orderLinesClaim → true, drawingsClaim = vi.fn(() => true); down(100,50), move(100,80), up
    expect(orderLinesPointerDown).toHaveBeenCalledWith(100, 50, false);
    expect(orderLinesPointerUp).toHaveBeenCalled();
    expect(drawingsClaim).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
});
it('cancels on Escape and on pointercancel, never releasing', () => {
    expect(orderLinesCancel).toHaveBeenCalled();
    expect(orderLinesPointerUp).not.toHaveBeenCalled();
});
```

- [ ] **Step 2:** Run; expected FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the gate.
- [ ] **Step 5 (stage end): browser probe.** Add `(window as unknown as { ws: unknown }).ws = ws;` to `playground/workspace.ts` temporarily. On `/workspace.html`, call `ws.chart.orderLines.set(...)` with an entry, a draggable closable stop, and a zone, and log the three events. Check: the lines show; dragging the stop logs `drop` and leaves the visible range unchanged; panning and zooming move the lines with the candles; `ws.chart.renderer.screenshotCanvas()` contains them; an armed drawing tool wins the press. Remove the temporary line. Show the user; commit after approval: `Add draggable order lines to the chart`.

---

# Stage 3: money model and saved data

### Task 6: Money formulas and sizing

**Files:**
- Create: `src/widget/trading-sim/money.ts`, `test/trading-sim-money.test.ts`

**Interfaces:**
- Produces (imports only types from `sim-engine`, so the engine can import it):

```ts
export const MAX_LEVERAGE = 150, MAINTENANCE_RATE = 0.005;
export type SizeMode = 'margin' | 'riskPct' | 'riskUsd';
export interface MoneyFields { notional: number; leverage: number; feeRate: number } // feeRate in percent
export function moneyFields(t: Partial<MoneyFields>): MoneyFields | null;            // all three valid, else null
export function marginOf(notional: number, leverage: number): number;
export function liquidationPrice(side: TradeSide, entry: number, leverage: number): number;
export function feesOf(notional: number, feeRate: number, entry: number, exit: number): number;
export function netPnl(t: { side: TradeSide; entry: number; notional: number; feeRate: number }, exit: number): number;
export function sizeNotional(i: { mode: SizeMode; amount: number; leverage: number; entry: number; stop: number; feeRate: number; balance: number }): number | null;
export function maxLeverageForStop(side: TradeSide, entry: number, stop: number): number; // 1..150; one lower when the stop would sit on the liquidation price
```

Formulas are in the spec. Compare liquidation ties with a tolerance of `entry × 1e-9`.

- [ ] **Step 1: Write the failing tests:**

```ts
const base = { leverage: 10, entry: 100, feeRate: 0.05, balance: 10000 };

it('sizes by risk so the loss at the stop is what was typed, fees included', () => {
    const n = sizeNotional({ ...base, mode: 'riskUsd', amount: 100, stop: 98 })!;
    expect(n).toBeCloseTo(4764.173, 3);
    expect(netPnl({ side: 'long', entry: 100, notional: n, feeRate: 0.05 }, 98)).toBeCloseTo(-100, 6);
    expect(sizeNotional({ ...base, mode: 'riskPct', amount: 1, stop: 98 })).toBeCloseTo(n, 6);
    expect(sizeNotional({ ...base, mode: 'margin', amount: 100, stop: 98 })).toBe(1000);
});
it('returns null for what cannot be sized', () => {
    expect(sizeNotional({ ...base, mode: 'riskUsd', amount: 0, stop: 98 })).toBeNull();
    expect(sizeNotional({ ...base, mode: 'riskUsd', amount: 100, stop: 100 })).toBeNull();
});
it('charges both sides', () => expect(netPnl({ side: 'long', entry: 100, notional: 1000, feeRate: 0.05 }, 104)).toBeCloseTo(38.98, 9));
it('places the liquidation price', () => {
    expect(liquidationPrice('long', 100, 10)).toBeCloseTo(90.5, 9);
    expect(liquidationPrice('short', 100, 10)).toBeCloseTo(109.5, 9);
    expect(liquidationPrice('long', 100, 150)).toBeCloseTo(99.8333, 4);
});
it('names the largest leverage whose liquidation is beyond the stop', () => {
    expect(maxLeverageForStop('long', 100, 98)).toBe(39);
    expect(maxLeverageForStop('short', 100, 102)).toBe(39);
    expect(maxLeverageForStop('long', 100, 90)).toBe(9);
    expect(maxLeverageForStop('long', 100, 99.99)).toBe(150);
    expect(maxLeverageForStop('long', 100, 0.2)).toBe(1);
});
```

- [ ] **Step 2:** Run; expected FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the gate.

### Task 7: Value and close each position at its own symbol's price

Today `closeTrade` and the open-result figure use the close of whatever symbol the chart shows.

**Files:**
- Modify: `src/widget/trading-sim/sim-session.ts`, `positions-view.ts`
- Test: `test/trading-sim-panel.test.ts`

**Interfaces:**
- Produces: `SimSession.lastBarOf(symbol: string): OHLCV | null`, the newest revealed bar seen for that market, keyed as the history filter keys symbols. Updated on each replay bar and when a draft opens.

- [ ] **Step 1: Write the failing test:**

```ts
it("closes a position at its own symbol's price after the chart moves to another", async () => {
    const t = setup();
    await t.view.openDraft('long');
    t.view.placeDraft();
    const id = t.engine.openTrades[0]!.id;
    (t.chart.market as { symbol: string }).symbol = 'ETHUSDT';
    t.emitChart('market:changed');
    t.emitChart('bar', { time: bars[19]!.time + HOUR, open: 2000, high: 2001, low: 1999, close: 2000, volume: 1 });
    t.view.closeTrade(id);
    expect(t.engine.history[0]!.exit).toBe(LAST_CLOSE);
});
```

- [ ] **Step 2:** Run; expected FAIL with `exit` 2000.
- [ ] **Step 3:** Implement `lastBarOf` and use it in both places.
- [ ] **Step 4:** Run the gate.

### Task 8: Money fields and liquidation in the engine

**Files:**
- Modify: `src/widget/trading-sim/sim-engine.ts`, `money.ts`
- Test: `test/trading-sim.test.ts`

**Interfaces:**
- Produces: `OpenOrder` and `SimOrderRecord` gain `notional?`, `leverage?`, `feeRate?`; `SimTrade` gains those and `liquidated?: true`.
- `export function adverseLevel(t: SimTrade): { price: number; liquidated: boolean }` in `sim-engine.ts` — long: the higher of stop and liquidation price; short: the lower; a tie is liquidated.
- `export function sanitizeMoney<T extends object>(record: T): T` — removes invalid `notional`, `leverage`, `feeRate`, `liquidated`. `restoreHistory` applies it. `isClosedTrade` ignores these fields.
- `resultR`: a liquidated trade with a valid leverage is `−(entry / leverage) / |entry − initial stop|`.
- `onBar` (filling bar included) exits at the adverse level; `recordOf` copies the three money fields.

- [ ] **Step 1: Write the failing tests:**

```ts
const money = (leverage: number) => ({ notional: 1000, leverage, feeRate: 0.05 });
const long = (extra: object) => ({ symbol: 'X', timeframe: '60', side: 'long' as const, entry: 100, sl: 98, tp: 104, openTime: 0, pip: 0.01, ...extra });
const bar = (low: number, high: number) => ({ time: 1, low, high, close: (low + high) / 2 });
const run = (leverage: number, low: number, high = 100.2) => { const e = new SimulationEngine(); e.place(long(money(leverage))); return e.onBar('X', '60', bar(low, high))[0]!; };

it('liquidates before a stop that lies beyond the liquidation price', () => {
    const t = run(100, 99.4);
    expect(t).toMatchObject({ outcome: 'sl', liquidated: true, exit: 99.5, sl: 98 });
    expect(resultR(t)).toBeCloseTo(-0.5, 9);
});
it('treats a stop on the liquidation price as a liquidation', () => {
    const t = run(40, 97.9);
    expect(t.liquidated).toBe(true);
    expect(resultR(t)).toBeCloseTo(-1.25, 9);
});
it('keeps the stop when it is nearer', () => { const t = run(10, 97.9); expect(t.exit).toBe(98); expect(t.liquidated).toBeUndefined(); });
it('takes the adverse level when a bar reaches both', () => expect(run(100, 99, 105).liquidated).toBe(true));
it('liquidates an order that fills on a bar already past the level', () => {
    const e = new SimulationEngine();
    e.placePending(long(money(100)), 101); // a buy limit at 100
    e.onBar('X', '60', bar(99, 100.5));
    expect(e.history[0]).toMatchObject({ liquidated: true, exit: 99.5 });
});
it('removes an invalid money field and keeps the record', () => {
    // restoreHistory with a valid closed trade plus { leverage: 500, notional: -1, liquidated: 'yes' }
    expect(e.history).toHaveLength(1);
    for (const key of ['leverage', 'notional', 'liquidated']) expect(e.history[0]).not.toHaveProperty(key);
});
it('keeps the size of a cancelled order', () => {
    const e = new SimulationEngine();
    e.cancelPending(e.placePending(long(money(10)), 101)!.id, 1);
    expect(e.orderLog[0]).toMatchObject(money(10));
});
```

- [ ] **Step 2:** Run; expected FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the gate. The `trade-archive.ts` key tables now fail typecheck: add the new keys here (versions change in Task 10).

### Task 9: Accounts

**Files:**
- Create: `src/widget/trading-sim/account.ts`, `test/trading-sim-account.test.ts`
- Modify: `src/widget/trading-sim/methods.ts`, `test/trading-sim-methods.test.ts`

**Interfaces:**
- Consumes: Task 6, Task 8.
- Produces:

```ts
export interface AccountSettings { startBalance?: number; feeRate?: number; estimateRisk?: number }
export interface Account { startBalance: number; feeRate: number; estimateRisk: number }
export function resolveAccount(s?: AccountSettings): Account;
export function cleanAccountSettings(raw: unknown): AccountSettings;
export function closedNet(t: SimTrade, estimateRisk: number): { value: number; estimated: boolean };
export interface AccountState { balance: number; equity: number; usedMargin: number; available: number; estimated: boolean }
export function accountState(account: Account, items: { closed: readonly SimTrade[]; open: readonly SimTrade[]; pending: readonly PendingOrder[] }, priceOf: (symbol: string) => number | undefined): AccountState;
export function balanceCurve(account: Account, closed: readonly SimTrade[]): Array<{ trade: SimTrade; net: number; estimated: boolean; balance: number }>; // by closeTime
```

`MethodBook`: `SimMethod.account?: AccountSettings`; `accountOf(id: string | null): AccountSettings`; `setAccount(id: string | null, patch: AccountSettings): void` (invalid values ignored); `restoreDefaultAccount(raw: unknown): void` (the "No method" account; replaces). `restore` and `importMethods` carry `account`. Callers pass `accountState` items already narrowed with `tradesOfMethod`.

- [ ] **Step 1: Write the failing tests:**

```ts
it('computes balance, equity, used margin and available', () => {
    const account = resolveAccount({ startBalance: 1000 });
    expect(account).toEqual({ startBalance: 1000, feeRate: 0.05, estimateRisk: 10 });
    // closed: long 100 → 104, notional 1000 (+38.98). open: symbol Y long 100, notional 1000, 10x. pending: notional 500, 10x.
    const s = accountState(account, { closed, open, pending }, (sym) => (sym === 'Y' ? 102 : undefined));
    expect(s.balance).toBeCloseTo(1038.98, 6);
    expect(s.equity).toBeCloseTo(1057.97, 6);
    expect(s.usedMargin).toBeCloseTo(150, 6);
    expect(s.available).toBeCloseTo(888.98, 6);
    expect(s.estimated).toBe(false);
});
it('estimates an old trade from its R, and a liquidation from its margin', () => {
    expect(closedNet(oldTradeAt2R, 10)).toEqual({ value: 20, estimated: true });
    expect(closedNet(liquidatedAt10x, 10).value).toBeCloseTo(-100.5, 6); // notional 1000
});
it('keeps valid account settings only, through restore and import', () => {
    book.setAccount(id, { startBalance: 5000 });
    book.setAccount(id, { startBalance: -1, feeRate: 2 });
    expect(book.accountOf(id)).toEqual({ startBalance: 5000 });
    // restore(toJSON()) and importMethods() give the same account
});
```

- [ ] **Step 2:** Run; expected FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the gate.

### Task 10: Saved data, safety copy, backup version 2

**Files:**
- Create: `src/widget/trading-sim/sim-storage.ts`, `test/trading-sim-storage.test.ts`, `test/fixtures/sim-document-v1.json`, `test/fixtures/sim-backup-v1.json`
- Modify: `sim-panel.ts` (move `serializeSim`/`restoreSim`, re-export; register the second participant), `sim-session.ts`, `trade-archive.ts`

**Interfaces:**
- Produces:

```ts
export const SIM_SCHEMA = 2, SIM_KEY = 'vela.tradingSim', SIM_ORIGINAL_KEY = 'vela.tradingSim.original';
export interface SimExtras { original?: { trades: unknown[]; orders: unknown[] } }
export function extrasOf(ctx: Pick<WidgetContext, 'host'>): SimExtras;
export function serializeSim(engine, pips, evidence, methods, extras?: SimExtras): Record<string, unknown> | undefined;
export function restoreSim(payload: unknown, engine, pips, evidence, methods, extras?: SimExtras): void;
```

Decisions:
- `serializeSim` adds `schema: 2` and `settings.account` (only when set).
- A payload without `schema: 2` that has trades or orders sets `extras.original ??=` a raw deep copy, before any validation. `SIM_ORIGINAL_KEY` saves and restores it. **Clear history** deletes it.
- `ARCHIVE_VERSION = 2`, `DATASET_SCHEMA = 2`. Backup gains `account?` and `methods[].account`; reading applies `sanitizeMoney` and `cleanAccountSettings`. Importing sets the "No method" account only when none is set. Dataset lines gain `notional`, `leverage`, `fee_rate`, `liquidated`.

- [ ] **Step 1: Write the fixtures first,** in the format today's release writes, before changing any format code:

```json
{ "trades": [
  { "id": "t1", "symbol": "BTCUSDT", "timeframe": "60", "side": "long", "entry": 100, "sl": 98, "tp": 104, "openTime": 3600000, "pip": 0.01, "mfe": 4, "mae": 1, "initialSl": 98, "peak": 104, "placedAt": 3600000, "closeTime": 7200000, "exit": 104, "outcome": "tp" },
  { "id": "t2", "symbol": "ETHUSDT", "timeframe": "15", "side": "short", "entry": 200, "sl": 201, "tp": 190, "openTime": 3600000, "pip": 0.01, "mfe": 3, "mae": 1, "initialSl": 204, "trailPct": 1, "peak": 197, "placedAt": 1800000, "tags": ["breakout"], "note": "late entry", "methodId": "m_1", "closeTime": 9000000, "exit": 201, "outcome": "sl" },
  { "id": "t3", "symbol": "BTCUSDT", "timeframe": "60", "side": "long", "entry": 100, "sl": 99, "tp": 103, "openTime": 10800000, "pip": 0.01, "mfe": 1, "mae": 0.5, "closeTime": 14400000, "exit": 100.5, "outcome": "manual" } ],
  "orders": [
  { "id": "o1", "symbol": "BTCUSDT", "timeframe": "60", "side": "long", "entry": 95, "sl": 94, "tp": 99, "pip": 0.01, "placedAt": 3600000, "endedAt": 7200000, "outcome": "cancelled", "reason": "user" },
  { "id": "o2", "symbol": "BTCUSDT", "timeframe": "60", "side": "short", "entry": 110, "sl": 111, "tp": 105, "pip": 0.01, "trailPct": 2, "placedAt": 3600000, "endedAt": 7200000, "outcome": "unfilled", "reason": "replay" } ],
  "pipSizes": { "BTCUSDT": 1 },
  "settings": { "screenshots": false },
  "methods": { "methods": [{ "id": "m_1", "name": "Breakout", "createdAt": 1 }], "active": "m_1" } }
```

The backup fixture wraps the same records: `{ "format": "vela.tradingSim", "version": 1, "exportedAt": 1, "pipSizes": …, "trades": …, "orders": …, "windows": {}, "images": {}, "methods": [the one method] }`.

- [ ] **Step 2: Write the failing tests:**

```ts
it("loads today's document and saves every record unchanged", () => {
    restoreSim(doc, engine, pips, evidence, methods, extras);
    const saved = serializeSim(engine, pips, evidence, methods, extras)!;
    expect(saved.trades).toEqual(doc.trades);
    expect(saved.orders).toEqual(doc.orders);
    expect(saved.schema).toBe(2);
    expect(extras.original).toEqual({ trades: doc.trades, orders: doc.orders });
});
it('keeps a record it cannot load in the safety copy', () => {
    restoreSim({ ...doc, trades: [...doc.trades, { id: 'bad' }] }, engine, pips, evidence, methods, extras);
    expect(extras.original!.trades).toContainEqual({ id: 'bad' });
    expect(serializeSim(engine, pips, evidence, methods, extras)!.trades).toEqual(doc.trades);
});
it('takes the safety copy once', () => {
    const first = { trades: [], orders: [] };
    extras.original = first;
    restoreSim(doc, engine, pips, evidence, methods, extras);
    expect(extras.original).toBe(first);
});
it('copies nothing from a marked document', () => {
    restoreSim({ ...doc, schema: 2 }, engine, pips, evidence, methods, extras);
    expect(extras.original).toBeUndefined();
});
it('drops the safety copy on Clear history', () => {
    restoreSim(doc, engine, pips, evidence, methods, extrasOf(ctx));
    session.clearHistory();
    expect(extrasOf(ctx).original).toBeUndefined();
});
it('reads a version 1 backup', () => expect(parseBackup(v1)).toMatchObject({ ok: true, invalid: 0 }));
it('keeps size, leverage and account through a version 2 round trip', () => {
    // `sized` is a closed trade with notional 1000, leverage 10, feeRate 0.05
    const parsed = parseBackup(JSON.stringify(buildBackup({ ...input, trades: [sized], account: { startBalance: 5000 } })));
    expect(parsed.ok && parsed.backup.trades[0]).toMatchObject({ notional: 1000, leverage: 10, feeRate: 0.05 });
    expect(parsed.ok && parsed.backup.account).toEqual({ startBalance: 5000 });
});
it('refuses a version 3 file', () => expect(parseBackup(v3)).toEqual({ ok: false, reason: 'version' }));
```

- [ ] **Step 3:** Run; expected FAIL.
- [ ] **Step 4:** Implement.
- [ ] **Step 5:** Run the gate.
- [ ] **Step 6 (stage end):** In the playground, import `test/fixtures/sim-backup-v1.json` through History → Import; check that the three trades and two orders appear and that Stats counts them. Show the user; commit after approval: `Add the simulator's money model and keep existing backtests`.

---

# Stage 4: order ticket on order lines

### Task 11: The order quote

**Files:**
- Create: `src/widget/trading-sim/ticket.ts`, `test/trading-sim-ticket.test.ts`

**Interfaces:**
- Consumes: Tasks 6 and 9.
- Produces:

```ts
export interface TicketPrefs { mode: SizeMode; amount: number; leverage: number }
export function defaultPrefs(account: Account): TicketPrefs; // riskUsd, startBalance / 100, 10
export function cleanPrefs(raw: unknown): TicketPrefs | undefined;
export interface TicketLevels { side: TradeSide; entry: number; sl: number; tp: number }
export type TicketWarning =
    | { kind: 'levels' } | { kind: 'amount' } | { kind: 'no-balance' }
    | { kind: 'margin'; fixLeverage?: number; fixAmount?: number }
    | { kind: 'liquidation'; fixLeverage: number };
export interface TicketQuote {
    notional: number; margin: number; liqPrice: number | null;      // null at 1x
    stopPrice: number; stopNet: number; stopLiquidates: boolean; targetNet: number;
    fees: number;                                                     // both sides at the entry price
    stopPct: number; targetPct: number; targetR: number;
    warnings: TicketWarning[]; canPlace: boolean;
}
export function quoteTicket(levels: TicketLevels, prefs: TicketPrefs, account: Account, state: AccountState): TicketQuote;
```

Only `liquidation` leaves `canPlace` true, and `no-balance` replaces `margin`. In risk modes, `fixLeverage` is `ceil(notional / available)` when at most 150; in margin mode, `fixAmount` is the available amount.

- [ ] **Step 1: Write the failing tests:**

```ts
const account = resolveAccount({});
const free = { balance: 10000, equity: 10000, usedMargin: 0, available: 10000, estimated: false };
const levels = { side: 'long' as const, entry: 100, sl: 98, tp: 104 };
const prefs = { mode: 'riskUsd' as const, amount: 100, leverage: 10 };

it('quotes an order net of fees', () => {
    const q = quoteTicket(levels, prefs, account, free);
    expect(q.notional).toBeCloseTo(4764.173, 3);
    expect(q.margin).toBeCloseTo(476.417, 3);
    expect(q.liqPrice).toBeCloseTo(90.5, 9);
    expect(q.stopNet).toBeCloseTo(-100, 6);
    expect(q.targetNet).toBeCloseTo(185.707, 2);
    expect([q.targetR, q.warnings, q.canPlace]).toEqual([2, [], true]);
});
it('shows the liquidation when the stop lies beyond it', () => {
    const q = quoteTicket(levels, { ...prefs, leverage: 100 }, account, free);
    expect(q.warnings).toEqual([{ kind: 'liquidation', fixLeverage: 39 }]);
    expect([q.stopLiquidates, q.stopPrice, q.canPlace]).toEqual([true, 99.5, true]);
    expect(q.stopNet).toBeCloseTo(-50.024, 2);
});
it('offers the lowest leverage that fits', () => {
    expect(quoteTicket(levels, prefs, account, { ...free, available: 100 }).warnings).toContainEqual({ kind: 'margin', fixLeverage: 48 });
    expect(quoteTicket(levels, prefs, account, { ...free, available: 20 }).warnings).toContainEqual({ kind: 'margin' });
});
it('offers the available amount in margin mode', () => expect(quoteTicket(levels, { mode: 'margin', amount: 200, leverage: 10 }, account, { ...free, available: 100 }).warnings).toContainEqual({ kind: 'margin', fixAmount: 100 }));
it('refuses a used-up balance', () => expect(quoteTicket(levels, prefs, account, { ...free, balance: -50, available: -50 })).toMatchObject({ warnings: [{ kind: 'no-balance' }], canPlace: false }));
it('stays finite for a very small price', () => {
    const q = quoteTicket({ side: 'long', entry: 0.00001234, sl: 0.000012, tp: 0.000013 }, prefs, account, free);
    expect(Number.isFinite(q.notional) && q.notional > 0).toBe(true);
    expect(q.stopNet).toBeCloseTo(-100, 6);
});
```

- [ ] **Step 2:** Run; expected FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the gate.

### Task 12: Move the simulator from drawings to order lines

**Files:**
- Create: `src/widget/trading-sim/sim-lines.ts`, `test/trading-sim-lines.test.ts`
- Modify: `sim-session.ts`, `order-view.ts`, `sim-storage.ts`, `test/support/sim-harness.ts`, `test/trading-sim-panel.test.ts`

**Interfaces:**
- Consumes: Tasks 3, 8, 9, 11.
- Produces:

```ts
export interface SimDraft { symbol: string; side: TradeSide; type: 'market' | 'limit'; entry: number; sl: number; tp: number; time: number }
export function simOrderLines(input: SimLinesInput): OrderLines;
export function parseLineId(id: string): { owner: 'draft' | 'pending' | 'open' | 'closing'; orderId: string | null; part: 'entry' | 'tp' | 'sl' | 'liq' } | null;
// ids: 'draft:sl', 'pending:<id>:entry', 'open:<id>:liq', 'closing:<id>:tp'

// SimSession
get draft(): SimDraft | null;
setDraft(patch: Partial<Pick<SimDraft, 'side' | 'type' | 'entry' | 'sl' | 'tp'>>): void; // a side change mirrors sl and tp
get prefs(): TicketPrefs;
setPrefs(patch: Partial<TicketPrefs>): void;
accountState(): AccountState;   // the active method's
quote(): TicketQuote | null;
```

`SimLinesInput` carries the chart symbol, a same-market test, the draft and its leverage (`draftLeverage`), pending, open, and closing orders, the armed close id, `priceOf`, and translated text with a money formatter. `SimExtras` gains `ticket?: TicketPrefs`, saved as `settings.ticket`.

Behavior (the spec's table decides what drags and closes):
- `openDraft` keeps today's ATR levels and adds no drawing. A market draft's entry follows each bar's close.
- `orderLine:drag` and `drop` on a draft update it. A `drop` on `open:<id>:sl` calls `moveStop`; the lines are set again either way, so a refused move snaps back.
- × on a draft discards it; on a pending order cancels it; on an open position arms it ("Click again to close"), and a second click closes.
- `placeDraft` refuses when the quote cannot be placed and stores `notional`, `leverage`, `feeRate`.
- A closed trade's lines stay, inert, until its closing screenshot is taken. Set the lines before taking the opening screenshot.
- A change of the chart's symbol discards the draft. A change of timeframe keeps it. A newly bound chart gets the lines and the old one is cleared.
- A liquidation toast says "Liquidated".
- Delete the drawing code: `drawingOf`, `syncStopDrawings`, `reconcileDrawing`, and the `drawing:*` listeners.

- [ ] **Step 1:** Add `orderLines: { supported: true, set, clear }` to the fake chart, recording the last `OrderLines`.
- [ ] **Step 2: Write the failing tests:**

```ts
// sim-lines
it('draws a draft with draggable target and stop, and no liquidation line at 1x', () => {
    // base: a market long draft at 100/98/104 on the chart's symbol
    const at1x = simOrderLines({ ...base, draftLeverage: 1 });
    expect(at1x.lines.map((l) => l.id)).toEqual(['draft:entry', 'draft:tp', 'draft:sl']);
    expect(at1x.lines.map((l) => l.draggable ?? false)).toEqual([false, true, true]);
    const limit10x = simOrderLines({ ...base, draft: { ...base.draft!, type: 'limit' }, draftLeverage: 10 }).lines;
    expect(limit10x[0]!.draggable).toBe(true);
    expect(limit10x.find((l) => l.id === 'draft:liq')).toMatchObject({ price: 90.5, tone: 'danger' });
});
it('lets only the stop of an open position move, and closes from the entry', () => {
    expect(byId('open:a:entry')).toMatchObject({ closable: true });
    expect([byId('open:a:entry').draggable, byId('open:a:tp').draggable, byId('open:a:sl').draggable]).toEqual([undefined, undefined, true]);
});
it("shows only the orders of the chart's symbol", () => {
    expect(simOrderLines({ ...base, draft: null, symbol: 'ETHUSDT', open: [btcTrade] }).lines).toEqual([]);
});

// session
it('places a sized order and adds no drawing', () => {
    expect(drawings).toHaveLength(0);
    expect(engine.openTrades[0]).toMatchObject({ leverage: 10, feeRate: 0.05 });
});
it('follows a dragged stop into the draft', () => { emitChart('orderLine:drag', { id: 'draft:sl', price: 99 }); expect(session.draft!.sl).toBe(99); });
it('tightens an open stop on drop and refuses a looser one', () => {
    // one open long `id` with stop `sl`; priceOfLine reads the last set lines
    emitChart('orderLine:drop', { id: `open:${id}:sl`, price: sl + 0.5 });
    emitChart('orderLine:drop', { id: `open:${id}:sl`, price: sl });
    expect(engine.openTrades[0]!.sl).toBe(sl + 0.5);
    expect(priceOfLine(`open:${id}:sl`)).toBe(sl + 0.5);
});
it('closes at market only on the second ×', () => {
    emitChart('orderLine:close', { id: `open:${id}:entry` });
    expect(engine.openTrades).toHaveLength(1);
    emitChart('orderLine:close', { id: `open:${id}:entry` });
    expect(engine.history[0]!.outcome).toBe('manual');
});
it('discards the draft when the chart moves to another symbol', () => {
    expect(session.draft).toBeNull();
    expect(session.placeDraft({ tags: '', note: '' })).toBe(false);
    expect(engine.openTrades).toHaveLength(0);
});
it("keeps a closed trade's lines until its screenshot is taken", async () => {
    // capture: () => { seen.push(lineIds()); return SHOT; }
    session.closeTrade(id);
    await flush();
    expect(seen.at(-1)).toContain(`closing:${id}:entry`);
    expect(lineIds()).toEqual([]);
});
it('places an order on a renderer without order lines', async () => {
    (chart.orderLines as { supported: boolean }).supported = false;
    await session.openDraft('long');
    expect(session.placeDraft({ tags: '', note: '' })).toBe(true);
});
it('remembers size and leverage across a reload', () => {
    session.setPrefs({ mode: 'margin', amount: 250, leverage: 25 });
    const saved = serializeSim(engine, pips, evidence, methods, extrasOf(ctx))!;
    const next: SimExtras = {};
    restoreSim(saved, new SimulationEngine(), new PipSizes(), evidence, new MethodBook(), next);
    expect(next.ticket).toEqual({ mode: 'margin', amount: 250, leverage: 25 });
});
```

- [ ] **Step 3:** Run; expected FAIL.
- [ ] **Step 4:** Implement. Rewrite the panel tests that assert drawings to assert lines; keep each test's intent.
- [ ] **Step 5:** Run the gate.

### Task 13: The order ticket

**Files:**
- Modify: `order-view.ts`, `sim-panel.ts` (open a method card's account)
- Create: `test/trading-sim-order-view.test.ts`

**Interfaces:**
- Consumes: `session.draft`, `setDraft`, `prefs`, `setPrefs`, `quote`, `accountState`.
- Produces: elements `[data-sim="side-long"|"side-short"|"amount"|"leverage-input"|"tp"|"sl"|"place"]`, summary rows `[data-row="notional"|"margin"|"liq"|"target"|"stop"|"fees"]`, warnings `[data-warning="<kind>"]` with `button[data-fix]`.

Layout and fields follow the spec's "Side panel". Size mode is a toggle group; leverage is `createSlider` (1–150) with a number field and quick values 1, 5, 10, 25, 50, 100, 150. Buy/Sell opens a draft, or switches its side. Invalid text shows a toast and restores the value. A replay step never overwrites the field being typed in. The `no-balance` fix opens the active method's account (Task 14 builds it).

- [ ] **Step 1: Write the failing tests:**

```ts
it('shows what the order costs and pays, net of fees', async () => {
    await session.openDraft('long');
    const q = session.quote()!;
    expect(row('notional')).toContain(money(q.notional));
    expect(row('stop')).toContain(money(Math.abs(q.stopNet)));
    expect(row('target')).toContain(money(q.targetNet));
});
it('fixes a stop beyond the liquidation price in one click', async () => {
    await session.openDraft('long');
    session.setPrefs({ leverage: 150 });
    click('[data-warning="liquidation"] button[data-fix]');
    const d = session.draft!;
    expect(session.prefs.leverage).toBe(maxLeverageForStop(d.side, d.entry, d.sl));
    expect(host.querySelector('[data-warning="liquidation"]')).toBeNull();
});
it('keeps the previous amount when the text is not a number', () => {
    type('amount', '1,5');
    expect(session.prefs.amount).toBe(100);
    expect(toasts.at(-1)![1]).toBe('error');
});
it('says why when old trades used up the balance', () => {
    // setAccount(null, { startBalance: 100, estimateRisk: 200 }); import one old trade at -1R
    expect(host.querySelector('[data-warning="no-balance"] button[data-fix]')).toBeTruthy();
    expect(place.disabled).toBe(true);
});
it('keeps a typed stop while the replay steps', () => {
    field('sl').focus();
    field('sl').value = '99.12';
    emitChart('bar', nextBar(1, 101, 103, 102));
    expect(field('sl').value).toBe('99.12');
});
```

- [ ] **Step 2:** Run; expected FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the gate.

### Task 14: Accounts on the method cards

**Files:**
- Modify: `method-cards.ts`, `sim-panel.ts`
- Test: `test/trading-sim-panel.test.ts`

**Interfaces:**
- Consumes: `MethodBook.accountOf/setAccount`, `accountState`.
- Produces: `MethodCards.openAccount(id: string | null): void`.

Account fields are `[data-account="startBalance"|"feeRate"|"estimateRisk"]` inside the card's `[data-method]`. The add form has a name and a start balance (prefilled 10000). Each card has a closed **Account** section: start balance, fee percent per side, assumed risk for older trades (placeholder: 1% of the start balance). The card shows its balance. The "No method" card is always shown, so its account can be set.

- [ ] **Step 1: Write the failing tests:**

```ts
it('creates a method with its start balance', () => {
    addMethod('Breakout', '5000');
    expect(methods.accountOf(methods.methods[0]!.id)).toEqual({ startBalance: 5000 });
});
it('saves the start balance of "No method" with no trades', () => {
    setStartBalance('none', '2500');
    expect(serializeSim(engine, pips, evidence, methods)!.settings).toMatchObject({ account: { startBalance: 2500 } });
});
it('refuses 0 or text and keeps the old balance', () => {
    for (const text of ['2500', '0', 'abc']) setStartBalance('none', text);
    expect(methods.accountOf(null).startBalance).toBe(2500);
});
it('moves a result to the other account when a trade changes method', () => {
    // one old +2R trade (+200 estimated) under "No method", and an empty method `m`
    expect(card('none').textContent).toContain('10,200');
    view.moveToMethod(tradeId, m);
    expect(card(m).textContent).toContain('10,200');
    expect(card('none').textContent).toContain('10,000');
});
```

- [ ] **Step 2:** Run; expected FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the gate.
- [ ] **Step 5 (stage end): browser probe.** In the playground: place a trade, drag the stop and see the ticket follow, set 100x and step the replay to a liquidation, check the saved screenshot shows the lines. Show the user; commit after approval: `Trade with a demo account and chart order lines`.

---

# Stage 5: bottom dock

### Task 15: The dock

**Files:**
- Create: `src/widget/trading-sim/sim-dock.ts`, `test/trading-sim-dock.test.ts`
- Modify: `sim-panel.ts`, `sim-session.ts`, `test/support/sim-harness.ts`, `test/trading-sim-panel.test.ts`

**Interfaces:**
- Consumes: `PositionsView`, `HistoryView`, `SimStatsView`, `SimSession`.
- Produces:

```ts
export type DockTab = 'positions' | 'pending' | 'history' | 'stats';
export class SimDock {
    constructor(ctx: WidgetContext, session: SimSession, views: { positions: PositionsView; pending: PositionsView; history: HistoryView; stats: SimStatsView });
    open(): void; close(): void; get isOpen(): boolean; showTab(tab: DockTab): void; render(): void; destroy(): void;
}
// TradingSimView.onPanelOpen(): void — wired to the side panel handle's onOpen
```

Account bar: `[data-sim="dock-buy"|"dock-sell"]` with the last revealed price, and `[data-figure="balance"|"equity"|"margin"|"result"|"winrate"]` for the active method (result in USD, percent, and R), plus `[data-sim="dock-collapse"|"dock-close"]` buttons and, on Statistics, `[data-sim="dock-shrink"]`. The dock is `.vela-sim-dock`, its body `.vela-sim-dock-body`. The dock body is 220 px high and scrolls. The side panel keeps **Order** and **Methods**; `onShow` gains `'pending'` (sent when a limit order is placed); `'positions'` and `'pending'` show that dock tab. The Statistics tab calls `cover(true)`; **Shrink** calls `cover(false)` and returns to the previous tab.

- [ ] **Step 1:** Add `dockStrip` (appends to `host`; the returned function removes it and has `cover`) and `togglePanel` to the harness context.
- [ ] **Step 2: Write the failing tests:**

```ts
it('opens with the simulator and stays when the side panel closes', () => {
    view.onPanelOpen();
    view.el.remove();
    expect(host.querySelector('.vela-sim-dock')).not.toBeNull();
});
it('keeps trades and their lines when the dock is closed', () => {
    // one open long `id`, dock open
    click('[data-sim="dock-close"]');
    expect(host.querySelector('.vela-sim-dock')).toBeNull();
    expect(engine.openTrades).toHaveLength(1);
    expect(lineIds()).toContain(`open:${id}:entry`);
});
it("shows the active method's account", () => expect(figure('balance')).toContain('10,000.00'));
it('opens the ticket with a draft from the account bar', async () => {
    click('[data-sim="dock-sell"]');
    await flush();
    expect(session.draft!.side).toBe('short');
    expect(togglePanel).toHaveBeenCalledWith('vela.tradingSim', true);
});
it('offers to start a replay from Buy without one', async () => {
    replay.state.active = false;
    click('[data-sim="dock-buy"]');
    await flush();
    expect(session.draft).toBeNull();
    expect(togglePanel).toHaveBeenCalledWith('vela.tradingSim', true);
    expect(host.querySelector<HTMLElement>('.vela-sim-need')!.hidden).toBe(false);
});
it('covers the chart on Statistics and returns on Shrink', () => {
    dock.showTab('stats');
    expect(covered()).toBe(true);
    click('[data-sim="dock-shrink"]');
    expect(covered()).toBe(false);
    expect(activeTab()).toBe('positions');
});
it('collapses to the account bar', () => {
    click('[data-sim="dock-collapse"]');
    expect(host.querySelector<HTMLElement>('.vela-sim-dock-body')!.hidden).toBe(true);
    expect(figure('balance')).toContain('10,000.00');
});
```

- [ ] **Step 3:** Run; expected FAIL.
- [ ] **Step 4:** Implement; move the panel tests of Positions, History, and Stats to query `host`.
- [ ] **Step 5:** Run the gate.

### Task 16: Money in positions and history

**Files:**
- Modify: `positions-view.ts`, `history-view.ts`
- Test: `test/trading-sim-dock.test.ts`

Position cards add the net result in USD, margin, leverage, and liquidation price. History cards add leverage, money result, balance after the trade (from `balanceCurve` of the trade's own method, whatever the filter), and a "Liquidated" badge. An estimated value starts with `≈`.

- [ ] **Step 1: Write the failing tests:**

```ts
it("shows an old trade's estimate and the balance after it", () => {
    // import one +2R trade `t1` without size, then dock.showTab('history')
    expect(card('t1').textContent).toContain('≈+200.00');
    expect(card('t1').textContent).toContain('10,200.00');
});
it('shows a recorded result without ≈', () => {
    // long 100 → 104, notional 1000, feeRate 0.05
    expect(card('sized').textContent).toContain('+38.98');
    expect(card('sized').textContent).not.toContain('≈');
});
it('labels a liquidated trade', () => {
    expect(card('liquidated').textContent).toContain('Liquidated');
});
it("updates a position's USD result as the replay steps", () => {
    const before = card(id).textContent;
    emitChart('bar', nextBar(1, 101.5, 103, 102.9));
    expect(card(id).textContent).not.toBe(before);
});
```

- [ ] **Step 2:** Run; expected FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the gate.
- [ ] **Step 5 (stage end):** Probe in the playground at 1280×800 and 900×700, in both themes. Show the user; commit after approval: `Move the simulator's account and history into a bottom dock`.

---

# Stage 6: statistics

### Task 17: Money statistics and lessons

**Files:**
- Create: `src/widget/trading-sim/money-stats.ts`, `test/trading-sim-money-stats.test.ts`

**Interfaces:**
- Consumes: `closedNet`, `computeStats`.
- Produces:

```ts
export type StatsUnit = 'usd' | 'r' | 'percent';
export interface StatsSource { trades: readonly SimTrade[]; netOf(t: SimTrade): { value: number; estimated: boolean }; account: Account | null } // null: not one account's history
export interface MoneyStats {
    count: number; estimated: number; net: number; netPercent: number | null; start: number | null; current: number | null;
    wins: number; losses: number; breakeven: number; winRate: number; avgWin: number | null; avgLoss: number | null;
    drawdown: number; drawdownPercent: number | null; losingStreak: number;
    curve: LinePoint[]; perTrade: Array<{ n: number; value: number; estimated: boolean }>;   // newest 50
    fees: number; grossProfit: number; liquidations: number; largestLoss: number; avgLeverage: number | null;
    sides: Record<TradeSide, { count: number; net: number }>;
}
export function computeMoneyStats(source: StatsSource, unit: StatsUnit): MoneyStats;
export type Lesson =
    | { kind: 'profit-low-winrate' | 'profit-high-winrate' | 'loss-low-winrate' | 'loss-high-winrate' }
    | { kind: 'fees'; share: number } | { kind: 'side'; better: TradeSide } | { kind: 'liquidations' | 'few-trades' | 'estimated'; count: number };
export function lessonsOf(stats: MoneyStats): Lesson[];
```

Rules: wins and losses follow price (R), as today. "High" win rate means 0.5 or more; no profit lesson when net is 0. `grossProfit` sums positive pre-fee results of money trades; the fees lesson needs `grossProfit > 0` and `fees >= 0.1 × grossProfit`. The side lesson needs 5 trades on each side and different nets. `few-trades` is under 20. With `account: null`, balances and percent are `null`, the curve starts at 0, and `percent` is treated as `usd`. `fees` and `grossProfit` are always USD.

- [ ] **Step 1: Write the failing tests:**

```ts
it('sums money, marks estimates, and orders by close time', () => {
    // start 1000: a +38.98 money win closing first, then an old -1R trade with estimateRisk 10, given in reverse order
    expect(s.curve.map((p) => p.y)).toEqual([1000, expect.closeTo(1038.98, 6), expect.closeTo(1028.98, 6)]);
    expect([s.estimated, s.netPercent]).toEqual([1, expect.closeTo(2.898, 6)]);
});
it('measures the largest fall from a peak', () => {
    const s = computeMoneyStats(sourceOf([100, -200, 50], 1000), 'usd'); // nets in close order, start 1000
    expect(s.drawdown).toBeCloseTo(200, 6);
    expect(s.drawdownPercent).toBeCloseTo(20, 6);
});
it('hides balance and percent when the trades are not one account', () => {
    const s = computeMoneyStats({ ...source, account: null }, 'percent');
    expect([s.start, s.current, s.netPercent]).toEqual([null, null, null]);
    expect(s.curve[0]!.y).toBe(0);
});
it('keeps the R figures of old trades', () => expect(computeMoneyStats(source, 'r').net).toBe(computeStats(source.trades).netR));
it('applies each lesson rule at its threshold', () => {
    // stats(overrides) builds a MoneyStats with nothing to say
    const kinds = (o: Partial<MoneyStats>) => lessonsOf(stats(o)).map((l) => l.kind);
    expect(kinds({ count: 19 })).toContain('few-trades');
    expect(kinds({ count: 20 })).not.toContain('few-trades');
    expect(kinds({ fees: 10, grossProfit: 100 })).toContain('fees');
    expect(kinds({ fees: 9.99, grossProfit: 100 })).not.toContain('fees');
    expect(kinds({ sides: { long: { count: 4, net: 9 }, short: { count: 9, net: 1 } } })).not.toContain('side');
    expect(kinds({ sides: { long: { count: 5, net: 9 }, short: { count: 5, net: 1 } } })).toContain('side');
    expect(kinds({ liquidations: 1 })).toContain('liquidations');
});
```

- [ ] **Step 2:** Run; expected FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the gate.

### Task 18: The statistics view

**Files:**
- Modify: `sim-stats-view.ts`, `sim-dock.ts`
- Test: `test/trading-sim-stats-view.test.ts`

**Interfaces:**
- Consumes: `computeMoneyStats`, `lessonsOf`, `MethodBook.accountOf`, `computeStats`/`buildStatsModel` (Details).
- `SimStatsView` keeps `render(trades, symbol, methods?)`. Sections carry `data-section="net"|"winrate"|"sizes"|"fall"|"balance"|"pertrade"|"lessons"|"details"`; unit buttons carry `data-unit`; the estimate footnote carries `data-footnote="estimated"`; each lesson is an `li`.

Follow the spec's list, in order. Method filter opens on the active method; **the symbol filter now defaults to All symbols**, so the account figures show. The unit switch (USD, R, %) lasts for the session. Details is a closed `<details>` with today's R, pips, streaks, target-ratio table, and pip size, plus fees, liquidations, largest loss, and average leverage. Estimated money carries `≈` and a footnote. Charts reuse `createLineChart` and `createBarChart`; profit and loss differ by bar direction and sign, not color alone.

- [ ] **Step 1: Write the failing tests** (replace the tests of the old layout; keep the pip-size and ratio-table tests inside Details):

```ts
it("opens on the active method across all symbols, with its balance", () => {
    // active method: a +38.98 BTC trade and an ETH trade at 0; another method: any trade
    expect(section('net').textContent).toContain('10,038.98');
});
it('switches between USD, R and percent', () => {
    unit('r');
    expect(section('net').textContent).toMatch(/\dR/);
    unit('percent');
    expect(section('net').textContent).toContain('%');
});
it('hides balance and percent for All methods and for one symbol', () => {
    for (const narrow of [() => view.setMethodFilter('all'), () => view.setScope('symbol')]) {
        narrow();
        expect(section('balance').textContent).not.toContain('10,0');
        expect(view.el.querySelector<HTMLElement>('[data-unit="percent"]')!.hidden).toBe(true);
    }
});
it('marks estimated money with ≈ and a footnote', () => {
    expect(section('net').textContent).toContain('≈');
    expect(view.el.querySelector('[data-footnote="estimated"]')).not.toBeNull();
});
it("keeps the technical figures under Details, equal to today's", () => {
    const s = computeStats(trades, { pipOf: (t) => pips.pipOf(t) });
    const details = section('details');
    expect((details as HTMLDetailsElement).open).toBe(false);
    expect(details.textContent).toContain(signedR(format, s.netR));
    expect(details.textContent).toContain(format.price(s.netPips, { decimals: 1 }));
    expect(details.textContent).toContain(String(s.longestLosingStreak));
});
it('draws one bar per trade, newest 50', () => {
    // 60 closed trades
    expect(section('pertrade').querySelectorAll('[data-slot="bar-chart"]')).toHaveLength(1);
    expect(section('pertrade').textContent).toContain('Newest 50 of 60 trades');
});
it('says what to learn', () => {
    // three trades: fewer than 20, one liquidated
    expect(section('lessons').querySelectorAll('li').length).toBeGreaterThanOrEqual(2);
});
```

- [ ] **Step 2:** Run; expected FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the gate.
- [ ] **Step 5 (stage end):** In the playground, import `test/fixtures/sim-backup-v1.json` (and the user's own backup, if they offer one) and check it appears in the new statistics, in both themes. Show the user; commit after approval: `Rework the simulator's statistics in plain language`.

---

# Stage 7: text, changelog, docs

### Task 19: Indonesian text and changelog

**Files:**
- Create: `test/trading-sim-locale.test.ts`
- Modify: `src/locales/id.json`, `CHANGELOG.md`

Only 24 of the simulator's 145 messages have Indonesian today. Translate all of them, old and new, so the simulator is not half English.

- [ ] **Step 1: Write the failing test:**

```ts
import en from '../src/locales/en.json';
import id from '../src/locales/id.json';

it('translates every simulator message into Indonesian', () => {
    expect(Object.keys(en).filter((k) => k.startsWith('widget.sim.') && !(k in id))).toEqual([]);
});
```

- [ ] **Step 2:** Run; expected FAIL, listing the missing ids.
- [ ] **Step 3:** Add the translations; run `npm run i18n:extract`.
- [ ] **Step 4:** Under `## [Unreleased]`, add entries for users: **Added** — demo account with leverage; order lines on the chart (and `chart.orderLines`); the simulator dock. **Changed** — orders are no longer position drawings; statistics lead with money in plain language; backups from this version do not import into earlier ones. **Fixed** — closing a position after switching symbols used the other symbol's price.
- [ ] **Step 5:** Run the gate.
- [ ] **Step 6:** Show the user; commit after approval: `Translate the simulator to Indonesian and note the changes`.
- [ ] **Step 7:** Tell the user which of `docs/user/trading-tools.md`, the API docs, and `skills/*/SKILL.md` are stale (they do not describe `chart.orderLines`, the account, or the dock), and ask whether to update them.
