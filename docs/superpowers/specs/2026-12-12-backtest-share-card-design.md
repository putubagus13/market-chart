# Backtest share card

Date: 2026-12-12. Status: approved on 2026-12-12, including the five items under "Check first".

Items marked **(proposal)** are the author's calls, not something the user asked for. Check
them first.

## Intent

A user who finishes a backtest in the trade simulator wants to post the result. The simulator
gains a **Share** button in its Stats tab. It opens a dialog where the user types a name,
picks PNG, JPG, or SVG, sees a preview, and downloads a **1080 × 1350 px (4:5)** result card.
The card is made for Instagram and X.

The card carries the ChartLab brand, a QR code, and the app's address, so every posted image
leads back to the app.

The visual design comes from three references the user made, one per outcome: profit,
breakeven, and loss. The brand assets come from the user's `chartlab-brand-kit`.

## Goals

1. A **Share** button in the Stats tab, shown only when the current filters have closed trades.
2. A dialog with a name field, a format choice (PNG, JPG, SVG), a live preview, and Download.
3. A card that matches the references: header, scope and method chips, net result with a
   badge, equity curve, win rate bar, four figures, and a footer with the name, the date
   range, and the QR code.
4. A card that shows exactly what the Stats tab shows under the same filters and unit. When the
   unit is $ or % and the trades are one account's, it also shows the balance.
5. One source of truth: the card is built as SVG, and PNG and JPG are drawn from that SVG.
6. No new runtime dependency.
7. All text through `msg()`, with Indonesian strings in `src/locales/id.json`; numbers and dates
   formatted by the shell's translator.

## Non-goals

- Posting to a social network, the Web Share API, or copying the image to the clipboard.
- Rendering on a server.
- Other shapes (1:1, 9:16) or other themes than the three outcome tones.
- Editing the card (colors, which figures show).
- Sharing one trade. The trade journal and its screenshots stay as they are.
- Phones. The simulator is not offered under 600 px.
- A mirrored layout for right-to-left languages **(proposal)**. Text still renders; the layout
  stays left to right.

## Anti-goals

The work fails, even if it runs, when any of these happens:

- A figure on the card differs from the same figure in the Stats tab.
- Money that includes trades without a size loses its `≈` mark on the card.
- A download is empty, blank, or in the wrong font without the user being told. A failed render
  shows an error toast and saves nothing.
- A typed name breaks the SVG (it must be escaped) or leaves the browser. The name never goes
  to a server.
- The card shows anything that identifies a single trade. It shows aggregates only.
- `src/` gains a brand name, a logo, an address, or a font file.

## Constraints

- `AGENTS.md`: the four-way gate (`typecheck`, `lint`, `test`, `build`); a headless core;
  the UI kit never imports the engine; all text through `msg()`; the repo is English; no other
  charting products named; present before committing; the changelog entry goes under
  `[Unreleased]`; check `docs/` for drift.
- `src/` is brand-neutral (Apache-2.0 library). Brand, logo, address, QR, and fonts are
  supplied by `app/`.
- No runtime dependency beyond the UI kit.
- Kit components built before their trigger is in the DOM take an explicit `host`; the dialog
  uses `@luxalgo/vela-ui/dialog`.
- The card builder is pure (no DOM). Browser glue (rasterizing, downloading) sits beside the
  existing `download.ts`.
- Stats keep one source: `computeMoneyStats`, `computeStats`, and `buildStatsModel`. The card
  does not recompute them differently.

## Approaches

| Approach | Gains | Costs |
|---|---|---|
| **SVG first (chosen)** | One source; real vector SVG; the card text is testable in jsdom | Fonts must be embedded in the SVG (about 20–40 KB per subset font); SVG opened in a design tool may use fallback fonts |
| Canvas first | Page fonts work; PNG and JPG are simple | The SVG needs a second writer; two renderers drift apart |
| HTML in a `foreignObject` | Closest to the user's prototype | Fragile in Safari; CSS and fonts still need inlining; the "SVG" is an HTML wrapper, not editable vector; a robust version needs a library |

The user chose the first, and chose to have the fonts guessed from the references.

## The flow

```
Stats tab                      Dialog
┌───────────────┐   Share    ┌ Share your result ───────────────┐
│ … $ | R | %   │ ─────────▶ │ Name or username [ @putubagus  ] │
│ [Share]       │            │ Format           (PNG)(JPG)(SVG) │
└───────────────┘            │ ┌─────────────┐                  │
                             │ │  card, 4:5  │  updates as you  │
                             │ │  preview    │  type            │
                             │ └─────────────┘                  │
                             │             [Cancel]  [Download] │
                             └──────────────────────────────────┘
```

- The dialog reads the tab's filters and unit once, when it opens. A new trade closing behind
  an open dialog does not change the card.
- The name is optional. With no name the footer shows the date range and the address only.
- Download builds the file, hands it to the browser, and closes the dialog. A failure keeps the
  dialog open and shows an error toast.

## The card

Size 1080 × 1350. The card sits inside a dark margin, as in the references, so no corner is
transparent (JPG has no transparency) **(proposal)**.

| Area | Content | Source |
|---|---|---|
| Header | App icon, name, "a product of disatu", and a "Backtest result" pill | Brand; the pill is text |
| Chips | Scope ("All symbols" or the symbol), method ("All methods", its name, or "No method") | The tab's scope and method filter |
| Label and badge | "Net result" and PROFIT, BREAKEVEN, or LESSON | `MoneyStats.net` in the tab's unit; the tone rule below |
| Hero | The net result, signed, in the tone color | `MoneyStats.net` |
| Sub line | "{count} trades · average {avg} per trade" | `MoneyStats.count`, average in the unit |
| Balance line | "Balance {start} → {current}" | `MoneyStats.start` and `current`; shown only when the unit is $ or % and the trades are one account's |
| Curve | Cumulative result (balance for $), glow, dashed zero line, three markers | `MoneyStats.curve` |
| Win rate | Rate, bar, and "{n} wins · {n} losses · {n} breakeven" | `MoneyStats.winRate`, `wins`, `losses`, `breakeven` |
| Figures | Win : loss ratio (with average win / average loss), max drawdown, winning streak, losing streak | `avgWin`, `avgLoss`, `drawdown`, and the streaks from `StatsModel` |
| Footer | Avatar with initials, name, "Jan 2025 – Nov 2026", the address, QR | Name field; first open to last close of the trades; brand |

**Tone (proposal).** The tone follows the average result per trade **in R**, so it does not
change with the unit: PROFIT above +0.05R, LESSON below −0.05R, BREAKEVEN between. The
references imply this: +0.01R per trade reads as breakeven, +0.21R as profit, −0.26R as a lesson.
Tones: profit green, breakeven blue, loss coral, each with its own bottom glow and curve color.

**Edge cases.**

- One trade: the curve has two points; the card still renders.
- No losing (or no winning) trade: the win : loss ratio shows "—", as the Stats tab says
  "No losing trades yet".
- Estimated money (trades without a size): the money figures carry `≈`, as in the tab.
- A long symbol or method name is cut with an ellipsis inside its chip.
- No methods exist yet (the tab hides its method filter): the card shows no method chip
  **(proposal)**.
- A history of hundreds of trades: the curve is thinned to at most 200 points **(proposal)**.

**Name (proposal).** Trimmed, at most 24 characters. A name without spaces shows with a leading
`@` (a leading `@` the user typed is not doubled); a name with spaces shows as typed.
The avatar shows up to two initials (first letters of the first two words, or the first two
letters of a single word). The last name used is remembered in the browser and prefilled.

**File name (proposal).** `backtest-result-YYYY-MM-DD.png` (or `.jpg`, `.svg`).

## How it is built

**Pure, in `src/widget/trading-sim/`:**

- A model builder: stats and the dialog's inputs in; a plain object out (tone, formatted
  strings, curve points, date range). Numbers and dates are formatted with the shell's
  translator, so the card follows the interface language.
- An SVG writer: the model and the brand in; one SVG string out, `viewBox` 0 0 1080 1350. It
  escapes every dynamic string. It takes its colors from the tone, not from the UI theme.
- A name normalizer: raw text in; display name and initials out.

**Browser glue, beside `download.ts`:**

- A rasterizer: SVG string → `Blob` → `Image` → 1080 × 1350 canvas → PNG or JPG (quality 0.92)
  **(proposal)**. JPG fills the background first. The image and canvas are seams, as
  `SessionOptions` already does for screenshots, so tests run without a browser.
- A binary download next to `downloadText`.

**Dialog:** composed from the UI kit in the widget layer, with an explicit `host`.

**Brand, supplied by `app/` through a new public workspace option (proposal; see "Check
first").** The option is optional. It takes the brand or an async loader that returns it, so
the fonts and logos load when the dialog first opens and never weigh on the app's start-up.
The brand holds:

- the display name and the "a product of" line;
- the app icon and the watermark symbol, as SVG markup from the brand kit;
- the address text and a precomputed QR (module count and a path in module units);
- the fonts, as subset `@font-face` data for embedding.

Without a brand, the card has no header mark, no watermark, no address, no QR, and uses a system
font stack. It stays valid.

**QR code (proposal).** The address is fixed, so `app/` ships a QR generated once, outside the
repo, and the library contains no QR encoder. The build step checks it by decoding the image
with a scratch decoder before it goes in. If the address changes, regenerate it.

**Fonts.** Chosen from open-licence fonts (such as OFL) by comparing with the references, subset
to the characters the card uses, and swappable in the brand. The user checks them in the
preview. Text outside the subset falls back to system fonts.

## Testing and proof

- Unit tests: the model (tone thresholds, units, balance line, `≈`, empty and one-sided
  cases), the SVG (parses as XML, escapes a hostile name, drops brand parts when there is no
  brand, carries the figures the tab shows), and the name normalizer.
- A rasterizer test with fake image and canvas seams: the right type, quality, and size; an
  image that fails to load rejects and saves nothing.
- A dialog test: it opens from the Stats tab, the preview follows the name, the format switches,
  Download calls the download with the right file name and type, and the button is absent when
  there are no trades.
- `npm run i18n:check` passes with the new messages in `id.json`.
- In a real browser (the playground, then the app): open Share on real backtest data in each
  tone, download each format, and open the files. Probe the real output: the PNG is
  1080 × 1350, its fonts are the embedded ones, and the QR scans.
- Safari cannot be tested here. Report it as unverified.

## Documentation

- `docs/user/trading-tools.md`: a **Share a result** section under Statistics, with the
  fallback-font note for SVG opened in design tools.
- The public option is documented where the other workspace options are.
- `CHANGELOG.md`: one **Added** entry under `[Unreleased]`, written for the person using the
  product.
- Check `skills/` for lists of workspace options that now drift.

## Check first

1. **A new public option.** Passing the brand adds a public, typed, optional workspace option.
   `AGENTS.md` says a new public surface is the user's call. The alternative is an app-level
   registry (like the default-engine registry), which avoids a new option but needs a side effect
   in `app/main.ts`. The option fits how `app/config.ts` already builds options.
2. **The header does not follow the kit's rule.** The brand kit's README says to use its files
   for "a product of disatu" and not to retype it. The reference types "ChartLab" and the line
   in text beside the app icon. This design follows the reference and uses the kit's app icon
   and symbol. The alternative is the kit's endorsed lockup file (lowercase wordmark, outlined
   text), which looks different from the reference.
3. **The QR is precomputed, not generated.** This changes what the user was told earlier (an
   encoder in the repo). It removes about 200 lines and their tests. The cost: a different
   address, or a per-user QR, would need an encoder later.
4. **The tone threshold of ±0.05R**, and the unit following the Stats tab (the dialog has no unit
   switch of its own).
5. **The full-bleed margin** around the card in the export, and no RTL mirroring.

## Left to the builder

Exact colors (sampled from the references), the font picks, the curve's smoothing and where the
three markers sit, the dialog's layout, the shape of the QR data, how the option reaches the
view, and where the remembered name is stored (an old saved record must stay valid; see the
simulator's storage rule).

## Changes after review (2026-12-12)

The user reviewed the working card and asked for four changes. They supersede the matching lines
above.

- **Header.** The horizontal ChartLab logo (symbol and wordmark, from the brand kit) takes the top
  left in place of the app icon, the typed name, and "a product of disatu". This also settles
  "Check first" item 2: the header now uses a kit file instead of retyped text. A brand without a
  `logo` still prints its `mark`, `name`, and `endorsement`.
- **Watermark.** The top right corner shows a pale silhouette of the disatu symbol (the kit's white
  symbol, drawn in its own white at 7% opacity, not as a dark ghost) instead of the ChartLab symbol.
- **Logo size.** The logo is drawn at most 54 px tall (first 72), so it signs the card without
  leading it.
- **Share button.** It carries a share icon (three joined nodes) before its label.
- **No margin.** The card fills the whole 1080 × 1350 picture. The dark margin around it, which this
  design proposed so that no corner is transparent, is gone: PNG and SVG keep transparent rounded
  corners, and a JPG, which has no transparency, is drawn with square corners. A transparent PNG
  shows its corners in whatever the viewing app puts behind it (some apps fill them black).
- **Dialog size.** The dialog is about a fifth larger: up to 420 px wide and 88% of the window high
  (it was 338 px and 70%), and its preview up to 480 px tall (it was 380). The mobile layout still
  fills the shell.

