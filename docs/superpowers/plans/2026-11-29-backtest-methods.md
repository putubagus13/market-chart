# Backtest Methods Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a user keep their trade-simulator history per trading method ("S&R", "Chart pattern & breakout", …), see each method's win rate on a card, and pick a card to continue backtesting where that method left off.

**Architecture:** A pure `MethodBook` (new `methods.ts`) holds the user's methods, the active one, and each method's last replay session. Every trade and order record gains an optional `methodId`, captured when the order is placed. The simulator panel gets a **Methods** tab of cards; **Continue** switches the active chart to the method's last symbol and timeframe and restarts the bar replay at its last bar. Everything persists in the existing `vela.tradingSim` payload and the backup file.

**Tech Stack:** TypeScript, Vitest (node + jsdom), the widget kit (`@luxalgo/vela-ui`), the existing simulator modules in `src/widget/trading-sim/`.

**Spec:** No separate spec. The decisions below were made by the user on 2026-11-29 and are binding.

## Decisions (binding)

1. **One card per method**, across all symbols. A card shows the method's combined statistics; the Stats tab's existing "This symbol / All symbols" scope still applies inside a method. The card remembers the symbol and timeframe last used with it.
2. **Continue = resume at the last point.** The chart switches to the method's last symbol and timeframe, the bar replay starts again at the last replayed bar, and new trades join that method.
3. **"Probability profit" on a card = win rate**, exactly as the Stats tab computes it (`computeStats(...).winRate`).
4. **Trades without a method** (all existing ones) appear on a **"No method"** card and can be moved to a method one by one. Nothing is deleted.

## Global Constraints

- Everything in the repo is English: code, comments, commit messages, docs. Never name other charting products.
- Every user-facing text goes through `msg('widget.sim.…', 'English text')`; run `npm run i18n:extract`, and add Indonesian translations for every new key to `src/locales/id.json` (sorted, 4-space JSON).
- Saved data and backup files are untrusted: every new field is validated on the way in; a malformed entry is skipped, never thrown on.
- A method is captured when an order is placed: switching the active method later never moves an open trade, a pending order, or a closed trade.
- Limits: method name 1–40 characters after trimming, unique ignoring case; at most 30 methods; method ids are 1–64 characters.
- The gate for every task: `npm run typecheck`, `npm run lint`, `npm run test`, `npm run build` (AGENTS.md). CSS uses tokens (`${t.…}`), never raw colours or radii.
- Present, don't commit: each task's commit step happens only after the user approves (AGENTS.md "Commit discipline").

## Review Focus

1. **Deleting a method that has trades** — its trades must move to "No method", never vanish (Task 2, Task 5).
2. **Continue when the saved symbol no longer resolves** (its source is blocked today) — the method still becomes active, a toast says the symbol cannot be opened, and no replay starts (Task 6).
3. **Trades that point at a method that does not exist** (restored from an older document or a partial backup) — they count under "No method" everywhere (Task 1, Task 5).
4. **A pending order placed under method A while the user switches to method B before it fills** — the filled trade belongs to A (Task 2).
5. **Duplicate or blank method names** ("s&r" next to "S&R", "   ") — rejected with a message; long names are cut to 40 characters (Task 1, Task 5).

---

## File Structure

| File | Responsibility |
|---|---|
| `src/widget/trading-sim/methods.ts` (new) | `SimMethod`, `MethodSession`, `MethodBook` (add, rename, remove, active, sessions, JSON), `methodSummary()`, `tradesOfMethod()`. Pure. |
| `src/widget/trading-sim/sim-engine.ts` | `methodId` on `OpenOrder`, `SimTrade`, `SimOrderRecord`; `setMethod()`, `unassignMethod()`; validation. |
| `src/widget/trading-sim/trade-archive.ts` | `methodId` in `TRADE_KEYS`/`ORDER_KEYS`; optional `methods` in the backup. |
| `src/widget/trading-sim/sim-panel.ts` | `methodsOf(ctx)`, persistence, the Methods tab, the active-method picker on the Order tab, Continue, session recording, method picker in the trade editor. |
| `src/widget/trading-sim/method-cards.ts` (new) | The Methods tab's DOM: cards, add form, rename/delete. Keeps `sim-panel.ts` from growing further. |
| `src/widget/trading-sim/sim-stats-view.ts` | A method filter beside the symbol scope. |
| `test/trading-sim-methods.test.ts` (new) | `MethodBook` and summaries. |
| `test/trading-sim.test.ts`, `test/trading-sim-panel.test.ts`, `test/trading-sim-stats-view.test.ts` | Engine, panel and stats additions. |

---

### Task 1: The method book (pure model)

**Files:**
- Create: `src/widget/trading-sim/methods.ts`
- Test: `test/trading-sim-methods.test.ts`

**Interfaces:**
- Produces:
  - `export const MAX_METHODS = 30; export const MAX_METHOD_NAME = 40; export const MAX_METHOD_ID = 64;`
  - `export interface MethodSession { symbol: string; timeframe: string; cursorTime: number }`
  - `export interface SimMethod { id: string; name: string; createdAt: number; session?: MethodSession }`
  - `export type AddResult = { ok: true; method: SimMethod } | { ok: false; reason: 'empty' | 'duplicate' | 'full' }`
  - `export class MethodBook { get methods(): readonly SimMethod[]; get activeId(): string | null; add(name: string, now: number, id?: string): AddResult; rename(id: string, name: string): AddResult; remove(id: string): boolean; setActive(id: string | null): void; recordSession(id: string, session: MethodSession): void; has(id: string | undefined): boolean; nameOf(id: string | undefined): string | null; toJSON(): { methods: SimMethod[]; active: string | null }; restore(payload: unknown): void; subscribe(cb: () => void): () => void }`
  - `export function isMethodId(v: unknown): v is string` (string, 1..`MAX_METHOD_ID` chars)
  - `export function tradesOfMethod<T extends { methodId?: string }>(items: readonly T[], methodId: string | null, book: MethodBook): T[]` — `null` means "No method": items with no `methodId` **or** a `methodId` the book does not hold.
  - `export interface MethodSummary { total: number; winRate: number; netR: number }`
  - `export function methodSummary(trades: readonly SimTrade[]): MethodSummary` — `total`, `winRate`, `netR` taken from `computeStats(trades, { pipOf: (t) => t.pip })`.

- [ ] **Step 1: Write the failing tests** in `test/trading-sim-methods.test.ts`:
  - `adds a method with a trimmed name and a fresh id` — `add('  S&R  ', 1)` → `ok`, `name === 'S&R'`, `isMethodId(method.id)`, `createdAt === 1`.
  - `rejects a blank name, a name already used in any case, and a 31st method` — `add('   ')` → `reason 'empty'`; after `add('S&R')`, `add('s&r')` → `'duplicate'`; 30 adds then one more → `'full'`.
  - `cuts a long name to 40 characters` — `add('x'.repeat(60))` → name length 40.
  - `renames with the same rules` — rename to another method's name in different case → `'duplicate'`; rename to `'Breakout'` → ok.
  - `removing the active method clears the active one` — `setActive(a.id); remove(a.id)` → `activeId === null`.
  - `setActive ignores an id it does not hold` — `setActive('nope')` → `activeId` unchanged.
  - `records the last session per method` — `recordSession(a.id, { symbol: 'binance:BTCUSDT', timeframe: '60', cursorTime: 5 })` → `methods[0].session` equals it; a session for an unknown id is ignored.
  - `round-trips its JSON and skips malformed entries` — `restore({ methods: [valid, { id: 3 }, { id: 'x', name: '' }, { id: 'y', name: 'Y', createdAt: 1, session: { symbol: 'S', timeframe: '60', cursorTime: 'bad' } }], active: 'missing' })` → keeps the valid one and `Y` without its session; `activeId === null`.
  - `tradesOfMethod treats an unknown method id as "No method"` — items `[{ methodId: a.id }, {}, { methodId: 'gone' }]` → for `a.id` one item, for `null` two items.
  - `methodSummary reports the win rate the Stats tab reports` — for a fixture of closed trades, `methodSummary(trades).winRate === computeStats(trades, { pipOf: (t) => t.pip }).winRate`, and `total`/`netR` likewise; empty list → `{ total: 0, winRate: 0, netR: 0 }`.
  - `notifies subscribers on every change` — add, rename, remove, setActive, recordSession each call the listener once.

- [ ] **Step 2: Run** `npx vitest run test/trading-sim-methods.test.ts` — Expected: FAIL (`Cannot find module '…/methods'`).

- [ ] **Step 3: Implement** `methods.ts`. Ids: `m_` + `Date.now().toString(36)` + a short random suffix when none is given (the optional `id` argument exists for tests and backup import). Name uniqueness compares `trim().toLowerCase()`.

- [ ] **Step 4: Run** the test file — Expected: PASS.

- [ ] **Step 5: Commit** (after approval): `git add src/widget/trading-sim/methods.ts test/trading-sim-methods.test.ts` — "Add a method book for grouping simulator trades by trading method".

---

### Task 2: Trades carry their method

**Files:**
- Modify: `src/widget/trading-sim/sim-engine.ts` (types at the top, `place`, `placePending`, the fill path in `onBar`, `recordOf`, `isClosedTrade`, `isOrderRecord`)
- Test: `test/trading-sim.test.ts`

**Interfaces:**
- Consumes: `isMethodId` (Task 1).
- Produces:
  - `methodId?: string` on `OpenOrder`, `SimTrade`, `SimOrderRecord` (and so on `PendingOrder`).
  - `SimulationEngine.setMethod(id: string, methodId: string | null): boolean` — sets or clears the method of any trade, pending order, open trade or order record the engine holds; emits; `false` for an unknown id.
  - `SimulationEngine.unassignMethod(methodId: string): number` — clears that method from everything that holds it; returns how many records changed; emits when > 0.

- [ ] **Step 1: Write the failing tests:**
  - `a placed trade keeps the method it was placed with` — `place({ …order, methodId: 'm1' })` → open trade and, after its stop hits, the closed trade have `methodId 'm1'`.
  - `a pending order keeps its method through the fill, whatever is active later` — `placePending({ …, methodId: 'A' }, ref)`, then fill it via `onBar` → the trade's `methodId === 'A'`.
  - `an order that never fills keeps its method in the log` — cancel a pending order with `methodId 'A'` → `orderLog[0].methodId === 'A'`.
  - `setMethod moves one record and can clear it` — `setMethod(trade.id, 'B')` → `'B'`; `setMethod(trade.id, null)` → no `methodId` key; unknown id → `false`.
  - `unassignMethod clears a deleted method everywhere and says how many` — two closed trades and one record with `'A'` → returns 3; none keeps `'A'`.
  - `saved trades with a malformed methodId are skipped, valid ones kept` — `restoreHistory({ trades: [{ …closed, methodId: 5 }, { …closed2, methodId: 'A' }] })` → one trade.

- [ ] **Step 2: Run** `npx vitest run test/trading-sim.test.ts` — Expected: the new tests FAIL.

- [ ] **Step 3: Implement.** `place`/`placePending` copy `methodId` like `tags`; `recordOf` carries it; validators accept `methodId === undefined || isMethodId(methodId)`.

- [ ] **Step 4: Run** the test file — Expected: PASS. `npm run typecheck` will now fail in `trade-archive.ts` (`TRADE_KEYS` lacks `methodId`): that is Task 3's first step, so do Task 3 before committing.

- [ ] **Step 5: Commit** together with Task 3 (after approval).

---

### Task 3: Backups keep methods

**Files:**
- Modify: `src/widget/trading-sim/trade-archive.ts`
- Test: `test/trading-sim-panel.test.ts` (it already exercises `buildBackup`/`parseBackup`)

**Interfaces:**
- Consumes: `SimMethod`, `MethodBook.restore` validation rules (Task 1).
- Produces:
  - `methodId: true` in `TRADE_KEYS` and `ORDER_KEYS`.
  - `Backup.methods?: SimMethod[]`; `buildBackup(input)` takes `methods: readonly SimMethod[]` and writes it when non-empty.
  - `parseBackup` returns `backup.methods` (validated; absent → `[]`). `ARCHIVE_VERSION` stays `1`: the field is optional and older readers ignore it.
  - The dataset export (`buildDataset`) adds `methodId` to each row when present.

- [ ] **Step 1: Write the failing tests:**
  - `a backup carries the methods and each trade's method` — build with one method and a trade `methodId: m.id`, parse it back → same method, trade keeps `methodId`.
  - `a backup from before methods still imports` — parse a backup object without `methods` → `ok`, `methods` empty, trades intact.
  - `malformed methods in a backup are dropped, not fatal` — `methods: [{ id: 1 }, valid]` → one method.

- [ ] **Step 2: Run** `npx vitest run test/trading-sim-panel.test.ts` — Expected: new tests FAIL.
- [ ] **Step 3: Implement** the changes above.
- [ ] **Step 4: Run** the test file and `npm run typecheck` — Expected: PASS, no type errors.
- [ ] **Step 5: Commit** Tasks 2 and 3 (after approval): "Record each trade's trading method and keep it in backups".

---

### Task 4: Methods persist with the simulator

**Files:**
- Modify: `src/widget/trading-sim/sim-panel.ts` (`serializeSim`, `restoreSim`, a new `methodsOf`, the import handler, `installTradingSimulator`)
- Test: `test/trading-sim-panel.test.ts`

**Interfaces:**
- Consumes: `MethodBook` (Task 1), `Backup.methods` (Task 3).
- Produces:
  - `export function methodsOf(ctx: Pick<WidgetContext, 'host'>): MethodBook` — one book per shell root (a `WeakMap`, like `simulatorOf`).
  - `serializeSim(engine, pips, evidence, methods: MethodBook)` adds `methods: methods.toJSON()` and returns a payload when the book holds any method even with no trades.
  - `restoreSim(payload, engine, pips, evidence, methods: MethodBook)` restores the book.
  - Importing a backup merges its methods: an id the book already holds is skipped; a new one is added with its id (`add(name, createdAt, id)`); a name clash gets ` (2)`, ` (3)` … appended.
  - The view subscribes to the book and calls `ctx.stateChanged()` on every change.

- [ ] **Step 1: Write the failing tests:**
  - `the saved payload round-trips the methods and the active one`.
  - `a payload with methods but no trades is still saved` — `serializeSim` returns a defined value.
  - `importing a backup adds its methods without touching existing ones, renaming a clash` — book has `S&R` (id a); backup has `S&R` (id b) and `Breakout` (id c) → book: `S&R`, `S&R (2)`, `Breakout`.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement**, updating the two `registerStatePersistence` callbacks, the backup build/import call sites, and the existing tests that call `serializeSim`/`restoreSim` with three arguments (pass `new MethodBook()`).
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** (after approval): "Save the simulator's methods with its history".

---

### Task 5: The Methods tab and the active method

**Files:**
- Create: `src/widget/trading-sim/method-cards.ts`
- Modify: `src/widget/trading-sim/sim-panel.ts` (tab list, Order tab picker, `submit` path that builds `full`, the trade label editor), `src/locales/en.json` + `catalog.d.ts` (generated), `src/locales/id.json`
- Test: `test/trading-sim-panel.test.ts`

**Interfaces:**
- Consumes: `MethodBook`, `methodSummary`, `tradesOfMethod` (Task 1); `engine.setMethod`, `engine.unassignMethod` (Task 2).
- Produces:
  - Tab `{ value: 'methods', label: TEXT.tabMethods }`, first in the list; it becomes the default tab when the book holds at least one method, else `'order'` stays the default.
  - `export class MethodCards { readonly el: HTMLElement; constructor(ctx: WidgetContext, book: MethodBook, onContinue: (methodId: string | null) => void); render(trades: readonly SimTrade[]): void; destroy(): void }`
  - Each card: name, `{count} trades`, win rate as a percent (`fmt.percent(winRate * 100)`), net R, and the last session as `{symbol} · {timeframe}` with its date (absent: "Not started yet"); buttons **Continue**, **Rename**, **Delete** (two-click confirm, like Clear history). The active card is marked (`data-active`, `aria-current="true"`).
  - A **No method** card, shown only when at least one closed trade has no method (or an unknown one); it has Continue (sets the active method to `null`) and no rename/delete.
  - An add form at the top: text input + **Add method**; errors from `AddResult.reason` show inline.
  - Deleting a method calls `engine.unassignMethod(id)` then `book.remove(id)`.
  - Order tab: a select **Method** listing the methods and "No method", bound to `book.activeId`; `submit` adds `methodId: book.activeId` to the order when not null.
  - Trade label editor (history card): a **Method** select next to tags/note calling `engine.setMethod(id, value || null)`.
  - New texts (English source → Indonesian): `tabMethods` Methods → Metode; `addMethod` Add method → Tambah metode; `methodName` Method name → Nama metode; `methodHint` e.g. S&R, Breakout → mis. S&R, Breakout; `methodEmpty` Name the method first → Beri nama metodenya dulu; `methodDuplicate` A method with that name already exists → Metode dengan nama itu sudah ada; `methodFull` You can keep up to {max} methods → Maksimal {max} metode; `noMethod` No method → Tanpa metode; `method` Method → Metode; `continue` Continue → Lanjutkan; `rename` Rename → Ganti nama; `deleteMethod` Delete method → Hapus metode; `confirmDeleteMethod` Click again: its trades move to No method → Klik lagi: trade-nya pindah ke Tanpa metode; `methodTrades` {count, plural, one {# trade} other {# trades}} → {count, plural, other {# trade}}; `winRate` Win rate → Win rate; `notStarted` Not started yet → Belum dimulai; `methodsEmpty` Create a method for each way you trade, then backtest each one on its own. → Buat satu metode untuk tiap cara trading, lalu backtest masing-masing secara terpisah.

- [ ] **Step 1: Write the failing tests** (jsdom, using the file's existing fake chart/ctx):
  - `shows one card per method with its trades, win rate and net R` — two methods, trades split 2/1 with known results → card texts include `2 trades`, the expected percent, and net R.
  - `a trade without a method, or with a deleted one, shows on the No method card`.
  - `no No method card when every trade has a method`.
  - `adding rejects a duplicate name with a message and keeps the list`.
  - `deleting asks twice, then moves its trades to No method`.
  - `an order placed while a method is active belongs to it` — set the Order tab's method select, place an order through the existing helper → the trade's `methodId`.
  - `moving a closed trade to another method from its card updates both cards`.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement**; run `npm run i18n:extract` and add the Indonesian strings above to `src/locales/id.json`.
- [ ] **Step 4: Run** the test file, `npm run lint` (tokens only), `npm run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** (after approval): "Add a Methods tab: one card per trading method with its win rate".

---

### Task 6: Continue where a method left off

**Files:**
- Modify: `src/widget/trading-sim/sim-panel.ts`
- Test: `test/trading-sim-panel.test.ts`

**Interfaces:**
- Consumes: `MethodBook.setActive`, `recordSession`, `methods[].session` (Task 1); `MethodCards` `onContinue` (Task 5); `WorkspaceReplay.start({ from })`, `stop()`, `state`, events `replay:step` / `replay:end`; `ctx.setSymbol`, `ctx.setTimeframe`; chart event `load:end`.
- Produces:
  - `TradingSimView.continueMethod(methodId: string | null): Promise<void>`:
    1. `book.setActive(methodId)`; switch to the Order tab.
    2. No session (or `null`): stop there; the user starts a replay with the existing button.
    3. Session: if the replay is active, `replay.stop()`. If `chart.data.resolve(session.symbol)` is null → toast `cannotOpen` ("{symbol} cannot be opened right now") and stop. Otherwise `ctx.setSymbol(session.symbol)` and `ctx.setTimeframe(session.timeframe)` when they differ, wait for the chart's `load:end` for that symbol and timeframe (resolve at once when already shown; give up after 15 s with the same toast), then `await replay.start({ from: session.cursorTime })`. A rejected start → toast `cannotResume` ("Could not resume the replay at {date}").
  - Session recording: while a method is active and the replay is active, `replay:step`, `replay:end` and every placed order call `book.recordSession(activeId, { symbol: chart.market.symbol, timeframe: chart.market.timeframe, cursorTime: replay.state.cursorTime })` (skip when `cursorTime` is null).
  - New texts: `cannotOpen` {symbol} cannot be opened right now → {symbol} tidak bisa dibuka saat ini; `cannotResume` Could not resume the replay at {date} → Replay tidak bisa dilanjutkan di {date}.

- [ ] **Step 1: Write the failing tests** with a fake replay (`state`, `start`, `stop`, `on`) and the fake chart:
  - `continue on a method with a session switches symbol and timeframe, then starts the replay at its bar` — session `{ symbol: 'binance:ETHUSDT', timeframe: '240', cursorTime: T }` → `setSymbol('binance:ETHUSDT')`, `setTimeframe('240')`, then (after the fake chart emits `load:end`) `start({ from: T })`; active method set; Order tab shown.
  - `continue on a method without a session only makes it active`.
  - `continue stops a running replay first`.
  - `a symbol that no source serves today: the method still becomes active, a toast explains, no replay starts`.
  - `replay steps record the active method's session; with no active method nothing is recorded`.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** (after approval): "Continue a method's backtest at its last symbol, timeframe and bar".

---

### Task 7: Stats per method

**Files:**
- Modify: `src/widget/trading-sim/sim-stats-view.ts`, `src/widget/trading-sim/sim-panel.ts` (`renderStats`)
- Test: `test/trading-sim-stats-view.test.ts`

**Interfaces:**
- Consumes: `tradesOfMethod`, `MethodBook` (Task 1).
- Produces:
  - `SimStatsView.render(trades, symbol, methods: { book: MethodBook; filter: string | null | 'all' })` — a **Method** select beside "Statistics for": `All methods`, each method, `No method`. The method filter applies first, then the symbol scope.
  - The panel passes `filter = book.activeId ?? 'all'` until the user picks one in the Stats tab; the user's pick then sticks for the session.
  - New texts: `methodFilter` Method → Metode; `allMethods` All methods → Semua metode.

- [ ] **Step 1: Write the failing tests:**
  - `the method filter narrows the statistics` — trades of methods A and B, filter A → total equals A's count.
  - `"No method" counts trades with no method or a deleted one`.
  - `the symbol scope still applies inside a method`.
  - `the filter follows the active method until the user picks one`.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement**; run `npm run i18n:extract`; add Indonesian strings.
- [ ] **Step 4: Run** the file — Expected: PASS.
- [ ] **Step 5: Commit** (after approval): "Filter the simulator's statistics by method".

---

### Task 8: Release notes, docs and real-browser proof

**Files:**
- Modify: `CHANGELOG.md` (`## [Unreleased]` → `### Added`), `docs/user/trading-tools.md` (the simulator section)

- [ ] **Step 1:** CHANGELOG entry "**Backtest by method.**" — what a method is, the cards with win rate, Continue, "No method" for earlier trades, methods in backups. Docs: a short "Methods" subsection in the simulator part of `trading-tools.md`.
- [ ] **Step 2: Full gate** — `npm run typecheck && npm run lint && npm run test && npm run build && npm run build:app`. Expected: all pass.
- [ ] **Step 3: Browser proof** (`npm run dev:app`, Chrome): create "S&R" and "Breakout"; start a replay on BTC 1h, place and close two trades under S&R; switch to Breakout, change to ETH 4h, place one trade; open Methods → each card shows its own count and win rate; press Continue on S&R → the chart returns to BTC 1h and the replay resumes at its last bar; reload → methods, active method and sessions survive; delete Breakout → its trade shows on No method. Probe computed state (card texts, `chart.market`, replay cursor), not element presence.
- [ ] **Step 4: Commit** (after approval): "Document backtesting by method".

---

## Self-review notes

- Decision 1 → Tasks 1, 5, 7. Decision 2 → Task 6. Decision 3 → Task 1 (`methodSummary` reuses `computeStats`) and Task 5. Decision 4 → Tasks 1 (`tradesOfMethod`), 5 (No method card, delete flow).
- Review Focus 1 → Task 5 delete test and Task 2 `unassignMethod`; 2 → Task 6 unresolvable-symbol test; 3 → Task 1 `tradesOfMethod` test and Task 5 No method test; 4 → Task 2 pending-order test; 5 → Task 1 name tests and Task 5 duplicate test.
- Out of scope: translating the rest of the simulator into Indonesian (it reads in English today); syncing two open copies of the app.
