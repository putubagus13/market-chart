# Backtest share card Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Share button in the simulator's Stats tab opens a dialog (name, PNG/JPG/SVG, live preview) that downloads a 1080 × 1350 px result card matching the user's three references.

**Architecture:** Pure model builder (stats → strings and numbers) → pure SVG writer (the one source of the card) → browser glue that draws the SVG onto a canvas for PNG/JPG. Brand (logo, address, QR, fonts) is supplied by `app/` through a new optional `shareCard` workspace option, delivered to the Stats tab on the workspace context; without it the card is neutral.

**Tech Stack:** TypeScript, the `@luxalgo/vela-ui` kit (dialog, button, input, toggle-group), vitest + jsdom. No new runtime dependency.

**Spec:** `docs/superpowers/specs/2026-12-12-backtest-share-card-design.md` (approved 2026-12-12). Read it first; this plan adds names and signatures, not new decisions.

## Global Constraints

- Card: SVG `viewBox="0 0 1080 1350"` (4:5), the card inset in a dark margin (no transparent corner). Default format PNG; JPG quality `0.92`.
- No new runtime dependency: `package.json` `dependencies` stays `{ "@luxalgo/vela-ui": … }`. Scratch tools live only in `.scratchpad/`.
- `src/` holds no brand name, logo, address, QR, or font file. All of those live in `app/`.
- All user text through `msg('widget.sim.share.<key>', 'English')` (the `widget.sim.` prefix makes `test/trading-sim-locale.test.ts` demand an `id.json` entry). Run `npm run i18n:extract` after adding messages.
- Name: optional, trimmed, a leading `@` removed, cut to 24 characters; shown with a leading `@` only when it has no space; avatar shows at most 2 initials.
- Tone follows average result per trade **in R**: above `+0.05` profit, below `−0.05` loss, otherwise breakeven (`BREAKEVEN_R = 0.05`).
- Curve thinned to at most 200 points. File name `backtest-result-YYYY-MM-DD.<png|jpg|svg>`.
- Money that includes trades without a size keeps its `≈` mark.
- The dialog uses `createDialog` with `host: ctx.host`. The UI kit never imports the engine. CSS from `t.*` tokens; the card's own palette is fixed constants (it is an image, not themed chrome).
- Repo text is English; never name other charting products.
- Gate for every task that touches code: `npm run typecheck`, `npm run lint`, `npm test`; final: also `npm run build`, `npm run build:app`, `npm run i18n:check`.
- **No commits.** `AGENTS.md` says present, then wait for the user's approval. Each task ends with a verification step; the single commit comes in Task 10 after approval, with targeted `git add`.

## Review Focus

Inputs and failure modes the spec implies that no task's happy path covers (each has a test in the owning task):

1. A name or symbol with markup, `&`, quotes, emoji, or right-to-left text: the SVG stays well-formed and the text is escaped (Tasks 2, 6).
2. A very long symbol or method name: the chip is cut, not overflowing (Task 6).
3. A history of thousands of trades: at most 200 curve points, and the SVG stays small (Tasks 3, 6).
4. A flat curve (all trades breakeven) or a single trade: no `NaN` or `Infinity` in any path (Task 6).
5. A brand loader that rejects, or a brand missing optional fields: the card still renders with no `undefined` text; an image that fails to load saves nothing and shows an error toast (Tasks 4, 7, 8).

## File Structure

New, in `src/widget/trading-sim/` (flat, `share-` prefix, like the `sim-` and `trade-` files):

- `stats-text.ts`: the Stats tab's unit text and estimate marks, extracted so the card cannot differ.
- `share-name.ts`: name rules and the remembered name.
- `share-text.ts`: the card's `msg()` descriptors.
- `share-model.ts`: stats → `ShareModel`.
- `share-brand.ts`: brand types, `resolveShareBrand`, `shareCardOf`.
- `share-svg.ts`: `ShareModel` → SVG string.
- `share-raster.ts`: SVG → PNG/JPG blob, file name.
- `share-dialog.ts`: the dialog.

Modified: `sim-stats-view.ts`, `sim-panel.ts`, `download.ts`, `history-filter.ts` (export `tickerOf`), `src/workspace/context.ts`, `src/workspace/VelaWorkspace.ts`, `src/workspace/index.ts`, `src/locales/id.json` (+ generated `en.json`, `catalog.d.ts`), `app/config.ts`, `docs/user/trading-tools.md`, `docs/user/workspace.md`, `CHANGELOG.md`.

New in `app/`: `share-brand.ts`, `brand/mark.ts`, `brand/qr.ts`, `brand/fonts.ts`.

Order: 1 → (2, 3, 4, 5) → 6 → 7 → 8 → 9 → 10. Task 3 needs 1; Task 6 needs 3, 4, 5; Task 8 needs 1, 2, 3, 4, 6, 7.

---

### Task 1: Extract the Stats tab's unit text

Refactor first, gated on its own (`AGENTS.md`): the card must format figures exactly as the tab does.

**Files:**
- Create: `src/widget/trading-sim/stats-text.ts`
- Modify: `src/widget/trading-sim/sim-stats-view.ts` (the private `percentText`, `valueText`, `approx`, `estimates` and the `Estimates` interface move out; the view calls the new functions)
- Test: `test/trading-sim-stats-text.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface Estimates { any: boolean; win: boolean; loss: boolean }
  export function percentText(ctx: Pick<WidgetContext, 'i18n'>, value: number): string;
  export function valueText(ctx: Pick<WidgetContext, 'i18n'>, unit: StatsUnit, value: number): string;
  export function approx(text: string, estimated: boolean): string;
  export function estimatesOf(source: Pick<StatsSource, 'trades' | 'netOf'>): Estimates;
  ```

- [ ] **Step 1: Baseline.** Run `npm run typecheck && npx vitest run test/trading-sim-stats-view.test.ts`. Expected: pass. If not, stop and report.
- [ ] **Step 2: Write the failing test.** With `createTranslator({ locale: 'en' })`: `valueText(ctx,'r',2.5) === '+2.50R'`; `valueText(ctx,'usd',-1234.5) === '−$1,234.50'`; `valueText(ctx,'usd',12.5) === '+$12.50'`; `valueText(ctx,'percent',-3) === '−3.00%'`; `valueText(ctx,'r',0) === '0.00R'`; `approx('+$5.00', true) === '≈+$5.00'` and unchanged when false. `estimatesOf`: a source whose `netOf` returns `estimated: true` only for a losing trade gives `{ any: true, win: false, loss: true }` (use `resultR` to classify, as the view does today).
- [ ] **Step 3: Run it.** `npx vitest run test/trading-sim-stats-text.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 4: Implement** by moving the bodies from `sim-stats-view.ts` unchanged (`valueText` takes the unit instead of reading `this.shown`). Replace the view's private methods with calls (`valueText(this.ctx, this.shown, v)`).
- [ ] **Step 5: Verify.** `npx vitest run test/trading-sim-stats-text.test.ts test/trading-sim-stats-view.test.ts` passes with the view test file **unmodified**, then `npm run typecheck && npm run lint`.

---

### Task 2: Name rules and the remembered name

**Files:**
- Create: `src/widget/trading-sim/share-name.ts`
- Modify: `src/widget/trading-sim/sim-panel.ts` (register persistence inside `installTradingSimulator`)
- Test: `test/trading-sim-share-name.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const MAX_NAME = 24;
  export const SHARE_KEY = 'vela.tradingSim.share';
  export interface ShareName { display: string; initials: string }
  export function normalizeShareName(raw: string): ShareName | null;
  export function shareNameOf(ctx: Pick<WidgetContext, 'host' | 'stateChanged'>): { get(): string; set(name: string): void };
  export function serializeShareName(ctx: Pick<WidgetContext, 'host'>): { name: string } | undefined;
  export function restoreShareName(payload: unknown, ctx: Pick<WidgetContext, 'host'>): void;
  ```
  The store is a `WeakMap` keyed by `ctx.host`, like `extrasOf`. `set` calls `ctx.stateChanged()`.

- [ ] **Step 1: Write the failing test.**
  - `normalizeShareName('putubagus')` → `{ display: '@putubagus', initials: 'PU' }`; `'@putubagus'` gives the same (no `@@`); `'Putu Bagus'` → `{ display: 'Putu Bagus', initials: 'PB' }`; `'  '`, `''`, `'@'` → `null`.
  - A 40-letter name is cut to 24 characters before the `@` is added; `'😀abc'` has `😀` as the first initial (count by code points, not UTF-16 units); a right-to-left name (`'مرحبا'`) normalizes without throwing.
  - `shareNameOf(ctx).set('putu')` → `get()` is `'putu'`, `stateChanged` called once; `serializeShareName` returns `{ name: 'putu' }`, and `undefined` when empty.
  - `restoreShareName` ignores `null`, a number, `{ name: 5 }`; accepts `{ name: 'x' }` and truncates an over-long value to 24.
- [ ] **Step 2: Run, expect FAIL.** `npx vitest run test/trading-sim-share-name.test.ts`.
- [ ] **Step 3: Implement** `share-name.ts`. Initials: first code point of each of the first two words, or the first two code points of a single word, uppercased.
- [ ] **Step 4: Register** in `installTradingSimulator()`: `registerStatePersistence({ key: SHARE_KEY, scope: 'global', serialize: (ctx) => serializeShareName(ctx), restore: (p, ctx) => restoreShareName(p, ctx) })`. Add one assertion to the test file that the key is registered (`statePersistenceHandlers('global')` contains `SHARE_KEY` after `installTradingSimulator()`).
- [ ] **Step 5: Verify.** The new test passes; `npx vitest run test/trading-sim-storage.test.ts` still passes (the simulator's own record is untouched); typecheck and lint.

---

### Task 3: The card model and its text

**Files:**
- Create: `src/widget/trading-sim/share-text.ts`, `src/widget/trading-sim/share-model.ts`
- Modify: `src/locales/id.json` (then `npm run i18n:extract`)
- Test: `test/trading-sim-share-model.test.ts`

**Interfaces:**
- Consumes: `valueText`, `approx`, `Estimates` (Task 1); `ShareName` (Task 2); `MoneyStats`, `StatsUnit` from `money-stats.ts`; `StatsModel` from `sim-stats-model.ts`; `fmtMoney` from `sim-text.ts`. It does not import Task 4's types: the brand parameter below is structural.
- Produces:
  ```ts
  export type ShareTone = 'profit' | 'breakeven' | 'loss';
  export const BREAKEVEN_R = 0.05;
  export const MAX_CURVE_POINTS = 200;
  export function toneOf(avgR: number): ShareTone;
  export function thinCurve(points: LinePoint[], max?: number): LinePoint[]; // keeps first and last, x ascending
  export function tradeRange(trades: readonly SimTrade[]): { from: number; to: number } | null; // min openTime .. max closeTime, ms

  export interface ShareInput {
      money: MoneyStats;      // computed for `unit`
      model: StatsModel;      // R figures: avgR, streaks
      unit: StatsUnit;        // the unit on screen (never 'percent' without an account)
      estimates: Estimates;
      chips: string[];        // already-translated scope chip, then the method chip when the tab has methods
      range: { from: number; to: number } | null;
  }
  export interface ShareFigure { id: 'ratio' | 'drawdown' | 'winStreak' | 'lossStreak'; label: string; value: string; sub: string | null; tone: 'profit' | 'loss' | null }
  export interface ShareModel {
      tone: ShareTone;
      title: string; badge: string; heroLabel: string; hero: string; summary: string;
      balance: string | null;
      chips: string[];
      curve: LinePoint[]; baseline: number;
      win: { rate: string; wins: number; losses: number; breakeven: number; legend: [string, string, string] };
      figures: ShareFigure[];            // always four, in this order: ratio, drawdown, winStreak, lossStreak
      footer: { name: string | null; initials: string | null; range: string | null; promo: string | null; url: string | null };
  }
  export function buildShareModel(ctx: Pick<WidgetContext, 'i18n'>, input: ShareInput, name: ShareName | null, brand: { url?: string } | null): ShareModel;
  ```
  `share-text.ts` exports `SHARE_TEXT`, a record of `msg()` descriptors with ids `widget.sim.share.*` for: title (`Backtest result`), netLabel, badgeProfit (`PROFIT`), badgeBreakeven (`BREAKEVEN`), badgeLoss (`LESSON`), summary (`{count, plural, one {# trade} other {# trades}} · average {avg} per trade`), balance (`Balance {start} → {current}`), ratioLabel (`Win : loss`), drawdownLabel, winStreakLabel, lossStreakLabel, winRate, wins/losses/breakeven legend words, promo (`Free backtesting at`), plus the dialog's words (title, name label and placeholder, format label, preview alt, download, cancel, failure toast) used in Task 8.

- [ ] **Step 1: Write the failing tests** with fixtures that pin the three references (build `MoneyStats` and `StatsModel` as plain objects):
  - Profit (unit `'r'`): net 11.44, count 55, wins 24, losses 28, breakeven 3, winRate 24/55, avgWin 1.55, avgLoss −0.92, drawdown 8.64, losingStreak 5, winningStreak 4, avgR 0.208. Expect tone `profit`, badge `PROFIT`, hero `+11.44R`, summary `55 trades · average +0.21R per trade`, `win.rate` `43.6%`, figures: ratio value `1.7×` sub `+1.55R / −0.92R`; drawdown `−8.64R`; winStreak `4`; lossStreak `5`; `balance` null.
  - Breakeven: net 0.62, 48 trades, avgR 0.0129 → `breakeven`, hero `+0.62R`. Loss: net −11.70, 45 trades, avgR −0.26 → `loss`, badge `LESSON`, hero `−11.70R`, `win.rate` `31.1%`.
  - `toneOf(0.05) === 'breakeven'`, `toneOf(0.0501) === 'profit'`, `toneOf(-0.05) === 'breakeven'`, `toneOf(-0.0501) === 'loss'`.
  - Unit `'usd'` with `start: 10000, current: 11240.5`: `balance` is `Balance $10,000.00 → $11,240.50`; unit `'r'`: `balance` is null. `estimates.any` true: `hero` starts with `≈`.
  - No losing trade (`avgLoss: null`): ratio value `—`, sub null.
  - `thinCurve` on 2,000 points returns at most 200, first and last kept, x strictly increasing; on 3 points returns them unchanged. `tradeRange` returns `{ from: min(openTime), to: max(closeTime) }` and `null` for no trades.
  - Indonesian (`registerLocale(indonesian)`, locale `'id'`): hero `+11,44R`, breakeven badge `IMPAS`, ratio label `Untung : Rugi`.
  - `name: null` → `footer.name` and `initials` null; `brand: null` → `footer.url` and `promo` null.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** `hero` is `approx(valueText(ctx, unit, money.net), estimates.any && unit !== 'r')` (R is exact; same rule as the tab's `result`). The ratio is `avgWin / −avgLoss` with one decimal and a `×`. Drawdown shows as `valueText(ctx, unit, −money.drawdown)`. `range` text: `Intl.DateTimeFormat(ctx.i18n.locale, { month: 'short', year: 'numeric', timeZone: 'UTC' })` for both ends, joined with ` – `, a single month when equal.
- [ ] **Step 4: Add Indonesian strings** to `src/locales/id.json` in alphabetical position, using the references' words: `Hasil bersih`, `PROFIT`, `IMPAS`, `LESSON`, `Untung : Rugi`, `Drawdown maks`, `Streak menang`, `Streak kalah`, `menang`, `kalah`, `impas`, `Backtest gratis di`, and natural Indonesian for the dialog words. Run `npm run i18n:extract`.
- [ ] **Step 5: Verify.** New test and `npx vitest run test/trading-sim-locale.test.ts` pass; `npm run i18n:check`, typecheck, lint.

---

### Task 4: Brand types and delivery to the Stats tab

**Files:**
- Create: `src/widget/trading-sim/share-brand.ts`
- Modify: `src/workspace/context.ts` (`ContextHost.shareCard`, `WorkspaceWidgetContext.shareCard?`, `buildContext`), `src/workspace/VelaWorkspace.ts` (`VelaWorkspaceOptions.shareCard?`, pass `shareCard: this.opts.shareCard` in `context()`), `src/workspace/index.ts` (export the types)
- Test: `test/trading-sim-share-brand.test.ts`, `test/workspace-share-card.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface ShareFont { family: string; woff2: string; weight?: string } // woff2: base64; weight like '300 700'
  export interface ShareBrand {
      name: string; endorsement?: string; mark?: string; watermark?: string; url?: string;
      qr?: { size: number; path: string };          // path in module units
      fonts?: { sans?: ShareFont; mono?: ShareFont };
  }
  export type ShareCardOption = ShareBrand | (() => ShareBrand | Promise<ShareBrand>);
  export function resolveShareBrand(option: ShareCardOption | undefined): Promise<ShareBrand | null>; // never rejects
  export function shareCardOf(ctx: WidgetContext): ShareCardOption | undefined; // reads (ctx as { shareCard? }).shareCard, like replayOf
  ```
  `mark` and `watermark` are complete `<svg …>…</svg>` strings.

- [ ] **Step 1: Write the failing tests.** `resolveShareBrand`: an object resolves to itself; a sync function and an async function resolve to their value; a rejecting loader, a loader returning `{}`, a value whose `name` is not a string, and `undefined` all resolve to `null`. `shareCardOf({ shareCard: brand } as WidgetContext)` returns it; absent → `undefined`. Workspace test (copy the construction harness from `test/workspace-screenshot.test.ts`): a `VelaWorkspace` created with `shareCard: brand` has `ws.context().shareCard === brand`; without the option it is `undefined`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** `buildContext` exposes `shareCard` as a getter over `host.shareCard()`. Export `ShareBrand`, `ShareFont`, `ShareCardOption` types from `src/workspace/index.ts` and document `shareCard` in the option's JSDoc (what it is, that it is optional, that without it the card carries no brand).
- [ ] **Step 4: Verify.** New tests pass; `npm run typecheck && npm run lint && npx vitest run test/workspace-*.test.ts`.

---

### Task 5: ChartLab brand assets in `app/`

**Files:**
- Create: `app/brand/mark.ts`, `app/brand/qr.ts`, `app/brand/fonts.ts`, `app/share-brand.ts`
- Modify: `app/config.ts` (`shareCard: loadShareBrand` in `buildWorkspaceOptions`)
- Test: `test/app-share-brand.test.ts`; extend `test/app-config.test.ts`

**Interfaces:**
- Consumes: `ShareBrand` (Task 4).
- Produces: `export async function loadShareBrand(): Promise<ShareBrand>` in `app/share-brand.ts`, returning `name: 'ChartLab'`, `endorsement: 'a product of disatu'`, `url: 'chartlab.disatu.xyz'`, plus `mark`, `watermark`, `qr`, `fonts`. The three `brand/` modules are loaded with dynamic `import()` so they ship as separate chunks, fetched only when the dialog first opens.

- [ ] **Step 1: Mark and watermark.** Copy the text of `/Users/ekanovanl/Documents/Private_Project/disatu/chartlab-brand-kit/app-icon/chartlab-appicon-green.svg` (mark) and `…/logo/symbol/chartlab-symbol-reverse-transparent.svg` (watermark) into `app/brand/mark.ts` as `export const MARK_SVG` and `export const WATERMARK_SVG` (read-only access to the kit; do not modify it).
- [ ] **Step 2: QR, made outside the repo.** In `.scratchpad/qr/` (new, empty), generate a QR for `https://chartlab.disatu.xyz`, error correction M, with any QR tool run from that folder (never added to `package.json`). Convert its module matrix to a path of `M x y h1 v1 h-1 z` squares in module units. Prove it scans: render it large to a PNG and decode it with a scratch decoder; the decoded text must equal the encoded text. Write `app/brand/qr.ts` as `export const QR = { size, path }` with a comment giving the encoded text, the level, and "regenerate if the address changes".
- [ ] **Step 3: Fonts.** Starting guess from the references: a geometric grotesque for labels and big figures (try Space Grotesk, variable) and a monospace for the small figures (try JetBrains Mono, variable). Download the files from `github.com/google/fonts` into a new empty `.scratchpad/fonts/`, check each `OFL.txt` for a Reserved Font Name (rename the family in the subset if one is declared), subset to Basic Latin plus `× · → − – ≈ @ % $ , . : /` as `woff2`, base64 them into `app/brand/fonts.ts` (`export const SANS`, `export const MONO` as `ShareFont`, with weight ranges). Put the font names, licence, source URL and subset in a header comment. Total added size must stay under 150 KB base64; if it does not, drop to static weights 500 and 700 only.
- [ ] **Step 4: Write the failing test** (`test/app-share-brand.test.ts`): `loadShareBrand()` resolves with the fixed `name`, `endorsement`, `url`; `mark` and `watermark` parse as SVG with `DOMParser`; `qr.size` between 21 and 57, and `qr.path` only contains `M h v z`, numbers, spaces and `-`; the 7 × 7 finder ring is dark at the top-left (probe the path for the square at 0,0 and the lit centre at 3,3 by rasterizing the path into a boolean grid in the test); `fonts.sans.family` and `fonts.mono.family` are non-empty and `woff2` decodes as base64 starting with the woff2 signature `wOF2`. Extend `app-config.test.ts`: `buildWorkspaceOptions(embedded).shareCard` is a function.
- [ ] **Step 5: Implement** `app/share-brand.ts` and the `config.ts` line; run tests, expect PASS.
- [ ] **Step 6: Verify bundle split.** `npm run build:app`; list the emitted chunks and confirm the fonts and QR sit in their own chunk, not in the entry chunk. Compare the entry chunk's size with a `npm run build:app` run made before Step 1 of this task (do that run first and note the size); the entry chunk must not grow by the size of the fonts.

---

### Task 6: The SVG writer

**Files:**
- Create: `src/widget/trading-sim/share-svg.ts`
- Test: `test/trading-sim-share-svg.test.ts`
- Scratch (not committed): `.scratchpad/share-preview.html`, `.scratchpad/share-refs/` (copies of the three references from `/private/tmp/claude-501/-Users-ekanovanl-Documents-Private-Project-disatu/5f124e10-d041-463a-9751-cbbd300e79a0/images/{1,2,3}.png`, profit, breakeven, loss in that order)

**Interfaces:**
- Consumes: `ShareModel`, `ShareTone` (Task 3); `ShareBrand` (Task 4).
- Produces:
  ```ts
  export const CARD_WIDTH = 1080;
  export const CARD_HEIGHT = 1350;
  export const TONES: Record<ShareTone, { accent: string; glow: string; curve: string; badgeBg: string }>; // sampled from the references
  export function renderShareSvg(model: ShareModel, brand: ShareBrand | null): string;
  ```

- [ ] **Step 1: Write the failing tests** (jsdom `DOMParser`, `image/svg+xml`): the output parses with no `parsererror`; the root has `viewBox="0 0 1080 1350"`, `width="1080"`, `height="1350"`; it contains the model's hero, badge, chips, each figure's label and value, and the footer name. Review Focus cases: a name of `<img onerror=x>&"'` and a chip of `AT&T <x>` appear escaped and the document still parses; a 200-character chip is cut with `…`; a flat curve (all `y` equal) and a one-point curve produce no `NaN` or `Infinity`; a 2,000-trade model produces under 120 KB of SVG (no fonts). With `brand: null`: no `<image`, no `@font-face`, no qr path, and no `undefined`. With a brand whose `mark` contains `<script>` or an `onload=` attribute: that markup is dropped, the card renders. With fonts: `@font-face` with the family and `data:font/woff2;base64,`. The three tones yield different hero colors (`TONES[tone].accent` appears in the hero).
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement `renderShareSvg`.** Layout from the references, top to bottom: header (mark, name, endorsement line, "Backtest result" outlined pill on the right), chips, label + badge, hero, summary line (and the balance line when `model.balance`), the curve area (smooth path, blurred glow copy, dashed baseline, three marker dots with hairlines, scaled so a flat curve centers on the baseline), the win-rate panel (rate, three-color bar split by counts, legend), four figure tiles, a dashed rule, the footer (avatar circle with initials, name, range; promo, address, white QR tile at the right), the large watermark symbol clipped at the top right, a tone-colored radial glow at the bottom, the whole card in a rounded rect on the dark margin. Fonts: `brand.fonts` embedded as `@font-face`; the font stack falls back to `system-ui` / `ui-monospace`. Sanitize `mark` and `watermark` (must be one `<svg>` root; drop any `<script`, `<foreignObject`, or `on…=` content) before nesting them.
- [ ] **Step 4: Run the tests, expect PASS.**
- [ ] **Step 5: Look at it.** Write `.scratchpad/share-preview.html` that renders the three reference fixtures from Task 3 (profit, breakeven, loss) through `renderShareSvg` with the real app brand, side by side with the reference PNGs. Sample the tone colors from the references (a scratch page that draws each PNG to a canvas and prints pixels, run in headless Chrome) and set `TONES`. Iterate on spacing, sizes, and fonts until each area matches its reference; if a font guess is clearly wrong, swap the font in Task 5's `fonts.ts`. Report what still differs.
- [ ] **Step 6: Verify.** Tests pass; typecheck; lint.

---

### Task 7: Rasterizer and binary download

**Files:**
- Create: `src/widget/trading-sim/share-raster.ts`
- Modify: `src/widget/trading-sim/download.ts` (add `downloadBlob`)
- Test: `test/trading-sim-share-raster.test.ts`

**Interfaces:**
- Consumes: `CARD_WIDTH`, `CARD_HEIGHT` (Task 6).
- Produces:
  ```ts
  export type ShareFormat = 'png' | 'jpg' | 'svg';
  export const FORMAT_MIME: Record<ShareFormat, string>; // image/png, image/jpeg, image/svg+xml
  export const JPEG_QUALITY = 0.92;
  export interface RasterDeps {
      loadImage(url: string): Promise<CanvasImageSource>;
      createCanvas(width: number, height: number): HTMLCanvasElement;
  }
  export function cardFileName(format: ShareFormat, now: Date): string; // backtest-result-YYYY-MM-DD.<ext>, local date
  export function renderCardFile(svg: string, format: ShareFormat, deps?: RasterDeps): Promise<Blob>;
  // download.ts
  export function downloadBlob(doc: Document, filename: string, blob: Blob): void;
  ```
  Default `loadImage`: an `Image` fed a blob URL of the SVG, resolved after `decode()`, with the URL revoked afterwards. The seams follow `SessionOptions` in `sim-session.ts`.

- [ ] **Step 1: Write the failing tests** with fake deps: `svg` returns a `Blob` of type `image/svg+xml` whose text equals the input and touches neither seam; `png` creates a 1080 × 1350 canvas, calls `drawImage` once, then `toBlob('image/png')`; `jpg` calls `fillRect` with the page color **before** `drawImage` and `toBlob('image/jpeg', 0.92)`; `loadImage` rejecting makes `renderCardFile` reject; `toBlob` yielding `null` rejects. `cardFileName('png', new Date(2026, 11, 12)) === 'backtest-result-2026-12-12.png'`. `downloadBlob` (stub `URL.createObjectURL` and `revokeObjectURL`): clicks a hidden anchor with the right `download`, leaves no element behind, revokes the URL.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** `downloadBlob` mirrors `downloadText`.
- [ ] **Step 4: Verify.** Tests pass; typecheck; lint.

---

### Task 8: The dialog and the Share button

**Files:**
- Create: `src/widget/trading-sim/share-dialog.ts`
- Modify: `src/widget/trading-sim/sim-stats-view.ts` (button, stored `ShareInput`, open handler), `src/widget/trading-sim/history-filter.ts` (export `tickerOf`), `src/locales/id.json`
- Test: `test/trading-sim-share-dialog.test.ts`; extend `test/trading-sim-stats-view.test.ts`

**Interfaces:**
- Consumes: Tasks 2, 3, 4, 6, 7.
- Produces:
  ```ts
  export interface ShareDialogOptions {
      input: ShareInput;
      brand: ShareCardOption | undefined;
      deps?: { raster?: RasterDeps; now?: () => Date; download?: (filename: string, blob: Blob) => void };
  }
  export interface ShareDialogHandle { el: HTMLElement; close(): void }
  export function openShareDialog(ctx: WidgetContext, options: ShareDialogOptions): Promise<ShareDialogHandle>;
  ```
  The promise resolves once the brand has resolved and the dialog is shown. The dialog has a name input (`data-field="name"`, prefilled from `shareNameOf(ctx)`), a format toggle group (`data-format="png|jpg|svg"`, PNG selected), a preview `<img>` (blob URL of the current SVG, revoked on change and on close), Cancel, and Download. Typing rebuilds the model and the preview.

- [ ] **Step 1: Write the failing dialog tests** (fake `raster`, `download`, `now`; capture the SVG by spying `URL.createObjectURL` and reading the `Blob` text): opens inside `ctx.host`, not `document.body`; the name field is prefilled with the remembered name; typing `putubagus` makes the preview SVG contain `@putubagus`; Download with PNG calls `download` with `backtest-result-2026-12-12.png` and a `image/png` blob, stores the name (`shareNameOf(ctx).get()`), and closes; choosing SVG calls no raster; a rejecting raster keeps the dialog open, calls `ctx.toast` with kind `'error'`, and never calls `download`; closing revokes the preview URL; with a rejecting brand loader the dialog still opens with a neutral card.
- [ ] **Step 2: Write the failing view tests** (in the existing file, using its `setup`): with no trades the Share control is hidden; with trades it is shown; clicking it opens the dialog. **Parity proof (anti-goal):** for each unit `usd`, `r`, `percent` (the last with an account), the hero text of the tab (`.vela-sim-hero`) is contained in the preview SVG's text; the win rate text and the max-drawdown text likewise.
- [ ] **Step 3: Run, expect FAIL.**
- [ ] **Step 4: Implement the dialog.** Compose from the kit (`createDialog`, `createInput`, `createToggleGroup`, `createButton`) with `host: ctx.host`; styles via `injectChromeStyles` with its own `STYLE_ID` and `t.*` tokens; any root that sets `display` does so under `:where(:not([hidden]))`.
- [ ] **Step 5: Implement the view change.** In `build()` create a Share button (a kit icon if one fits, else text only) inside a wrapper that is hidden when the tab is empty; destroy it in `teardown()`. In `paint()`, when not empty, store `this.shareInput` from the values already computed: `money` for the shown unit, `buildStatsModel(computeStats(source.trades, …))`, `estimatesOf(source)`, `chips` (scope chip: the existing "All symbols" text, or `tickerOf(this.symbol)`; method chip only when `this.book?.methods.length`: the existing "All methods" / "No method" texts or the method's name), `tradeRange(source.trades)`. The click handler calls `openShareDialog(this.ctx, { input, brand: shareCardOf(this.ctx) })`.
- [ ] **Step 6: Run both test files, expect PASS;** run `npx vitest run test/trading-sim-*.test.ts`.
- [ ] **Step 7: Verify.** `npm run i18n:extract`, `npm run i18n:check`, typecheck, lint.

---

### Task 9: Prove it in a real browser

**Files:** scratch only: `.scratchpad/seed-sim.mjs`, `.scratchpad/probe-share.*`.

- [ ] **Step 1: Confirm a real browser can be driven** (the harness's browser tool, or headless Chrome with `puppeteer-core` installed inside `.scratchpad/` only). If none works, say so: the verification below is then weaker and the result must be reported that way.
- [ ] **Step 2: Seed three histories** into the app's saved document (`localStorage` key `chartlab`, entry `vela.tradingSim`, record shape from `src/widget/trading-sim/sim-storage.ts` and the fixtures in `test/trading-sim-storage.test.ts`): a profit one (about 55 trades, 24 wins, 28 losses, 3 breakeven), a breakeven one, a loss one, each with a method and an account balance. Start `npm run dev:app`.
- [ ] **Step 3: For each history, open Stats → Share.** Assert real computed state: the dialog is visible inside the themed host (non-transparent background, non-empty bounding rect); the preview has a non-zero size; typing a name updates the preview; each unit (`$`, `R`, `%`) changes the card as the tab does.
- [ ] **Step 4: Download each format** (patch `HTMLAnchorElement.prototype.click` in the page to capture the blob). Check the files themselves: PNG is 1080 × 1350 (read the IHDR); JPG starts `FF D8`; SVG parses and has the viewBox. View the PNGs and compare with the references; the embedded fonts are in use (no serif fallback); the QR in the exported PNG decodes to `https://chartlab.disatu.xyz` with the scratch decoder.
- [ ] **Step 5: Fix what differs** in the owning task's file, re-run that task's tests, repeat Step 3–4 on the affected history.
- [ ] **Step 6: Record what was and was not verified.** Safari is not testable here: report it as unverified. State the browser used.

---

### Task 10: Documentation, changelog, final gate, present

**Files:**
- Modify: `docs/user/trading-tools.md`, `docs/user/workspace.md`, `CHANGELOG.md`

- [ ] **Step 1: User guide.** In `docs/user/trading-tools.md`, after the Statistics section, add `### Share a result`: where the button is, the name field (remembered, optional), the three formats, that the card follows the tab's filters and unit and shows the balance for $ and %, the three outcome tones and the ±0.05R rule, and that an SVG opened in a design tool may use fallback fonts.
- [ ] **Step 2: Option docs.** In `docs/user/workspace.md`, document `shareCard` (the `ShareBrand` fields, the loader form, that omitting it gives a card with no brand). Search `skills/` and `llms.txt` for workspace option lists (`grep -rn "timeframeFavorites\|VelaWorkspaceOptions" skills llms.txt`) and update any that enumerate options; run `npm test` (it runs `scripts/check-skills.mjs`).
- [ ] **Step 3: Changelog.** Under `## [Unreleased]` → `### Added`, add one entry in the house format: `- **Share a backtest result as an image.** …` Full sentences, for the person using the product: the Stats tab's Share button, the name, PNG/JPG/SVG at 1080 × 1350 for Instagram and X, the three outcome looks, and that a host can pass `shareCard` to brand it. No module paths or internal names.
- [ ] **Step 4: Full gate.** `npm run typecheck && npm run lint && npm test && npm run build && npm run build:app && npm run i18n:check`. Expected: all pass. Paste any failure verbatim.
- [ ] **Step 5: Present, do not commit.** Report: what shipped; the gate output; what Task 9 proved and the browser used; what is unverified (Safari); where the references and the result still differ; the font guesses. Ask for approval.
- [ ] **Step 6: After approval only,** commit with targeted adds: `git add src/widget/trading-sim/{stats-text,share-name,share-text,share-model,share-brand,share-svg,share-raster,share-dialog}.ts src/widget/trading-sim/{sim-stats-view,sim-panel,download,history-filter}.ts src/workspace/{context,VelaWorkspace,index}.ts src/locales app test docs/user CHANGELOG.md docs/superpowers`, check `git status` shows nothing unintended (never `.scratchpad/`), and end the message with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
