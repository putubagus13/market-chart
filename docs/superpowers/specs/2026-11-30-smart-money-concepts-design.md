# Smart Money Concepts indicator: design

Status: approved by the user on 2026-11-30.

## Intent

ChartLab users want a Smart Money Concepts (SMC) study on the chart: market structure, order blocks, fair value
gaps, equal highs/lows and premium/discount zones. A third-party Pine script exists, but its licence
(CC BY-NC-SA 4.0: attribution, non-commercial, share-alike) does not fit an Apache-2.0 library or a commercial
product. The user chose to build an SMC study of our own.

## Approaches considered

1. **Our own SMC study (chosen).** A native classic indicator written from the public definitions of the
   concepts. Apache-2.0, commercial use is fine, light. Results resemble other SMC tools but are not identical.
2. Port the third-party script to TypeScript: closest results, but the file must stay CC BY-NC-SA 4.0, outside
   the Apache library, and ChartLab could not be used commercially.
3. Run the Pine script through the Pine add-on: AGPL-3.0 would apply to the whole app, the non-commercial clause
   stays, and the script's features are not all known to be supported.

## Decisions

- A new classic indicator `smc` in `src/core/native-indicators/classics/`, titled "Smart Money Concepts"
  (short "SMC"), overlay. No third-party code, text or names.
- The classic adapter gains lines, boxes and labels, passed through like its polylines.
- **Swings**: classic pivots — a high (low) that no bar within N bars on either side exceeds, confirmed N bars
  later. Swing N = 50, internal N = 5; both configurable.
- **BOS / CHoCH**: a close beyond the last unbroken swing high (low). BOS when it agrees with the trend, CHoCH
  when it reverses it. Drawn as a line from the pivot to the break, with a label. Internal dashed, swing solid.
  A filter shows All, BOS or CHoCH.
- **Strong / Weak High / Low**: the ends of the current swing range, labelled by the trend. HH/HL/LH/LL labels
  on swing pivots as an option.
- **Order blocks**: at each break, the last opposite-close candle of the breaking leg; zone = its high–low.
  Removed when price breaks through it (by close or by wick, an option). Shows the latest N per kind
  (default 5), internal and swing.
- **Fair value gaps**: three-candle gaps at least k × ATR wide; removed once filled.
- **Equal highs / lows**: two consecutive pivots closer than a threshold × ATR; dotted line plus label.
- **Zones** from the current swing range: premium = top 25%, discount = bottom 25%, equilibrium = 48–52%.
- **Defaults on**: internal and swing structure, internal order blocks, equal highs/lows, strong/weak.
  **Off**: swing order blocks, fair value gaps, zones, HH/LL labels.
- Every input and option through `msg()`, with Indonesian translations. Chart texts are the standard SMC
  abbreviations and terms (BOS, CHoCH, EQH, Strong High, Premium…).
- At most the latest 100 structure breaks per kind are drawn, to keep the chart light.

## Not in the first version

Candle colouring by trend, daily/weekly/monthly levels, alerts, a "latest only" mode.

## Left to the builder

Colours (the palette's bullish/bearish with alpha), label placement details, and the exact tie rule of the pivot
test, as long as the tests pin it.
