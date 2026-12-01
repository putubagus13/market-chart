// LPOI rule backtest — `npm run backtest:lpoi -- [--style <name|all>] [--date YYYY-MM-DD] [--offline]`.
// Loads the candles, collects the engine's setups, runs the protocol per style and writes
// `backtest/results/<date>/` (spec §9).
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { timeframeToMs } from '../src/data/timeframe';
import { FEES, POSITION_MIN_HISTORY_MS, STYLES } from './config';
import { binanceSource, loadFunding, loadSeries } from './data';
import { writeResults } from './output';
import { effectiveOosFrom, runStyle } from './protocol';
import { collectSetups } from './setups';
import type { CostModel } from './simulate';
import type { Series, Style } from './types';
import { MAIN, type SymbolInput } from './variants';

const HERE = dirname(fileURLToPath(import.meta.url));
const CACHE = join(HERE, '.cache');
/** HTF candles before the period, so the bias is warm at its start. */
const HTF_LEAD_BARS = 200;

function arg(name: string): string | undefined {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
    const which = arg('style') ?? 'all';
    const styles = (which === 'all' ? Object.keys(STYLES) : [which]) as Style[];
    for (const s of styles) if (!STYLES[s]) throw new Error(`unknown style "${s}"`);
    const date = arg('date') ?? new Date().toISOString().slice(0, 10);
    const offline = process.argv.includes('--offline');
    const out = join(HERE, 'results', date);
    const src = binanceSource();
    const noNetwork = async (): Promise<unknown> => {
        throw new Error('offline: funding is not cached');
    };

    for (const style of styles) {
        const cfg = STYLES[style];
        const t0 = Date.now();
        console.log(`\n[${style}] ${cfg.symbols.length} symbols, ${cfg.tf} / HTF ${cfg.htf}`);
        const loaded: Array<{ series: Series; htf: Series; costs: CostModel }> = [];
        const dropped: string[] = [];
        for (const symbol of cfg.symbols) {
            const series = await loadSeries(src, symbol, cfg.tf, cfg.period, CACHE, { offline });
            if (series.bars.length === 0) {
                dropped.push(`${symbol}: no data`);
                console.log(`  ${symbol}: no data — dropped`);
                continue;
            }
            if (style === 'position' && series.meta.last - series.meta.first < POSITION_MIN_HISTORY_MS) {
                dropped.push(`${symbol}: less than 3 years of data`);
                console.log(`  ${symbol}: < 3 years — dropped`);
                continue;
            }
            const htfPeriod = { from: cfg.period.from - HTF_LEAD_BARS * timeframeToMs(cfg.htf), to: cfg.period.to };
            const htf = await loadSeries(src, symbol, cfg.htf, htfPeriod, CACHE, { offline, source: series.meta.source });
            const costs: CostModel = {
                maker: FEES.maker,
                taker: FEES.taker,
                slippage: cfg.slippage,
                funding: !cfg.funding
                    ? 'none'
                    : series.meta.source === 'futures'
                      ? { points: await loadFunding(symbol, cfg.period, CACHE, offline ? noNetwork : undefined) }
                      : { adversePer8h: FEES.fundingFallbackPer8h },
            };
            loaded.push({ series, htf, costs });
            const m = series.meta;
            console.log(`  ${symbol}: ${series.bars.length} bars (${m.source}), ${m.dropped} volume-0, ${m.gaps} gaps; HTF ${htf.bars.length}`);
        }

        const eff = effectiveOosFrom(loaded.map((l) => l.series.meta), cfg);
        const run = { ...cfg, oosFrom: eff.oosFrom };
        if (eff.shifted) console.log(`  period unavailable — OOS moved to ${new Date(eff.oosFrom).toISOString().slice(0, 10)}`);
        const inputs: SymbolInput[] = loaded.map((l) => ({ series: l.series, setups: collectSetups(l.series, l.htf.bars, run), costs: l.costs }));
        console.log(`  setups: ${inputs.reduce((n, i) => n + i.setups.length, 0)}`);

        const result = runStyle(inputs, run, { dropped, ...(eff.shifted ? { oosShift: { from: eff.oosFrom, to: cfg.period.to } } : {}) });
        writeResults(out, [result]);
        const m = result.oos[MAIN.id]!;
        console.log(
            `  main rule OOS: ${m.trades} trades, win ${(100 * m.winRate).toFixed(1)}%, expectancy ${m.expectancyR.toFixed(3)}R, ` +
                `PF ${m.profitFactor.toFixed(2)}, ${m.status}, ${m.passes ? 'passes' : 'fails'} (${((Date.now() - t0) / 1000).toFixed(0)} s)`,
        );
    }
    console.log(`\nResults: ${out}`);
}

main().catch((e: unknown) => {
    console.error(e);
    process.exit(1);
});
