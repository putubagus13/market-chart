// The backtest's result files (spec §9). Each style's result is kept as `style_<style>.json`, and every
// aggregate file is rebuilt from all styles present, so styles can be run one at a time into the same folder.
// REPORT.md is written in Indonesian, for the user; its findings and limitations are filled in by hand.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { factorsMarkdown } from './factors';
import type { Summary } from './metrics';
import { equityPng } from './png';
import type { StyleResult } from './protocol';
import type { Style } from './types';
import { MAIN, type TradeRow } from './variants';

const STYLE_ORDER: Style[] = ['scalping', 'intraday', 'swing', 'position'];

const encode = (_k: string, v: unknown): unknown => (typeof v === 'number' && !Number.isFinite(v) ? `#${v}` : v);
const decode = (_k: string, v: unknown): unknown => (v === '#Infinity' ? Infinity : v === '#-Infinity' ? -Infinity : v === '#NaN' ? NaN : v);
/** Public JSON: 6 decimals, non-finite numbers as null. */
const publicJson = (value: unknown): string =>
    JSON.stringify(value, (_k, v: unknown) => (typeof v === 'number' ? (Number.isFinite(v) ? +v.toFixed(6) : null) : v), 2) + '\n';

const num = (x: number | undefined): string => (x === undefined || !Number.isFinite(x) ? '' : x.toFixed(6));
const iso = (t: number | undefined): string => (t === undefined ? '' : new Date(t).toISOString());

const CSV_HEADER = [
    'symbol', 'tf', 'variant', 'dir', 'poi_id', 'score',
    'sweep', 'displacement', 'structure', 'fvg', 'premium_discount', 'htf', 'freshness', 'inducement', 'room', 'session',
    'born_time', 'entry_time', 'entry', 'stop', 'tp1', 'target', 'exit_time', 'exit_price', 'exit_reason',
    'r_gross', 'fees_r', 'r_net', 'bars_held', 'split',
];

function tradesCsv(rows: readonly TradeRow[]): string {
    const lines = [CSV_HEADER.join(',')];
    for (const r of rows) {
        const b = r.breakdown;
        lines.push(
            [
                r.symbol, r.tf, r.variant, r.dir, r.poiId, r.score,
                num(b.sweep), num(b.displacement), num(b.structure), num(b.fvg), num(b.premiumDiscount), num(b.htf), num(b.freshness), num(b.inducement), num(b.room), num(b.session),
                iso(r.bornTime), iso(r.entryTime), num(r.entry), num(r.stop), num(r.tp1), num(r.target), iso(r.exitTime), num(r.exitPrice), r.exitReason,
                num(r.rGross), num(r.feesR), num(r.rNet), r.barsHeld ?? '', r.split,
            ].join(','),
        );
    }
    return lines.join('\n') + '\n';
}

const pct = (x: number | undefined): string => (x === undefined || !Number.isFinite(x) ? '—' : `${(100 * x).toFixed(1)}%`);
const r2 = (x: number | undefined): string => (x === undefined || !Number.isFinite(x) ? (x === Infinity ? '∞' : '—') : x.toFixed(2));
const ci = (c: [number, number] | undefined, f: (x: number) => string): string => (c ? `${f(c[0])} … ${f(c[1])}` : '—');
const date = (t: number): string => (Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : '—');
const STATUS: Record<string, string> = { ranked: 'diperingkat', insufficient: 'sampel tidak cukup', indicative: 'indikatif' };

function reportMd(results: StyleResult[]): string {
    const L: string[] = [
        '# Laporan backtest LPOI',
        '',
        '> Tabel di bawah dibuat otomatis dari `summary.json`. Bagian "Temuan utama" dan "Keterbatasan" ditulis setelah hasilnya dibaca.',
        '> Semua angka R sudah setelah biaya. Win = trade dengan R bersih > 0; exit break-even yang minus karena biaya dihitung kalah.',
        '',
        '## Winrate dan expectancy aturan utama (out-of-sample)',
        '',
        '| Gaya | Trades | Win rate | CI 95% win rate | Expectancy (R) | CI 95% expectancy | Profit factor | Max DD (R) | TP1 tercapai | Status | Lolos §7 |',
        '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ];
    for (const r of results) {
        const m = r.oos[MAIN.id];
        if (!m) continue;
        L.push(`| ${r.style} | ${m.trades} | ${pct(m.winRate)} | ${ci(m.ci95?.winRate, pct)} | ${r2(m.expectancyR)} | ${ci(m.ci95?.expectancy, r2)} | ${r2(m.profitFactor)} | ${r2(m.maxDdR)} | ${pct(m.tp1Rate)} | ${STATUS[m.status]} | ${m.passes ? 'ya' : 'tidak'} |`);
    }

    L.push('', '## Peringkat aturan per gaya (out-of-sample)', '');
    for (const r of results) {
        L.push(`### ${r.style}`, '', `Kandidat dari in-sample: ${r.candidates.length ? r.candidates.map((c) => `\`${c}\``).join(', ') : 'tidak ada yang memenuhi jumlah trade minimum'}. Aturan utama selalu ikut diuji.`, '');
        L.push('| Aturan | Status | Trades | Win rate | Expectancy (R) | CI 95% | PF | Max DD (R) | Placebo p95 | Lolos | Alasan |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
        const entries = Object.entries(r.oos).sort(([a, x], [b, y]) => Number(x.status === 'insufficient') - Number(y.status === 'insufficient') || y.expectancyR - x.expectancyR || (a < b ? -1 : 1));
        for (const [id, o] of entries) {
            const p = r.placebo.find((x) => x.variant === id && x.split === 'OOS');
            L.push(`| \`${id}\` | ${STATUS[o.status]} | ${o.trades} | ${pct(o.winRate)} | ${r2(o.expectancyR)} | ${ci(o.ci95?.expectancy, r2)} | ${r2(o.profitFactor)} | ${r2(o.maxDdR)} | ${r2(p?.p95)} | ${o.passes ? 'ya' : 'tidak'} | ${o.reasons.join('; ') || '—'} |`);
        }
        L.push('');
    }

    L.push('## Ablation (in-sample, aturan utama dengan satu filter dihapus)', '');
    for (const r of results) {
        const base = r.is[MAIN.id];
        L.push(`### ${r.style}`, '', '| Filter dihapus | Trades | Win rate | Expectancy (R) | Δ expectancy vs utama |', '| --- | --- | --- | --- | --- |');
        if (base) L.push(`| (aturan utama) | ${base.trades} | ${pct(base.winRate)} | ${r2(base.expectancyR)} | — |`);
        for (const [id, s] of Object.entries(r.ablation)) L.push(`| ${id.replace('ablate:', '')} | ${s.trades} | ${pct(s.winRate)} | ${r2(s.expectancyR)} | ${base ? r2(s.expectancyR - base.expectancyR) : '—'} |`);
        L.push('');
    }

    L.push('## Semua variasi in-sample', '');
    for (const r of results) {
        L.push(`### ${r.style}`, '', '| Variasi | Trades | Win rate | Expectancy (R) | PF | Max DD (R) | % missed |', '| --- | --- | --- | --- | --- | --- | --- |');
        const rows = Object.entries(r.is).sort(([a, x], [b, y]) => y.expectancyR - x.expectancyR || (a < b ? -1 : 1));
        for (const [id, s] of rows as Array<[string, Summary]>) L.push(`| \`${id}\` | ${s.trades} | ${pct(s.winRate)} | ${r2(s.expectancyR)} | ${r2(s.profitFactor)} | ${r2(s.maxDdR)} | ${pct(s.missedPct)} |`);
        L.push('');
    }

    L.push('## Kurva equity (risiko 1% per trade, out-of-sample)', '');
    for (const r of results) {
        const e = r.equity;
        L.push(`### ${r.style} — \`${r.best}\``, '', `![equity ${r.style}](equity_${r.style}.png)`, '');
        L.push(e.length ? `Awal 1.00 → akhir ${r2(e[e.length - 1])}; terendah ${r2(Math.min(1, ...e))}, tertinggi ${r2(Math.max(1, ...e))}; ${e.length} trade.` : 'Tidak ada trade.', '');
    }

    L.push('## Sumber data', '');
    for (const r of results) {
        L.push(`### ${r.style}`, '');
        if (r.oosShift) L.push(`Pembagian IS/OOS digeser: OOS mulai ${date(r.oosShift.from)} (data periode penuh tidak tersedia).`, '');
        if (r.dropped.length) L.push(`Simbol tidak dipakai: ${r.dropped.join('; ')}.`, '');
        L.push('| Simbol | Sumber | Candle pertama | Candle terakhir | Volume 0 dibuang | Gap waktu |', '| --- | --- | --- | --- | --- | --- |');
        for (const m of r.meta) L.push(`| ${m.symbol} | ${m.source === 'futures' ? 'Binance USDⓈ-M futures' : 'Binance spot'} | ${date(m.first)} | ${date(m.last)} | ${m.dropped} | ${m.gaps} |`);
        L.push('');
    }

    L.push('## Temuan utama', '', '_(diisi setelah hasil dibaca)_', '', '## Keterbatasan', '', '_(diisi setelah hasil dibaca)_', '');
    return L.join('\n');
}

/** Write `results` into `dir`, keeping styles written there earlier, and rebuild every aggregate file. */
export function writeResults(dir: string, results: StyleResult[]): void {
    mkdirSync(dir, { recursive: true });
    for (const r of results) writeFileSync(join(dir, `style_${r.style}.json`), JSON.stringify(r, encode));
    const all = STYLE_ORDER.filter((s) => existsSync(join(dir, `style_${s}.json`))).map(
        (s) => JSON.parse(readFileSync(join(dir, `style_${s}.json`), 'utf8'), decode) as StyleResult,
    );

    const summary: Record<string, unknown> = {};
    const placebo: Record<string, unknown> = {};
    const factors: string[] = ['# Factor analysis', '', 'Main rule set, in-sample and out-of-sample trades together (spec §8).', ''];
    for (const r of all) {
        writeFileSync(join(dir, `trades_${r.style}.csv`), tradesCsv(r.rows));
        writeFileSync(join(dir, `equity_${r.style}.png`), equityPng(r.equity));
        summary[r.style] = { meta: r.meta, dropped: r.dropped, oosShift: r.oosShift, candidates: r.candidates, best: r.best, is: r.is, ablation: r.ablation, oos: r.oos };
        placebo[r.style] = r.placebo;
        factors.push(factorsMarkdown(r.style, r.rows.filter((x) => x.variant === MAIN.id)));
    }
    writeFileSync(join(dir, 'summary.json'), publicJson(summary));
    writeFileSync(join(dir, 'placebo.json'), publicJson(placebo));
    writeFileSync(join(dir, 'factors.md'), factors.join('\n'));
    writeFileSync(join(dir, 'REPORT.md'), reportMd(all));
}

