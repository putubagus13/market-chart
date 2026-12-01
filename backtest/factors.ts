// Factor analysis of the main rule set's trades (spec §8, ruling R20): results per score bucket, each score
// factor at its maximum vs below it, a logistic regression of wins on the factors, and proposed weights —
// a recommendation only, never applied to the engine.
import type { ScoreBreakdown } from '../src/core/native-indicators/liquidity-poi/engine';
import { summarize, type Summary } from './metrics';
import type { Style } from './types';
import type { TradeRow } from './variants';

type Factor = keyof ScoreBreakdown;

/** Each factor's maximum points (engine `ScoreBreakdown`). */
export const FACTOR_MAX: Record<Factor, number> = {
    sweep: 20,
    displacement: 15,
    structure: 15,
    fvg: 10,
    premiumDiscount: 10,
    htf: 10,
    freshness: 5,
    inducement: 5,
    room: 5,
    session: 5,
};
/** Freshness is left out: entries are always on the first touch. */
const FACTORS = (Object.keys(FACTOR_MAX) as Factor[]).filter((f) => f !== 'freshness');

export type Bucket = '60-69' | '70-79' | '80-89' | '90+';
const BUCKETS: Array<[Bucket, number, number]> = [
    ['60-69', 60, 70],
    ['70-79', 70, 80],
    ['80-89', 80, 90],
    ['90+', 90, Infinity],
];

export function scoreBuckets(rows: readonly TradeRow[]): Array<{ bucket: Bucket; summary: Summary }> {
    return BUCKETS.map(([bucket, lo, hi]) => ({ bucket, summary: summarize(rows.filter((r) => r.score >= lo && r.score < hi)) }));
}

export function factorSplits(rows: readonly TradeRow[]): Array<{ factor: string; atMax: Summary; below: Summary }> {
    return FACTORS.map((f) => {
        const isMax = (r: TradeRow): boolean => r.breakdown[f] >= FACTOR_MAX[f] - 1e-9;
        return { factor: f, atMax: summarize(rows.filter(isMax)), below: summarize(rows.filter((r) => !isMax(r))) };
    });
}

/** Standard normal CDF (Abramowitz–Stegun 7.1.26). */
function normCdf(z: number): number {
    const x = Math.abs(z) / Math.SQRT2;
    const t = 1 / (1 + 0.3275911 * x);
    const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

/** Inverse of a small symmetric positive-definite matrix (Gauss–Jordan). */
function invert(m: number[][]): number[][] {
    const n = m.length;
    const a = m.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
    for (let c = 0; c < n; c++) {
        let piv = c;
        for (let r = c + 1; r < n; r++) if (Math.abs(a[r]![c]!) > Math.abs(a[piv]![c]!)) piv = r;
        [a[c], a[piv]] = [a[piv]!, a[c]!];
        const d = a[c]![c]!;
        for (let k = 0; k < 2 * n; k++) a[c]![k]! /= d;
        for (let r = 0; r < n; r++) {
            if (r === c) continue;
            const f = a[r]![c]!;
            if (f !== 0) for (let k = 0; k < 2 * n; k++) a[r]![k]! -= f * a[c]![k]!;
        }
    }
    return a.map((row) => row.slice(n));
}

/** Logistic regression by IRLS with Wald p-values; an intercept comes first and constant features are dropped. */
export function logisticRegression(
    X: readonly number[][],
    y: readonly number[],
    names: readonly string[],
): { names: string[]; coef: number[]; se: number[]; p: number[]; dropped: string[] } {
    const keep: number[] = [];
    const dropped: string[] = [];
    names.forEach((name, j) => {
        const col = X.map((r) => r[j]!);
        if (col.every((v) => Math.abs(v - col[0]!) < 1e-12)) dropped.push(name);
        else keep.push(j);
    });
    const Z = X.map((r) => [1, ...keep.map((j) => r[j]!)]);
    const k = keep.length + 1;
    let beta = new Array<number>(k).fill(0);
    let cov: number[][] = [];
    for (let iter = 0; iter < 100; iter++) {
        const H = Array.from({ length: k }, () => new Array<number>(k).fill(0));
        const g = new Array<number>(k).fill(0);
        for (let i = 0; i < Z.length; i++) {
            const z = Z[i]!;
            const eta = z.reduce((s, v, j) => s + v * beta[j]!, 0);
            const p = 1 / (1 + Math.exp(-eta));
            const w = p * (1 - p);
            for (let a = 0; a < k; a++) {
                g[a]! += z[a]! * (y[i]! - p);
                for (let b = 0; b < k; b++) H[a]![b]! += w * z[a]! * z[b]!;
            }
        }
        for (let a = 0; a < k; a++) H[a]![a]! += 1e-9; // keeps a separated fit invertible
        cov = invert(H);
        const step = cov.map((row) => row.reduce((s, v, j) => s + v * g[j]!, 0));
        beta = beta.map((b, j) => b + step[j]!);
        if (step.every((s) => Math.abs(s) < 1e-10)) break;
    }
    const se = cov.map((row, j) => Math.sqrt(row[j]!));
    const p = beta.map((b, j) => 2 * (1 - normCdf(Math.abs(b / se[j]!))));
    return { names: ['(intercept)', ...keep.map((j) => names[j]!)], coef: beta, se, p, dropped };
}

const fmt = (x: number, d = 3): string => (Number.isFinite(x) ? x.toFixed(d) : '—');
const pct = (x: number): string => `${(100 * x).toFixed(1)}%`;

/** `factors.md` section for one style: §8 over the given main-rule trades (IS + OOS). */
export function factorsMarkdown(style: Style, rows: readonly TradeRow[]): string {
    const filled = rows.filter((r) => r.rNet !== undefined);
    const lines: string[] = [`## ${style}`, '', `Main rule set, IS + OOS: ${filled.length} trades.`, ''];

    lines.push('### Score buckets', '', '| Score | Trades | Win rate | Expectancy (R) |', '| --- | --- | --- | --- |');
    for (const b of scoreBuckets(filled)) lines.push(`| ${b.bucket} | ${b.summary.trades} | ${pct(b.summary.winRate)} | ${fmt(b.summary.expectancyR)} |`);

    lines.push('', '### Each factor at its maximum vs below', '', '| Factor | Max | Trades at max | Exp. at max | Win at max | Trades below | Exp. below | Win below |', '| --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const f of factorSplits(filled)) {
        lines.push(`| ${f.factor} | ${FACTOR_MAX[f.factor as Factor]} | ${f.atMax.trades} | ${fmt(f.atMax.expectancyR)} | ${pct(f.atMax.winRate)} | ${f.below.trades} | ${fmt(f.below.expectancyR)} | ${pct(f.below.winRate)} |`);
    }

    lines.push('', '### Logistic regression: win ~ factors', '');
    if (filled.length < FACTORS.length + 2) lines.push('Too few trades to fit.');
    else {
        const fit = logisticRegression(
            filled.map((r) => FACTORS.map((f) => r.breakdown[f])),
            filled.map((r) => (r.rNet! > 0 ? 1 : 0)),
            FACTORS,
        );
        lines.push('| Term | Coefficient | SE | p-value |', '| --- | --- | --- | --- |');
        fit.names.forEach((n, j) => lines.push(`| ${n} | ${fmt(fit.coef[j]!, 4)} | ${fmt(fit.se[j]!, 4)} | ${fmt(fit.p[j]!, 4)} |`));
        if (fit.dropped.length) lines.push('', `No variation (dropped): ${fit.dropped.join(', ')}.`);

        // Proposed weights: the 95 non-freshness points shared by each factor's positive effect at its maximum.
        lines.push('', '### Proposed weights (recommendation only — not applied to the engine)', '');
        const kept = fit.dropped.reduce((s, n) => s + FACTOR_MAX[n as Factor], 0);
        const effects = fit.names.slice(1).map((n, j) => ({ n, e: Math.max(0, fit.coef[j + 1]! * FACTOR_MAX[n as Factor]), p: fit.p[j + 1]! }));
        const total = effects.reduce((s, x) => s + x.e, 0);
        if (total <= 0) lines.push('No factor has a positive effect on winning; no proposal.');
        else {
            lines.push('| Factor | Current | Proposed | Significant (p < 0.05) |', '| --- | --- | --- | --- |');
            for (const x of effects) lines.push(`| ${x.n} | ${FACTOR_MAX[x.n as Factor]} | ${fmt(((95 - kept) * x.e) / total, 1)} | ${x.p < 0.05 ? 'yes' : 'no'} |`);
            for (const n of fit.dropped) lines.push(`| ${n} | ${FACTOR_MAX[n as Factor]} | ${FACTOR_MAX[n as Factor]} (kept: no variation) | — |`);
        }
    }
    return lines.join('\n') + '\n';
}
